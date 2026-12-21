import React from 'react';
import { CheckSquare, X } from 'lucide-react';
import { translate, type Locale } from '../../i18n';
import { Button } from '../ui';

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
    <div className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--accent-border)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs">
      <div className="flex items-center gap-2 font-medium text-[var(--text)] tabular-nums">
        <CheckSquare className="h-3.5 w-3.5 text-[var(--accent)]" />
        <span>{translate(locale, 'admin.bulkSelectedCount', { count: selectedCount })}</span>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {children}
        <Button variant="ghost" size="xs" onClick={onClearSelection}>
          <X className="h-3 w-3" />
          {translate(locale, 'admin.bulkClearSelection')}
        </Button>
      </div>
    </div>
  );
};
