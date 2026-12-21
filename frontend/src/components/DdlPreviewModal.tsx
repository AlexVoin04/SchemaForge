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
import { ensureMonacoSqlSetup, getMonacoTheme } from '../utils/monacoSetup';
import { Badge, type BadgeTone, Button } from './ui';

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
        box: 'border-[var(--danger-border)] bg-[var(--danger-subtle)] text-[var(--danger)]',
        icon: <ShieldAlert className="h-3.5 w-3.5 shrink-0" />,
      };
    }
    if (w.severity === 'warning') {
      return {
        box: 'border-[var(--warning-border)] bg-[var(--warning-subtle)] text-[var(--warning)]',
        icon: <AlertTriangle className="h-3.5 w-3.5 shrink-0" />,
      };
    }
    return {
      box: 'border-[var(--border)] bg-[var(--bg-surface)] text-[var(--text-secondary)]',
      icon: <Info className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />,
    };
  };

  const s = preview.summary;
  const summaryBadges: { label: string; tone: BadgeTone }[] = [];
  if (s.tablesCreated > 0) {
    summaryBadges.push({ label: t('ddl.sumTablesCreated', { n: s.tablesCreated }), tone: 'success' });
  }
  if (s.tablesAltered > 0) {
    summaryBadges.push({ label: t('ddl.sumTablesAltered', { n: s.tablesAltered }), tone: 'warning' });
  }
  if (s.tablesDropped > 0) {
    summaryBadges.push({ label: t('ddl.sumTablesDropped', { n: s.tablesDropped }), tone: 'danger' });
  }
  if (s.columnsAdded > 0 || s.columnsAltered > 0 || s.columnsDropped > 0) {
    summaryBadges.push({
      label: t('ddl.sumColumns', {
        add: s.columnsAdded,
        alt: s.columnsAltered,
        del: s.columnsDropped,
      }),
      tone: 'neutral',
    });
  }
  if (s.foreignKeysAdded > 0 || s.foreignKeysDropped > 0) {
    summaryBadges.push({
      label: t('ddl.sumFks', { add: s.foreignKeysAdded, del: s.foreignKeysDropped }),
      tone: 'neutral',
    });
  }
  if (s.indexesAdded > 0 || s.indexesDropped > 0) {
    summaryBadges.push({
      label: t('ddl.sumIndexes', { add: s.indexesAdded, del: s.indexesDropped }),
      tone: 'neutral',
    });
  }
  if (s.constraintsAdded > 0 || s.constraintsDropped > 0) {
    summaryBadges.push({
      label: t('ddl.sumConstraints', { add: s.constraintsAdded, del: s.constraintsDropped }),
      tone: 'neutral',
    });
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'var(--backdrop)' }}
    >
      <div className="wb-elevated flex h-[84vh] w-full max-w-4xl flex-col overflow-hidden rounded-[var(--radius-lg)]">
        {/* Header */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-app)] px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <Code2 className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
            <h3 className="truncate text-xs font-semibold text-[var(--text)]">
              {title ?? t('ddl.previewTitle')}
            </h3>
            <Badge tone="neutral" className="font-mono uppercase">
              {preview.engine === 'mssql' ? 'SQL Server' : 'PostgreSQL'}
            </Badge>
          </div>

          <div className="flex items-center gap-1.5">
            <Button variant="secondary" size="xs" onClick={() => void handleCopy()}>
              {copied ? (
                <Check className="h-3 w-3 text-[var(--run)]" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
              {copied ? t('common.copied') : t('common.copy')}
            </Button>

            <Button variant="secondary" size="xs" onClick={handleDownload}>
              <Download className="h-3 w-3" />
              .sql
            </Button>

            <Button variant="secondary" size="xs" onClick={handleOpenInSqlEditor}>
              <FileCode2 className="h-3 w-3" />
              {t('ddl.openInSqlEditor')}
            </Button>

            <Button variant="ghost" size="icon-xs" onClick={onClose}>
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>

        {/* Summary Badges */}
        {summaryBadges.length > 0 && (
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-[var(--border)] bg-[var(--bg-surface)] px-4 py-1.5">
            {summaryBadges.map((badge, idx) => (
              <Badge key={idx} tone={badge.tone} className="font-mono tabular-nums">
                {badge.label}
              </Badge>
            ))}
          </div>
        )}

        {/* Warnings */}
        {preview.warnings.length > 0 && (
          <div className="max-h-36 shrink-0 space-y-1.5 overflow-y-auto border-b border-[var(--border)] bg-[var(--bg-surface)] px-4 py-2">
            {preview.warnings.map((w, idx) => {
              const st = warningStyle(w);
              return (
                <div
                  key={`${w.code}-${idx}`}
                  className={`flex items-start gap-2 rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs ${st.box}`}
                >
                  {st.icon}
                  <div className="min-w-0 flex-1">
                    <span className="mr-1.5 rounded-[var(--radius-sm)] border border-current/25 px-1 py-0.2 font-mono text-[10px] font-semibold">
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
          <div className="shrink-0 border-b border-[var(--danger-border)] bg-[var(--danger-subtle)] px-4 py-2 font-mono text-xs text-[var(--danger)]">
            {error}
          </div>
        )}

        {/* Read-only Monaco SQL Editor */}
        <div className="min-h-0 flex-1 bg-[var(--bg-canvas)]">
          <Editor
            height="100%"
            language="sql"
            theme={getMonacoTheme(theme)}
            value={displaySql}
            options={{
              readOnly: true,
              minimap: { enabled: false },
              wordWrap: 'on',
              fontSize: 13,
              fontFamily: "'JetBrains Mono', 'Cascadia Mono', 'Consolas', ui-monospace, monospace",
              lineNumbers: 'on',
              scrollBeyondLastLine: false,
              automaticLayout: true,
              renderLineHighlight: 'none',
            }}
          />
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-[var(--border)] bg-[var(--bg-app)] px-4 py-2.5">
          <p className="text-[11px] text-[var(--text-muted)]">
            {allowApply
              ? preview.hasDestructiveChanges
                ? t('ddl.destructiveHint')
                : t('ddl.transactionHint')
              : t('ddl.exportHint')}
          </p>

          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" disabled={applying} onClick={onClose}>
              {t('common.close')}
            </Button>

            {allowApply && onApply && (
              <Button
                variant={preview.hasDestructiveChanges ? 'danger' : 'primary'}
                size="sm"
                disabled={applying || !preview.hasChanges}
                onClick={onApply}
              >
                {applying ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                {applying ? t('ddl.applying') : t('ddl.applyToDb')}
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
