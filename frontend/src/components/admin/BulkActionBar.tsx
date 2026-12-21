import React from 'react';
import { CheckSquare, X } from 'lucide-react';
import { translate, type Locale } from '../../i18n';

interface BulkActionBarProps {
  locale: Locale;
  selectedCount: number;
  onClearSelection: () => void;
  children: React.ReactNode;
}

export const BulkActionBar: React.FC<BulkActionBarProps> = ({
  locale,
  selectedCount,
  onClearSelection,
  children,
}) => {
  if (selectedCount <= 0) return null;

  return (
    <div className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-indigo-300 bg-indigo-50/95 px-3 py-2 text-xs shadow-sm backdrop-blur dark:border-indigo-700/80 dark:bg-indigo-950/90">
      <div className="flex items-center gap-2 font-semibold text-indigo-900 dark:text-indigo-100">
        <CheckSquare className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
        <span>{translate(locale, 'admin.bulkSelectedCount', { count: selectedCount })}</span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {children}
        <button
          type="button"
          onClick={onClearSelection}
          className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
        >
          <X className="h-3 w-3" />
          {translate(locale, 'admin.bulkClearSelection')}
        </button>
      </div>
    </div>
  );
};
