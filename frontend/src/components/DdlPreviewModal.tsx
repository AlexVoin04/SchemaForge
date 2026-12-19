import React, { useEffect, useState } from 'react';
import Editor from '@monaco-editor/react';
import {
  AlertTriangle,
  Check,
  Code2,
  Copy,
  Download,
  FileCode2,
  Info,
  Loader2,
  Play,
  ShieldAlert,
  X,
} from 'lucide-react';
import { translate, type TranslationKey } from '../i18n';
import { useAppStore } from '../store/useAppStore';
import type { DdlPreviewResult, DdlWarning } from '../types/api';
import { ensureMonacoSqlSetup } from '../utils/monacoSetup';

ensureMonacoSqlSetup();

interface DdlPreviewModalProps {
  open: boolean;
  title?: string;
  preview: DdlPreviewResult | null;
  applying?: boolean;
  allowApply?: boolean;
  downloadFileName?: string;
  connectionId?: string;
  database?: string;
  error?: string | null;
  onClose: () => void;
  onApply?: () => void;
}

export const DdlPreviewModal: React.FC<DdlPreviewModalProps> = ({
  open,
  title,
  preview,
  applying = false,
  allowApply = true,
  downloadFileName,
  connectionId,
  database,
  error,
  onClose,
  onApply,
}) => {
  const { locale, theme, openSqlTab } = useAppStore();
  const t = (key: TranslationKey, params?: Record<string, string | number>) =>
    translate(locale, key, params);

  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (open) {
      ensureMonacoSqlSetup();
      setCopied(false);
    }
  }, [open]);

  if (!open || !preview) return null;

  const displaySql =
    preview.sql.trim().length > 0
      ? preview.sql
      : `-- ${t('ddl.noChangesSql')}`;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(displaySql);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleDownload = () => {
    const blob = new Blob([displaySql], { type: 'application/sql;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = downloadFileName ?? 'schemaforge_ddl.sql';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleOpenInSqlEditor = () => {
    openSqlTab({
      connectionId,
      database,
      title: 'DDL Script',
      sql: displaySql,
      autoRun: false,
    });
    onClose();
  };

  const warningStyle = (w: DdlWarning) => {
    if (w.severity === 'destructive') {
      return {
        box: 'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-800/70 dark:bg-rose-950/40 dark:text-rose-200',
        icon: <ShieldAlert className="h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />,
      };
    }
    if (w.severity === 'warning') {
      return {
        box: 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/40 dark:text-amber-200',
        icon: <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />,
      };
    }
    return {
      box: 'border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-800/70 dark:bg-sky-950/40 dark:text-sky-200',
      icon: <Info className="h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400" />,
    };
  };

  const s = preview.summary;
  const summaryBadges: { label: string; cls: string }[] = [];
  if (s.tablesCreated > 0) {
    summaryBadges.push({
      label: t('ddl.sumTablesCreated', { n: s.tablesCreated }),
      cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300',
    });
  }
  if (s.tablesAltered > 0) {
    summaryBadges.push({
      label: t('ddl.sumTablesAltered', { n: s.tablesAltered }),
      cls: 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
    });
  }
  if (s.tablesDropped > 0) {
    summaryBadges.push({
      label: t('ddl.sumTablesDropped', { n: s.tablesDropped }),
      cls: 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300',
    });
  }
  if (s.columnsAdded > 0 || s.columnsAltered > 0 || s.columnsDropped > 0) {
    summaryBadges.push({
      label: t('ddl.sumColumns', {
        add: s.columnsAdded,
        alt: s.columnsAltered,
        del: s.columnsDropped,
      }),
      cls: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
    });
  }
  if (s.foreignKeysAdded > 0 || s.foreignKeysDropped > 0) {
    summaryBadges.push({
      label: t('ddl.sumFks', { add: s.foreignKeysAdded, del: s.foreignKeysDropped }),
      cls: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300',
    });
  }
  if (s.indexesAdded > 0 || s.indexesDropped > 0) {
    summaryBadges.push({
      label: t('ddl.sumIndexes', { add: s.indexesAdded, del: s.indexesDropped }),
      cls: 'bg-cyan-100 text-cyan-800 dark:bg-cyan-950/60 dark:text-cyan-300',
    });
  }
  if (s.constraintsAdded > 0 || s.constraintsDropped > 0) {
    summaryBadges.push({
      label: t('ddl.sumConstraints', { add: s.constraintsAdded, del: s.constraintsDropped }),
      cls: 'bg-purple-100 text-purple-800 dark:bg-purple-950/60 dark:text-purple-300',
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-xs">
      <div className="flex h-[84vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
        {/* Header */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <div className="flex items-center gap-2 min-w-0">
            <Code2 className="h-4 w-4 shrink-0 text-indigo-500" />
            <h3 className="truncate text-sm font-semibold">
              {title ?? t('ddl.previewTitle')}
            </h3>
            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              {preview.engine === 'mssql' ? 'SQL Server' : 'PostgreSQL'}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-emerald-500" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              {copied ? t('common.copied') : t('common.copy')}
            </button>

            <button
              type="button"
              onClick={handleDownload}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              <Download className="h-3.5 w-3.5" />
              .sql
            </button>

            <button
              type="button"
              onClick={handleOpenInSqlEditor}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              <FileCode2 className="h-3.5 w-3.5 text-indigo-500" />
              {t('ddl.openInSqlEditor')}
            </button>

            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Summary Badges */}
        {summaryBadges.length > 0 && (
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-slate-200 bg-slate-50 px-4 py-2 dark:border-slate-800 dark:bg-slate-950/60">
            {summaryBadges.map((badge, idx) => (
              <span
                key={idx}
                className={`rounded-md px-2 py-0.5 font-mono text-[11px] font-medium ${badge.cls}`}
              >
                {badge.label}
              </span>
            ))}
          </div>
        )}

        {/* Warnings */}
        {preview.warnings.length > 0 && (
          <div className="max-h-36 shrink-0 space-y-1.5 overflow-y-auto border-b border-slate-200 bg-slate-50/70 px-4 py-2.5 dark:border-slate-800 dark:bg-slate-950/40">
            {preview.warnings.map((w, idx) => {
              const st = warningStyle(w);
              return (
                <div
                  key={`${w.code}-${idx}`}
                  className={`flex items-start gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${st.box}`}
                >
                  {st.icon}
                  <div className="min-w-0 flex-1">
                    <span className="mr-1.5 rounded bg-black/5 px-1 py-0.2 font-mono text-[10px] font-semibold dark:bg-white/10">
                      {w.code}
                    </span>
                    <span>{w.message}</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Error banner */}
        {error && (
          <div className="shrink-0 border-b border-rose-200 bg-rose-50 px-4 py-2 font-mono text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/50 dark:text-rose-200">
            {error}
          </div>
        )}

        {/* Read-only Monaco SQL Editor */}
        <div className="min-h-0 flex-1">
          <Editor
            height="100%"
            language="sql"
            theme={theme === 'dark' ? 'vs-dark' : 'light'}
            value={displaySql}
            options={{
              readOnly: true,
              minimap: { enabled: false },
              wordWrap: 'on',
              fontSize: 13,
              lineNumbers: 'on',
              scrollBeyondLastLine: false,
              automaticLayout: true,
              renderLineHighlight: 'none',
            }}
          />
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-4 py-3 dark:border-slate-800 dark:bg-slate-950">
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {allowApply
              ? preview.hasDestructiveChanges
                ? t('ddl.destructiveHint')
                : t('ddl.transactionHint')
              : t('ddl.exportHint')}
          </p>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={applying}
              onClick={onClose}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
            >
              {t('common.close')}
            </button>

            {allowApply && onApply && (
              <button
                type="button"
                disabled={applying || !preview.hasChanges}
                onClick={onApply}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium text-white shadow-xs disabled:opacity-40 ${
                  preview.hasDestructiveChanges
                    ? 'bg-rose-600 hover:bg-rose-700'
                    : 'bg-indigo-600 hover:bg-indigo-700'
                }`}
              >
                {applying ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                {applying ? t('ddl.applying') : t('ddl.applyToDb')}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
