import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowLeftRight, X } from 'lucide-react';
import { translate, type TranslationKey } from '../i18n';
import { useAppStore } from '../store/useAppStore';
import { DataTransferWizard } from './DataTransferWizard';
import { Button } from './ui';

interface LiveContext {
  connectionId?: string;
  database?: string;
  schema?: string;
  table?: string;
  subTab: 'export' | 'import' | 'script';
  exportSourceKind: 'table' | 'schema' | 'query';
  importMode: 'existing' | 'new';
}

export const DataTransferModal: React.FC = () => {
  const { locale, connections, activeConnectionId, dataTransferModal, closeDataTransferModal } =
    useAppStore();

  const t = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) =>
      translate(locale, key, params),
    [locale],
  );

  const [isBusy, setIsBusy] = useState(false);
  const [busyWarningVisible, setBusyWarningVisible] = useState(false);
  const [liveCtx, setLiveCtx] = useState<LiveContext>(() => ({
    connectionId: dataTransferModal.connectionId,
    database: dataTransferModal.database,
    schema: dataTransferModal.schema,
    table: dataTransferModal.table,
    subTab:
      dataTransferModal.initialTab === 'import'
        ? 'import'
        : dataTransferModal.initialTab === 'sql'
          ? 'script'
          : 'export',
    exportSourceKind:
      dataTransferModal.exportSourceKind ??
      (dataTransferModal.sqlQuery !== undefined
        ? 'query'
        : dataTransferModal.table
          ? 'table'
          : dataTransferModal.schema
            ? 'schema'
            : 'table'),
    importMode: dataTransferModal.importTargetMode ?? 'existing',
  }));

  useEffect(() => {
    if (!isBusy) {
      setBusyWarningVisible(false);
    }
  }, [isBusy]);

  const attemptClose = useCallback(() => {
    if (isBusy) {
      setBusyWarningVisible(true);
      return;
    }
    closeDataTransferModal();
  }, [isBusy, closeDataTransferModal]);

  useEffect(() => {
    if (!dataTransferModal.isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        attemptClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [dataTransferModal.isOpen, attemptClose]);

  const handleContextChange = useCallback((ctx: LiveContext) => {
    setLiveCtx((prev) => {
      if (
        prev.connectionId === ctx.connectionId &&
        prev.database === ctx.database &&
        prev.schema === ctx.schema &&
        prev.table === ctx.table &&
        prev.subTab === ctx.subTab &&
        prev.exportSourceKind === ctx.exportSourceKind &&
        prev.importMode === ctx.importMode
      ) {
        return prev;
      }
      return ctx;
    });
  }, []);

  const targetConn = useMemo(() => {
    const cid = liveCtx.connectionId ?? dataTransferModal.connectionId ?? activeConnectionId;
    return connections.find((c) => c.id === cid) ?? connections[0] ?? null;
  }, [connections, liveCtx.connectionId, dataTransferModal.connectionId, activeConnectionId]);

  const contextBadgeText = useMemo(() => {
    if (!targetConn) return '';
    const connPart = `${targetConn.username}@${targetConn.host}`;
    const dbPart = liveCtx.database ?? dataTransferModal.database ?? targetConn.database;
    const schemaPart = liveCtx.schema ?? dataTransferModal.schema;
    const tablePart = liveCtx.table ?? dataTransferModal.table;

    const showTable =
      tablePart &&
      ((liveCtx.subTab === 'export' && liveCtx.exportSourceKind === 'table') ||
        (liveCtx.subTab === 'import' && liveCtx.importMode === 'existing'));
    const showSchema =
      schemaPart &&
      liveCtx.subTab !== 'script' &&
      !(liveCtx.subTab === 'export' && liveCtx.exportSourceKind === 'query');

    const objectParts = [dbPart];
    if (showSchema) objectParts.push(schemaPart);
    if (showTable) objectParts.push(tablePart);

    const objectPath = objectParts.filter(Boolean).join('.');
    return objectPath ? `${connPart} · ${objectPath}` : connPart;
  }, [targetConn, liveCtx, dataTransferModal]);

  if (!dataTransferModal.isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'var(--backdrop)' }}
      onClick={attemptClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('transfer.modalTitle')}
        onClick={(e) => e.stopPropagation()}
        className="wb-elevated flex max-h-[88vh] w-[92vw] max-w-4xl flex-col overflow-hidden rounded-[var(--radius-lg)]"
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--bg-app)] px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <ArrowLeftRight className="h-4 w-4 shrink-0 text-[var(--accent)]" />
            <h2 className="shrink-0 text-sm font-semibold text-[var(--text)]">
              {t('transfer.modalTitle')}
            </h2>
            {contextBadgeText && (
              <span
                title={contextBadgeText}
                className="truncate rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-[11px] tabular-nums text-[var(--text-muted)]"
              >
                {contextBadgeText}
              </span>
            )}
          </div>
          <Button
            variant="ghost"
            size="icon-xs"
            disabled={isBusy}
            onClick={attemptClose}
            title={isBusy ? t('transfer.closeBlockedBusy') : t('common.close')}
            aria-label={t('common.close')}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        {/* Busy close protection warning */}
        {isBusy && busyWarningVisible && (
          <div className="flex shrink-0 items-center gap-2 border-b border-[var(--warning-border)] bg-[var(--warning-subtle)] px-4 py-2 text-xs text-[var(--warning)]">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>{t('transfer.closeBlockedBusy')}</span>
          </div>
        )}

        {/* Modal Body */}
        <div className="min-h-0 flex-1 overflow-hidden">
          <DataTransferWizard
            initialContext={dataTransferModal}
            onBusyChange={setIsBusy}
            onContextChange={handleContextChange}
            onOpenSqlInEditor={closeDataTransferModal}
          />
        </div>
      </div>
    </div>
  );
};
