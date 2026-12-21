import React from 'react';

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'pk';

const TONE_CLASSES: Record<BadgeTone, string> = {
  neutral:
    'border-[var(--border)] bg-[var(--bg-surface)] text-[var(--text-secondary)]',
  accent:
    'border-[var(--accent-border)] bg-[var(--accent-subtle)] text-[var(--accent)]',
  success:
    'border-[var(--run-border)] bg-[var(--run-subtle)] text-[var(--run)]',
  warning:
    'border-[var(--warning-border)] bg-[var(--warning-subtle)] text-[var(--warning)]',
  danger:
    'border-[var(--danger-border)] bg-[var(--danger-subtle)] text-[var(--danger)]',
  pk:
    'border-[var(--pk-border)] bg-[var(--warning-subtle)] text-[var(--pk)]',
};

const DOT_CLASSES: Record<BadgeTone, string> = {
  neutral: 'bg-[var(--text-muted)]',
  accent: 'bg-[var(--accent)]',
  success: 'bg-[var(--run)]',
  warning: 'bg-[var(--warning)]',
  danger: 'bg-[var(--danger)]',
  pk: 'bg-[var(--pk)]',
};

export function badgeClasses(tone: BadgeTone = 'neutral', extra?: string): string {
  return `inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border px-1.5 py-0.5 text-[10px] font-medium leading-tight ${TONE_CLASSES[tone]}${extra ? ` ${extra}` : ''}`;
}

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  dot?: boolean;
}

export const Badge: React.FC<BadgeProps> = ({
  tone = 'neutral',
  dot = false,
  className = '',
  children,
  ...props
}) => (
  <span className={badgeClasses(tone, className)} {...props}>
    {dot && <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT_CLASSES[tone]}`} />}
    {children}
  </span>
);
