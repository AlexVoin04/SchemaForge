import React, { useEffect, useRef } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import type { SortState } from '../../utils/adminTable';

interface SortableTableHeaderProps<K extends string> {
  label: string;
  sortKey: K;
  sort: SortState<K> | null;
  onSort: (key: K) => void;
  className?: string;
  align?: 'left' | 'right';
}

export function SortableTableHeader<K extends string>({
  label,
  sortKey,
  sort,
  onSort,
  className = '',
  align = 'left',
}: SortableTableHeaderProps<K>): React.ReactElement {
  const isActive = sort?.key === sortKey;
  const direction = isActive ? sort.direction : null;

  return (
    <th
      aria-sort={
        direction === 'asc' ? 'ascending' : direction === 'desc' ? 'descending' : 'none'
      }
      className={`${className}`}
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={`group inline-flex w-full items-center gap-1 uppercase tracking-wide transition hover:text-slate-900 dark:hover:text-slate-100 ${
          align === 'right' ? 'justify-end' : 'justify-start'
        } ${
          isActive
            ? 'font-semibold text-indigo-600 dark:text-indigo-400'
            : 'text-slate-500 dark:text-slate-400'
        }`}
      >
        <span>{label}</span>
        {direction === 'asc' ? (
          <ArrowUp className="h-3 w-3 shrink-0" />
        ) : direction === 'desc' ? (
          <ArrowDown className="h-3 w-3 shrink-0" />
        ) : (
          <ArrowUpDown className="h-3 w-3 shrink-0 opacity-40 group-hover:opacity-80" />
        )}
      </button>
    </th>
  );
}

interface IndeterminateCheckboxProps {
  checked: boolean;
  indeterminate?: boolean;
  disabled?: boolean;
  title?: string;
  ariaLabel?: string;
  onChange: () => void;
  className?: string;
}

export const IndeterminateCheckbox: React.FC<IndeterminateCheckboxProps> = ({
  checked,
  indeterminate = false,
  disabled = false,
  title,
  ariaLabel,
  onChange,
  className = '',
}) => {
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (ref.current) {
      ref.current.indeterminate = indeterminate && !checked;
    }
  }, [indeterminate, checked]);

  return (
    <input
      ref={ref}
      type="checkbox"
      checked={checked}
      disabled={disabled}
      title={title}
      aria-label={ariaLabel}
      onChange={onChange}
      className={`h-3.5 w-3.5 rounded border-slate-300 accent-indigo-600 disabled:cursor-not-allowed disabled:opacity-40 ${className}`}
    />
  );
};
