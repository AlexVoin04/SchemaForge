import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, SlidersHorizontal, X } from 'lucide-react';
import { translate, type Locale, type TranslationKey } from '../../i18n';
import {
  clearFilterSection,
  countActiveFilters,
  toggleFilterOption,
  type FilterSelections,
} from '../../utils/adminTable';
import { Button, inputClasses } from '../ui';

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
    <div className="space-y-2">
      {/* Main toolbar row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {/* Search input */}
          <div className="relative min-w-[220px] flex-1 sm:w-64 sm:flex-none">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder={searchPlaceholder}
              className={inputClasses('w-full pl-8 pr-7')}
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                title={t('admin.toolbarClearSearch')}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          {/* Filters button + popover */}
          {filterSections.length > 0 && (
            <div ref={popoverWrapperRef} className="relative">
              <Button
                variant="secondary"
                size="sm"
                aria-expanded={popoverOpen}
                onClick={() => setPopoverOpen((prev) => !prev)}
                className={
                  popoverOpen || activeFilterCount > 0 ? 'border-[var(--accent)] text-[var(--text)]' : ''
                }
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                <span>{t('admin.filtersBtn')}</span>
                {activeFilterCount > 0 && (
                  <span className="rounded-[var(--radius-sm)] bg-[var(--accent)] px-1 font-mono text-[10px] tabular-nums text-white">
                    {activeFilterCount}
                  </span>
                )}
              </Button>

              {popoverOpen && (
                <div
                  role="dialog"
                  aria-label={t('admin.filtersBtn')}
                  className="wb-popover absolute left-0 top-full z-40 mt-1.5 flex w-72 flex-col overflow-hidden rounded-[var(--radius-md)] sm:w-80"
                >
                  <div className="max-h-[400px] divide-y divide-[var(--border-subtle)] overflow-y-auto">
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
                        <div key={section.id} className="p-2.5">
                          <div className="mb-1.5 flex items-center justify-between gap-2">
                            <span className="text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                              {section.title}
                            </span>
                            <div className="flex items-center gap-2 text-[10px]">
                              {section.options.length > 1 &&
                                selectedInSection.length < section.options.length && (
                                  <button
                                    type="button"
                                    onClick={() => handleSelectAllSection(section)}
                                    className="font-medium text-[var(--accent)] hover:underline"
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
                                  className="font-medium text-[var(--text-muted)] hover:text-[var(--text)] hover:underline"
                                >
                                  {t('admin.filterClearShort')}
                                </button>
                              )}
                            </div>
                          </div>

                          {showMiniSearch && (
                            <div className="relative mb-1.5">
                              <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]" />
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
                                className={inputClasses('w-full h-6 pl-6 pr-6 text-[11px]')}
                              />
                              {sectionSearch[section.id] && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setSectionSearch((prev) => ({ ...prev, [section.id]: '' }))
                                  }
                                  className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text)]"
                                >
                                  <X className="h-3 w-3" />
                                </button>
                              )}
                            </div>
                          )}

                          {visibleOptions.length === 0 ? (
                            <div className="py-1 text-[11px] text-[var(--text-muted)]">
                              {t('admin.filterNoMatches')}
                            </div>
                          ) : (
                            <div className="space-y-0.5">
                              {visibleOptions.map((opt) => {
                                const checked = selectedInSection.includes(opt.value);
                                return (
                                  <label
                                    key={opt.value}
                                    className={`flex cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-sm)] px-2 py-1 text-xs transition-colors ${
                                      checked
                                        ? 'bg-[var(--bg-selected)] text-[var(--text)]'
                                        : 'text-[var(--text)] hover:bg-[var(--bg-hover)]'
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
                                        className="h-3.5 w-3.5 shrink-0 rounded-[2px]"
                                      />
                                      <span className="truncate">{opt.label}</span>
                                    </span>
                                    <span className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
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
                  <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--bg-app)] px-2.5 py-1.5">
                    <Button variant="ghost" size="xs" onClick={handleSelectAllPopover}>
                      {t('admin.filterSelectAll')}
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={activeFilterCount === 0}
                      onClick={handleClearAllFilters}
                    >
                      {t('admin.filterClearAll')}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Visible counter */}
          <span className="whitespace-nowrap text-[11px] tabular-nums text-[var(--text-muted)]">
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
              className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] text-[var(--text)]"
            >
              <span className="text-[var(--text-muted)]">{chip.sectionTitle}:</span>
              <span className="font-mono">{chip.label}</span>
              <button
                type="button"
                onClick={() =>
                  onFiltersChange(toggleFilterOption(filters, chip.sectionId, chip.value))
                }
                aria-label={`${t('admin.filterRemoveChip')} ${chip.label}`}
                className="ml-0.5 rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]"
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </span>
          ))}
          {hasAnyFilterOrSearch && (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => {
                onFiltersChange({});
                onSearchChange('');
              }}
            >
              {t('admin.resetFilters')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
};
