import React, { useEffect, useState } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Loader2, X } from 'lucide-react';
import { translate, type Locale, type TranslationKey } from '../../i18n';
import { isBulkConfirmValid } from '../../utils/adminTable';
import { Button, inputClasses } from '../ui';

export interface BulkConfirmItem {
  key: string;
  label: string;
  meta?: string;
}

export interface BulkExecutionItemError {
  key: string;
  label: string;
  error: string;
}

export interface BulkExecutionReport {
  succeededKeys: string[];
  errors: BulkExecutionItemError[];
}

interface BulkConfirmModalProps {
  locale: Locale;
  title: string;
  description: string;
  items: BulkConfirmItem[];
  confirmButtonLabel: string;
  variant?: 'danger' | 'warning';
  requireTypedConfirm?: boolean;
  optionalCheckbox?: {
    label: string;
    checked: boolean;
    onChange: (checked: boolean) => void;
  };
  onExecute: (onProgress: (done: number, total: number, currentLabel: string) => void) => Promise<BulkExecutionReport>;
  onClose: () => void;
}

export const BulkConfirmModal: React.FC<BulkConfirmModalProps> = ({
  locale,
  title,
  description,
  items,
  confirmButtonLabel,
  variant = 'danger',
  requireTypedConfirm = false,
  optionalCheckbox,
  onExecute,
  onClose,
}) => {
  const t = (key: TranslationKey, params?: Record<string, string | number>) =>
    translate(locale, key, params);

  const [confirmInput, setConfirmInput] = useState('');
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number; current: string } | null>(
    null,
  );
  const [report, setReport] = useState<BulkExecutionReport | null>(null);

  const needsConfirm = requireTypedConfirm && items.length >= 2;
  const confirmOk = !needsConfirm || isBulkConfirmValid(confirmInput, items.length);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !running) {
        onClose();
      }
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [running, onClose]);

  const handleStart = async () => {
    if (running || !confirmOk) return;
    setRunning(true);
    setProgress({ done: 0, total: items.length, current: items[0]?.label ?? '' });
    try {
      const result = await onExecute((done, total, currentLabel) => {
        setProgress({ done, total, current: currentLabel });
      });
      setReport(result);
    } finally {
      setRunning(false);
    }
  };

  const isDanger = variant === 'danger';
  const progressPct =
    progress && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'var(--backdrop)' }}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="wb-elevated flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-[var(--radius-lg)]"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--bg-app)] px-4 py-3">
          <h3
            className={`flex items-center gap-2 text-[13px] font-semibold ${
              isDanger ? 'text-[var(--danger)]' : 'text-[var(--warning)]'
            }`}
          >
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{title}</span>
          </h3>
          <Button variant="ghost" size="icon-xs" disabled={running} onClick={onClose}>
            <X className="h-4 w-4" />
          </Button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto bg-[var(--bg-elevated)] p-4 space-y-3.5 text-xs">
          {!report ? (
            <>
              <p className="text-[var(--text-secondary)]">{description}</p>

              {/* Scrollable list of exact names */}
              <div className="max-h-52 overflow-y-auto rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)] p-2">
                <ul className="space-y-1">
                  {items.map((item) => (
                    <li
                      key={item.key}
                      className="flex items-center justify-between gap-3 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1 font-mono text-[11px] text-[var(--text)]"
                    >
                      <span className="truncate font-semibold">{item.label}</span>
                      {item.meta && (
                        <span className="shrink-0 truncate max-w-[160px] text-[10px] text-[var(--text-muted)]">
                          {item.meta}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>

              {optionalCheckbox && (
                <label className="flex cursor-pointer items-center gap-2 text-[var(--text)]">
                  <input
                    type="checkbox"
                    disabled={running}
                    checked={optionalCheckbox.checked}
                    onChange={(e) => optionalCheckbox.onChange(e.target.checked)}
                    className="h-3.5 w-3.5 rounded-[var(--radius-sm)] accent-[var(--accent)]"
                  />
                  <span>{optionalCheckbox.label}</span>
                </label>
              )}

              {needsConfirm && (
                <div className="space-y-1.5">
                  <label className="block font-medium text-[var(--text)]">
                    {t('admin.bulkConfirmInputLabel', { count: items.length })}
                  </label>
                  <input
                    type="text"
                    autoFocus
                    disabled={running}
                    value={confirmInput}
                    onChange={(e) => setConfirmInput(e.target.value)}
                    placeholder={String(items.length)}
                    className={inputClasses('w-full font-mono tabular-nums')}
                  />
                </div>
              )}

              {running && progress && (
                <div className="space-y-1.5 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)] p-3">
                  <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-[var(--text)]">
                    <span className="flex items-center gap-1.5">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                      {t('admin.bulkProgress', {
                        current: Math.min(progress.done + 1, progress.total),
                        total: progress.total,
                        name: progress.current,
                      })}
                    </span>
                    <span className="font-mono tabular-nums">{progressPct}%</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-hover)]">
                    <div
                      className={`h-full transition-all duration-200 ${
                        isDanger ? 'bg-[var(--danger)]' : 'bg-[var(--warning)]'
                      }`}
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="space-y-3">
              <div
                className={`flex items-start gap-2.5 rounded-[var(--radius-md)] border p-3 ${
                  report.errors.length === 0
                    ? 'border-[var(--run)] bg-[var(--run-subtle)] text-[var(--text)]'
                    : 'border-[var(--warning)] bg-[var(--warning-subtle)] text-[var(--text)]'
                }`}
              >
                {report.errors.length === 0 ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--run)]" />
                ) : (
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warning)]" />
                )}
                <div className="space-y-0.5">
                  <div className="font-semibold tabular-nums">
                    {t('admin.bulkResultSummary', {
                      ok: report.succeededKeys.length,
                      fail: report.errors.length,
                    })}
                  </div>
                  {report.errors.length > 0 && (
                    <div className="text-[11px] text-[var(--text-secondary)]">
                      {t('admin.bulkResultFailedHint')}
                    </div>
                  )}
                </div>
              </div>

              {report.errors.length > 0 && (
                <div className="max-h-52 space-y-1.5 overflow-y-auto rounded-[var(--radius-md)] border border-[var(--danger)] bg-[var(--danger-subtle)] p-2.5">
                  {report.errors.map((err) => (
                    <div
                      key={err.key}
                      className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-canvas)] px-2.5 py-2 text-[11px]"
                    >
                      <div className="font-mono font-semibold text-[var(--danger)]">
                        {err.label}
                      </div>
                      <div className="mt-0.5 text-[var(--text-secondary)]">{err.error}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-[var(--border)] bg-[var(--bg-app)] px-4 py-2.5">
          {!report ? (
            <>
              <Button variant="secondary" size="sm" disabled={running} onClick={onClose}>
                {t('common.cancel')}
              </Button>
              <Button
                variant={isDanger ? 'danger' : 'primary'}
                size="sm"
                disabled={!confirmOk || running}
                onClick={() => void handleStart()}
              >
                {running && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {confirmButtonLabel}
              </Button>
            </>
          ) : (
            <Button variant="primary" size="sm" onClick={onClose}>
              {t('common.close')}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
};
