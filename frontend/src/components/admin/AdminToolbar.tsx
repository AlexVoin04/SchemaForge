import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, SlidersHorizontal, X } from 'lucide-react';
import { translate, type Locale, type TranslationKey } from '../../i18n';
import {
  clearFilterSection,
  countActiveFilters,
  toggleFilterOption,
  type FilterSelections,
} from '../../utils/adminTable';

export interface FilterOption {
  value: string;
  label: string;
  count: number;
}

export interface FilterSection {
  id: string;
  title: string;
  options: FilterOption[];
}

interface AdminToolbarProps {
  locale: Locale;
  searchQuery: string;
  onSearchChange: (value: string) => void;
  searchPlaceholder: string;
  filterSections: FilterSection[];
  filters: FilterSelections;
  onFiltersChange: (next: FilterSelections) => void;
  visibleCount: number;
  totalCount: number;
  rightSlot?: React.ReactNode;
}

const SECTION_SEARCH_THRESHOLD = 8;

export const AdminToolbar: React.FC<AdminToolbarProps> = ({
  locale,
  searchQuery,
  onSearchChange,
  searchPlaceholder,
  filterSections,
  filters,
  onFiltersChange,
  visibleCount,
  totalCount,
  rightSlot,
}) => {
  const t = (key: TranslationKey, params?: Record<string, string | number>) =>
    translate(locale, key, params);

  const [popoverOpen, setPopoverOpen] = useState(false);
  const [sectionSearch, setSectionSearch] = useState<Record<string, string>>({});
  const popoverWrapperRef = useRef<HTMLDivElement>(null);

  const activeFilterCount = useMemo(() => countActiveFilters(filters), [filters]);
  const hasAnyFilterOrSearch = activeFilterCount > 0 || searchQuery.trim().length > 0;

  useEffect(() => {
    if (!popoverOpen) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (
        popoverWrapperRef.current &&
        !popoverWrapperRef.current.contains(event.target as Node)
      ) {
        setPopoverOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setPopoverOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [popoverOpen]);

  const handleSelectAllPopover = () => {
    const next: FilterSelections = {};
    for (const section of filterSections) {
      if (section.options.length > 0) {
        next[section.id] = section.options.map((opt) => opt.value);
      }
    }
    onFiltersChange(next);
  };

  const handleClearAllFilters = () => {
    onFiltersChange({});
  };

  const handleSelectAllSection = (section: FilterSection) => {
    const next: FilterSelections = {
      ...filters,
      [section.id]: section.options.map((opt) => opt.value),
    };
    onFiltersChange(next);
  };

  const activeChips = useMemo(() => {
    const chips: Array<{ sectionId: string; sectionTitle: string; value: string; label: string }> =
      [];
    for (const section of filterSections) {
      const selected = filters[section.id] ?? [];
      if (selected.length === 0) continue;
      const optionMap = new Map(section.options.map((o) => [o.value, o.label]));
      for (const value of selected) {
        chips.push({
          sectionId: section.id,
          sectionTitle: section.title,
          value,
          label: optionMap.get(value) ?? value,
        });
      }
    }
    return chips;
  }, [filterSections, filters]);

  return (
    <div className="space-y-2.5">
      {/* Main toolbar row */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          {/* Search input */}
          <div className="relative min-w-[220px] flex-1 sm:w-64 sm:flex-none">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder={searchPlaceholder}
              className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-7 text-xs text-slate-800 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:placeholder:text-slate-500"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                title={t('admin.toolbarClearSearch')}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-700 dark:hover:text-slate-200"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          {/* Filters button + Docker Desktop style popover */}
          {filterSections.length > 0 && (
            <div ref={popoverWrapperRef} className="relative">
              <button
                type="button"
                aria-expanded={popoverOpen}
                onClick={() => setPopoverOpen((prev) => !prev)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                  popoverOpen || activeFilterCount > 0
                    ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-400 dark:bg-indigo-950/60 dark:text-indigo-200'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                <span>{t('admin.filtersBtn')}</span>
                {activeFilterCount > 0 && (
                  <span className="rounded-full bg-indigo-600 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white dark:bg-indigo-500">
                    {activeFilterCount}
                  </span>
                )}
              </button>

              {popoverOpen && (
                <div
                  role="dialog"
                  aria-label={t('admin.filtersBtn')}
                  className="absolute left-0 top-full z-40 mt-1.5 flex w-72 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl dark:border-slate-700 dark:bg-slate-900 sm:w-80"
                >
                  <div className="max-h-[400px] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                    {filterSections.map((section) => {
                      const selectedInSection = filters[section.id] ?? [];
                      const showMiniSearch = section.options.length > SECTION_SEARCH_THRESHOLD;
                      const q = (sectionSearch[section.id] ?? '').trim().toLowerCase();
                      const visibleOptions = q
                        ? section.options.filter(
                            (opt) =>
                              opt.label.toLowerCase().includes(q) ||
                              opt.value.toLowerCase().includes(q),
                          )
                        : section.options;

                      return (
                        <div key={section.id} className="p-3">
                          <div className="mb-2 flex items-center justify-between gap-2">
                            <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                              {section.title}
                            </span>
                            <div className="flex items-center gap-2 text-[10px]">
                              {section.options.length > 1 &&
                                selectedInSection.length < section.options.length && (
                                  <button
                                    type="button"
                                    onClick={() => handleSelectAllSection(section)}
                                    className="font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                                  >
                                    {t('admin.filterSelectAllShort')}
                                  </button>
                                )}
                              {selectedInSection.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onFiltersChange(clearFilterSection(filters, section.id))
                                  }
                                  className="font-medium text-slate-500 hover:text-slate-700 hover:underline dark:text-slate-400 dark:hover:text-slate-200"
                                >
                                  {t('admin.filterClearShort')}
                                </button>
                              )}
                            </div>
                          </div>

                          {showMiniSearch && (
                            <div className="relative mb-2">
                              <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-slate-400" />
                              <input
                                type="text"
                                value={sectionSearch[section.id] ?? ''}
                                onChange={(e) =>
                                  setSectionSearch((prev) => ({
                                    ...prev,
                                    [section.id]: e.target.value,
                                  }))
                                }
                                placeholder={t('admin.filterSearchPlaceholder')}
                                className="w-full rounded-md border border-slate-200 bg-slate-50 py-1 pl-6 pr-6 text-[11px] text-slate-800 placeholder:text-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:placeholder:text-slate-500"
                              />
                              {sectionSearch[section.id] && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setSectionSearch((prev) => ({ ...prev, [section.id]: '' }))
                                  }
                                  className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                                >
                                  <X className="h-3 w-3" />
                                </button>
                              )}
                            </div>
                          )}

                          {visibleOptions.length === 0 ? (
                            <div className="py-1.5 text-[11px] text-slate-400 dark:text-slate-500">
                              {t('admin.filterNoMatches')}
                            </div>
                          ) : (
                            <div className="space-y-0.5">
                              {visibleOptions.map((opt) => {
                                const checked = selectedInSection.includes(opt.value);
                                return (
                                  <label
                                    key={opt.value}
                                    className={`flex cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1 text-xs transition ${
                                      checked
                                        ? 'bg-indigo-50 text-indigo-900 dark:bg-indigo-950/50 dark:text-indigo-100'
                                        : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800'
                                    }`}
                                  >
                                    <span className="flex min-w-0 items-center gap-2">
                                      <input
                                        type="checkbox"
                                        checked={checked}
                                        onChange={() =>
                                          onFiltersChange(
                                            toggleFilterOption(filters, section.id, opt.value),
                                          )
                                        }
                                        className="h-3.5 w-3.5 shrink-0 rounded accent-indigo-600"
                                      />
                                      <span className="truncate">{opt.label}</span>
                                    </span>
                                    <span className="shrink-0 rounded-full bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                                      {opt.count}
                                    </span>
                                  </label>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* Sticky footer */}
                  <div className="flex items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-3 py-2 dark:border-slate-700 dark:bg-slate-950">
                    <button
                      type="button"
                      onClick={handleSelectAllPopover}
                      className="rounded-md px-2 py-1 text-[11px] font-medium text-indigo-600 hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-indigo-950/50"
                    >
                      {t('admin.filterSelectAll')}
                    </button>
                    <button
                      type="button"
                      disabled={activeFilterCount === 0}
                      onClick={handleClearAllFilters}
                      className="rounded-md px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-200/70 disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-800"
                    >
                      {t('admin.filterClearAll')}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Visible counter */}
          <span className="text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
            {t('admin.showingCount', { visible: visibleCount, total: totalCount })}
          </span>
        </div>

        {/* Right slot for tab-specific controls */}
        {rightSlot && <div className="flex flex-wrap items-center gap-2">{rightSlot}</div>}
      </div>

      {/* Active filter chips */}
      {activeChips.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {activeChips.map((chip) => (
            <span
              key={`${chip.sectionId}::${chip.value}`}
              className="inline-flex items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-0.5 text-[11px] font-medium text-indigo-800 dark:border-indigo-800/80 dark:bg-indigo-950/60 dark:text-indigo-200"
            >
              <span className="text-indigo-600/80 dark:text-indigo-300/80">
                {chip.sectionTitle}:
              </span>
              <span className="font-mono">{chip.label}</span>
              <button
                type="button"
                onClick={() =>
                  onFiltersChange(toggleFilterOption(filters, chip.sectionId, chip.value))
                }
                aria-label={`${t('admin.filterRemoveChip')} ${chip.label}`}
                className="ml-0.5 rounded-full p-0.5 text-indigo-500 hover:bg-indigo-200/70 hover:text-indigo-900 dark:text-indigo-300 dark:hover:bg-indigo-800"
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </span>
          ))}
          {hasAnyFilterOrSearch && (
            <button
              type="button"
              onClick={() => {
                onFiltersChange({});
                onSearchChange('');
              }}
              className="rounded-full px-2 py-0.5 text-[11px] font-medium text-slate-500 hover:bg-slate-200/70 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              {t('admin.resetFilters')}
            </button>
          )}
        </div>
      )}
    </div>
  );
};
