import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Download,
  FileJson,
  Loader2,
  ShieldCheck,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { ApiError } from '../api/client';
import { translate, type Locale, type TranslationKey } from '../i18n';
import type { PresetImportMode, PresetServer, PresetServerInput } from '../types/api';
import {
  buildPresetsExportJson,
  parsePresetsImportJson,
  slugifyPresetId,
} from '../utils/presetsTransfer';
import { Badge, Button, inputClasses } from './ui';

export interface PresetsExportModalProps {
  open: boolean;
  locale: Locale;
  servers: PresetServer[];
  onClose: () => void;
}

export const PresetsExportModal: React.FC<PresetsExportModalProps> = ({
  open,
  locale,
  servers,
  onClose,
}) => {
  const t = (key: TranslationKey, params?: Record<string, string | number>) =>
    translate(locale, key, params);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [includeUsernames, setIncludeUsernames] = useState(false);
  const [lockCustomHosts, setLockCustomHosts] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSelectedIds(new Set(servers.map((s) => s.id)));
    setIncludeUsernames(false);
    setLockCustomHosts(false);
  }, [open, servers]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const toggleId = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectedServers = servers.filter((s) => selectedIds.has(s.id));

  const handleDownload = () => {
    if (selectedServers.length === 0) return;
    const json = buildPresetsExportJson(selectedServers, {
      includeUsernames,
      lockCustomHosts,
    });
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'presets.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-4"
      style={{ backgroundColor: 'var(--backdrop)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="wb-elevated w-full max-w-lg overflow-hidden rounded-[var(--radius-lg)]">
        <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--bg-app)] px-4 py-3">
          <div className="flex items-center gap-2">
            <Download className="h-4 w-4 text-[var(--accent)]" />
            <div>
              <h3 className="text-sm font-semibold text-[var(--text)]">
                {t('presets.exportTitle')}
              </h3>
              <p className="text-[11px] text-[var(--text-muted)]">
                {t('presets.exportSubtitle')}
              </p>
            </div>
          </div>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label={t('common.close')}>
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="space-y-3 bg-[var(--bg-elevated)] p-4">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-[var(--text-secondary)]">
              {t('login.presetsTitle')} ({selectedServers.length}/{servers.length})
            </span>
            <div className="flex items-center gap-1.5">
              <Button
                variant="ghost"
                size="xs"
                onClick={() => setSelectedIds(new Set(servers.map((s) => s.id)))}
              >
                {t('presets.exportSelectAll')}
              </Button>
              <Button variant="ghost" size="xs" onClick={() => setSelectedIds(new Set())}>
                {t('presets.exportClearAll')}
              </Button>
            </div>
          </div>

          <div className="max-h-52 space-y-1 overflow-y-auto rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-canvas)] p-2">
            {servers.map((s) => (
              <label
                key={s.id}
                className="flex cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-xs hover:bg-[var(--bg-hover)]"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <input
                    type="checkbox"
                    checked={selectedIds.has(s.id)}
                    onChange={() => toggleId(s.id)}
                    className="h-3.5 w-3.5 shrink-0 rounded-[var(--radius-sm)] border-[var(--border-strong)]"
                  />
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-[var(--text)]">{s.name}</span>
                    <span className="block truncate font-mono text-[11px] text-[var(--text-muted)]">
                      {s.host}:{s.port}
                      {s.defaultUsername ? ` · ${s.defaultUsername}` : ''}
                    </span>
                  </span>
                </span>
                <Badge tone="neutral" className="shrink-0 font-mono text-[9px] uppercase">
                  {s.engine === 'postgres' ? 'PG' : 'MSSQL'}
                </Badge>
              </label>
            ))}
          </div>

          <div className="space-y-2 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] p-3 text-xs">
            <label className="flex cursor-pointer items-center gap-2 text-[var(--text)]">
              <input
                type="checkbox"
                checked={includeUsernames}
                onChange={(e) => setIncludeUsernames(e.target.checked)}
                className="h-3.5 w-3.5 rounded-[var(--radius-sm)] border-[var(--border-strong)]"
              />
              <span>{t('presets.exportIncludeUsernames')}</span>
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-[var(--text)]">
              <input
                type="checkbox"
                checked={lockCustomHosts}
                onChange={(e) => setLockCustomHosts(e.target.checked)}
                className="h-3.5 w-3.5 rounded-[var(--radius-sm)] border-[var(--border-strong)]"
              />
              <span>{t('presets.exportLockCustomHosts')}</span>
            </label>
          </div>

          <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
            <span>{t('presets.exportNoPasswordsNote')}</span>
          </div>

          {selectedServers.length === 0 && (
            <div className="text-xs text-[var(--warning)]">{t('presets.exportNoneSelected')}</div>
          )}

          <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
            <Button variant="secondary" size="md" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="primary"
              size="md"
              disabled={selectedServers.length === 0}
              onClick={handleDownload}
            >
              <Download className="h-3.5 w-3.5" />
              {t('presets.exportDownloadButton')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
};

export interface PresetsImportModalProps {
  open: boolean;
  locale: Locale;
  existingServers: PresetServer[];
  onClose: () => void;
  onImport: (
    servers: PresetServerInput[],
    importMode: PresetImportMode,
  ) => Promise<{ added: number; updated: number; skipped: number }>;
}

export const PresetsImportModal: React.FC<PresetsImportModalProps> = ({
  open,
  locale,
  existingServers,
  onClose,
  onImport,
}) => {
  const t = (key: TranslationKey, params?: Record<string, string | number>) =>
    translate(locale, key, params);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [rawJson, setRawJson] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [importMode, setImportMode] = useState<PresetImportMode>('merge');
  const [importing, setImporting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setRawJson('');
    setFileName(null);
    setImportMode('merge');
    setImporting(false);
    setSubmitError(null);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !importing) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, importing, onClose]);

  const parsed = useMemo(() => {
    if (!rawJson.trim()) return null;
    return parsePresetsImportJson(rawJson);
  }, [rawJson]);

  const existingById = useMemo(() => {
    const map = new Map<string, PresetServer>();
    for (const s of existingServers) {
      map.set(s.id, s);
    }
    return map;
  }, [existingServers]);

  if (!open) return null;

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      setFileName(file.name);
      setRawJson(text);
      setSubmitError(null);
    } catch {
      setSubmitError(t('common.error'));
    } finally {
      e.target.value = '';
    }
  };

  const handleConfirm = async () => {
    if (!parsed || !parsed.ok) return;
    setSubmitError(null);
    setImporting(true);
    try {
      await onImport(parsed.servers, importMode);
      onClose();
    } catch (err) {
      if (err instanceof ApiError) {
        setSubmitError(err.message);
      } else {
        setSubmitError(err instanceof Error ? err.message : t('common.error'));
      }
    } finally {
      setImporting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-4"
      style={{ backgroundColor: 'var(--backdrop)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !importing) onClose();
      }}
    >
      <div className="wb-elevated w-full max-w-xl overflow-hidden rounded-[var(--radius-lg)]">
        <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--bg-app)] px-4 py-3">
          <div className="flex items-center gap-2">
            <Upload className="h-4 w-4 text-[var(--accent)]" />
            <div>
              <h3 className="text-sm font-semibold text-[var(--text)]">
                {t('presets.importTitle')}
              </h3>
              <p className="text-[11px] text-[var(--text-muted)]">
                {t('presets.importSubtitle')}
              </p>
            </div>
          </div>
          <Button
            variant="ghost"
            size="icon"
            onClick={onClose}
            disabled={importing}
            aria-label={t('common.close')}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="space-y-3 bg-[var(--bg-elevated)] p-4">
          <div className="flex items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleFileChange}
              className="hidden"
            />
            <Button
              variant="secondary"
              size="sm"
              onClick={() => fileInputRef.current?.click()}
            >
              <FileJson className="h-3.5 w-3.5" />
              {t('presets.importChooseFile')}
            </Button>
            {fileName && (
              <span className="truncate font-mono text-xs text-[var(--text-secondary)]">
                {fileName}
              </span>
            )}
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
              {t('presets.importPasteLabel')}
            </label>
            <textarea
              rows={5}
              value={rawJson}
              onChange={(e) => {
                setRawJson(e.target.value);
                setSubmitError(null);
              }}
              placeholder={t('presets.importPastePlaceholder')}
              className={inputClasses('w-full resize-y py-2 font-mono text-xs')}
            />
          </div>

          {parsed && !parsed.ok && (
            <div className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--danger-border)] bg-[var(--danger-subtle)] p-2.5 text-xs text-[var(--danger)]">
              <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="break-words">{parsed.error}</div>
            </div>
          )}

          {parsed && parsed.ok && (
            <>
              {parsed.strippedPasswords && (
                <div className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--warning-border)] bg-[var(--warning-subtle)] p-2 text-xs text-[var(--warning)]">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{t('presets.importStrippedPasswords')}</span>
                </div>
              )}

              <div>
                <div className="mb-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
                  {t('presets.importPreviewTitle', { count: parsed.servers.length })}
                </div>
                <div className="max-h-44 space-y-1 overflow-y-auto rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-canvas)] p-2">
                  {parsed.servers.map((srv, idx) => {
                    const slug = srv.id ? slugifyPresetId(srv.id) : '';
                    const match = slug ? existingById.get(slug) : undefined;
                    const isSystemSkip = match && !match.editable;
                    const isUpdate = match && match.editable && importMode === 'merge';
                    return (
                      <div
                        key={`${srv.id ?? srv.name}-${idx}`}
                        className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-medium text-[var(--text)]">{srv.name}</div>
                          <div className="truncate font-mono text-[11px] text-[var(--text-muted)]">
                            {srv.host}:{srv.port}
                            {srv.defaultDatabase ? ` / ${srv.defaultDatabase}` : ''}
                            {srv.defaultUsername ? ` · ${srv.defaultUsername}` : ''}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <Badge tone="neutral" className="font-mono text-[9px] uppercase">
                            {srv.engine === 'postgres' ? 'PG' : 'MSSQL'}
                          </Badge>
                          {isSystemSkip ? (
                            <Badge tone="warning">{t('presets.importBadgeSystemSkip')}</Badge>
                          ) : isUpdate ? (
                            <Badge tone="accent">{t('presets.importBadgeUpdate')}</Badge>
                          ) : (
                            <Badge tone="success">{t('presets.importBadgeNew')}</Badge>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] p-3 text-xs">
                <div className="text-[11px] font-medium text-[var(--text-secondary)]">
                  {t('presets.importModeLabel')}
                </div>
                <label className="flex cursor-pointer items-center gap-2 text-[var(--text)]">
                  <input
                    type="radio"
                    name="presets-import-mode"
                    checked={importMode === 'merge'}
                    onChange={() => setImportMode('merge')}
                  />
                  <span>{t('presets.importModeMerge')}</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-[var(--text)]">
                  <input
                    type="radio"
                    name="presets-import-mode"
                    checked={importMode === 'replace'}
                    onChange={() => setImportMode('replace')}
                  />
                  <span>{t('presets.importModeReplace')}</span>
                </label>
              </div>
            </>
          )}

          {submitError && (
            <div className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--danger-border)] bg-[var(--danger-subtle)] p-2.5 text-xs text-[var(--danger)]">
              <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="break-words">{submitError}</div>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
            <Button variant="secondary" size="md" onClick={onClose} disabled={importing}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="primary"
              size="md"
              disabled={!parsed || !parsed.ok || importing}
              onClick={handleConfirm}
            >
              {importing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {t('presets.importConfirmButton')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
};
