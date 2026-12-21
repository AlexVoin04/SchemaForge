import React, { useEffect, useState } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Loader2, X } from 'lucide-react';
import { translate, type Locale, type TranslationKey } from '../../i18n';
import { isBulkConfirmValid } from '../../utils/adminTable';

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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4">
      <div
        role="dialog"
        aria-modal="true"
        className={`flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border bg-white shadow-2xl dark:bg-slate-900 ${
          isDanger
            ? 'border-rose-200 dark:border-rose-900/70'
            : 'border-amber-200 dark:border-amber-900/70'
        }`}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
          <h3
            className={`flex items-center gap-2 text-sm font-semibold ${
              isDanger
                ? 'text-rose-700 dark:text-rose-300'
                : 'text-amber-700 dark:text-amber-300'
            }`}
          >
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{title}</span>
          </h3>
          <button
            type="button"
            disabled={running}
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 disabled:opacity-40 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {!report ? (
            <>
              <p className="text-slate-600 dark:text-slate-300">{description}</p>

              {/* Scrollable list of exact names */}
              <div className="max-h-52 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-2 dark:border-slate-700 dark:bg-slate-950/70">
                <ul className="space-y-1">
                  {items.map((item) => (
                    <li
                      key={item.key}
                      className="flex items-center justify-between gap-3 rounded-md bg-white px-2.5 py-1.5 font-mono text-[11px] text-slate-800 shadow-sm dark:bg-slate-900 dark:text-slate-100"
                    >
                      <span className="truncate font-semibold">{item.label}</span>
                      {item.meta && (
                        <span className="shrink-0 truncate max-w-[160px] text-[10px] text-slate-500 dark:text-slate-400">
                          {item.meta}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>

              {optionalCheckbox && (
                <label className="flex cursor-pointer items-center gap-2 text-slate-700 dark:text-slate-200">
                  <input
                    type="checkbox"
                    disabled={running}
                    checked={optionalCheckbox.checked}
                    onChange={(e) => optionalCheckbox.onChange(e.target.checked)}
                    className={`rounded ${isDanger ? 'accent-rose-600' : 'accent-amber-600'}`}
                  />
                  <span>{optionalCheckbox.label}</span>
                </label>
              )}

              {needsConfirm && (
                <div className="space-y-1.5">
                  <label className="block font-medium text-slate-700 dark:text-slate-200">
                    {t('admin.bulkConfirmInputLabel', { count: items.length })}
                  </label>
                  <input
                    type="text"
                    autoFocus
                    disabled={running}
                    value={confirmInput}
                    onChange={(e) => setConfirmInput(e.target.value)}
                    placeholder={String(items.length)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-rose-500 focus:outline-none focus:ring-1 focus:ring-rose-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                  />
                </div>
              )}

              {running && progress && (
                <div className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-950/60">
                  <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-slate-700 dark:text-slate-200">
                    <span className="flex items-center gap-1.5">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-500" />
                      {t('admin.bulkProgress', {
                        current: Math.min(progress.done + 1, progress.total),
                        total: progress.total,
                        name: progress.current,
                      })}
                    </span>
                    <span className="font-mono">{progressPct}%</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                    <div
                      className={`h-full transition-all duration-200 ${
                        isDanger ? 'bg-rose-600' : 'bg-amber-500'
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
                className={`flex items-start gap-2.5 rounded-xl border p-3.5 ${
                  report.errors.length === 0
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200'
                    : 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200'
                }`}
              >
                {report.errors.length === 0 ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                )}
                <div className="space-y-0.5">
                  <div className="font-semibold">
                    {t('admin.bulkResultSummary', {
                      ok: report.succeededKeys.length,
                      fail: report.errors.length,
                    })}
                  </div>
                  {report.errors.length > 0 && (
                    <div className="text-[11px] opacity-85">
                      {t('admin.bulkResultFailedHint')}
                    </div>
                  )}
                </div>
              </div>

              {report.errors.length > 0 && (
                <div className="max-h-52 space-y-1.5 overflow-y-auto rounded-lg border border-rose-200 bg-rose-50/50 p-2.5 dark:border-rose-900/60 dark:bg-rose-950/30">
                  {report.errors.map((err) => (
                    <div
                      key={err.key}
                      className="rounded-md bg-white px-2.5 py-2 text-[11px] shadow-sm dark:bg-slate-900"
                    >
                      <div className="font-mono font-semibold text-rose-700 dark:text-rose-300">
                        {err.label}
                      </div>
                      <div className="mt-0.5 text-slate-600 dark:text-slate-300">{err.error}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-5 py-3 dark:border-slate-800">
          {!report ? (
            <>
              <button
                type="button"
                disabled={running}
                onClick={onClose}
                className="rounded-lg border border-slate-200 px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                disabled={!confirmOk || running}
                onClick={() => void handleStart()}
                className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-1.5 text-xs font-semibold text-white disabled:opacity-40 ${
                  isDanger
                    ? 'bg-rose-600 hover:bg-rose-700'
                    : 'bg-amber-600 hover:bg-amber-700'
                }`}
              >
                {running && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {confirmButtonLabel}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              {t('common.close')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
