import React from 'react';

export function inputClasses(extra?: string): string {
  return `h-7 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text)] placeholder:text-[var(--text-muted)] outline-none transition-colors focus:border-[var(--accent)] disabled:opacity-50${extra ? ` ${extra}` : ''}`;
}

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className = '', ...props }, ref) => (
    <input ref={ref} className={inputClasses(className)} {...props} />
  ),
);

Input.displayName = 'Input';
