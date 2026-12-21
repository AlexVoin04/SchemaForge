import React from 'react';

export function selectClasses(extra?: string): string {
  return `h-7 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-canvas)] px-2 text-xs text-[var(--text)] outline-none transition-colors focus:border-[var(--accent)] disabled:opacity-50${extra ? ` ${extra}` : ''}`;
}

export interface SelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {}

export const Select = React.forwardRef<HTMLSelectElement, SelectProps>(
  ({ className = '', ...props }, ref) => (
    <select ref={ref} className={selectClasses(className)} {...props} />
  ),
);

Select.displayName = 'Select';
