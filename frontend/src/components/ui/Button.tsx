import React from 'react';

export type ButtonVariant =
  | 'primary'
  | 'secondary'
  | 'ghost'
  | 'run'
  | 'danger-ghost'
  | 'danger';

export type ButtonSize = 'xs' | 'sm' | 'md' | 'icon' | 'icon-xs';

const BASE =
  'inline-flex items-center justify-center gap-1.5 font-medium whitespace-nowrap select-none transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:pointer-events-none disabled:opacity-45';

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'border border-transparent bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)]',
  secondary:
    'border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text)] hover:bg-[var(--bg-hover)]',
  ghost:
    'border border-transparent bg-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]',
  run:
    'border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text)] hover:bg-[var(--run-subtle)] hover:border-[var(--run)]',
  'danger-ghost':
    'border border-transparent bg-transparent text-[var(--text-secondary)] hover:bg-[var(--danger-subtle)] hover:text-[var(--danger)]',
  danger:
    'border border-transparent bg-[var(--danger-fill)] text-white hover:bg-[var(--danger-hover)]',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  xs: 'h-6 rounded-[var(--radius-sm)] px-2 text-[11px]',
  sm: 'h-7 rounded-[var(--radius-sm)] px-2.5 text-xs',
  md: 'h-8 rounded-[var(--radius-md)] px-3.5 text-xs',
  icon: 'h-7 w-7 rounded-[var(--radius-sm)] p-0',
  'icon-xs': 'h-6 w-6 rounded-[var(--radius-sm)] p-0',
};

export function buttonClasses(
  variant: ButtonVariant = 'secondary',
  size: ButtonSize = 'sm',
  extra?: string,
): string {
  return `${BASE} ${VARIANT_CLASSES[variant]} ${SIZE_CLASSES[size]}${extra ? ` ${extra}` : ''}`;
}

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ variant = 'secondary', size = 'sm', className = '', type = 'button', ...props }, ref) => (
    <button
      ref={ref}
      type={type}
      className={buttonClasses(variant, size, className)}
      {...props}
    />
  ),
);

Button.displayName = 'Button';
