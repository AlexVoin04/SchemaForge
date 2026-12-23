import React, { useEffect, useState } from 'react';
import { Loader2, Server, ShieldCheck, X, XCircle } from 'lucide-react';
import { ApiError } from '../api/client';
import { translate, type Locale, type TranslationKey } from '../i18n';
import type {
  DbEngine,
  MssqlAuthMode,
  PresetServerInput,
  RuntimeMode,
  SslMode,
} from '../types/api';
import { Button, inputClasses, selectClasses } from './ui';

export interface ServerPresetModalProps {
  open: boolean;
  mode: RuntimeMode;
  locale: Locale;
  editingId?: string | null;
  initialValues?: Partial<PresetServerInput>;
  onClose: () => void;
  onSave: (input: PresetServerInput) => Promise<void>;
}

export const ServerPresetModal: React.FC<ServerPresetModalProps> = ({
  open,
  mode,
  locale,
  editingId,
  initialValues,
  onClose,
  onSave,
}) => {
  const t = (key: TranslationKey, params?: Record<string, string | number>) =>
    translate(locale, key, params);

  const [name, setName] = useState('');
  const [engine, setEngine] = useState<DbEngine>('postgres');
  const [host, setHost] = useState('127.0.0.1');
  const [port, setPort] = useState<string>('5432');
  const [defaultDatabase, setDefaultDatabase] = useState('');
  const [defaultUsername, setDefaultUsername] = useState('');
  const [sslMode, setSslMode] = useState<SslMode>('prefer');
  const [trustServerCertificate, setTrustServerCertificate] = useState(true);
  const [mssqlAuth, setMssqlAuth] = useState<MssqlAuthMode>('sqlLogin');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const initEngine: DbEngine = initialValues?.engine ?? 'postgres';
    setName(initialValues?.name ?? '');
    setEngine(initEngine);
    setHost(initialValues?.host ?? '127.0.0.1');
    setPort(
      String(initialValues?.port ?? (initEngine === 'mssql' ? 1433 : 5432)),
    );
    setDefaultDatabase(initialValues?.defaultDatabase ?? '');
    setDefaultUsername(initialValues?.defaultUsername ?? '');
    setSslMode(initialValues?.sslMode ?? 'prefer');
    setTrustServerCertificate(
      initialValues?.trustServerCertificate ?? initEngine === 'mssql',
    );
    setMssqlAuth(initialValues?.mssqlAuth ?? 'sqlLogin');
    setErrorMsg(null);
    setSaving(false);
  }, [open, initialValues]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, saving, onClose]);

  if (!open) return null;

  const handleEngineSwitch = (next: DbEngine) => {
    setEngine(next);
    const currentNum = Number(port);
    if (
      !port.trim() ||
      (next === 'mssql' && currentNum === 5432) ||
      (next === 'postgres' && currentNum === 1433)
    ) {
      setPort(next === 'mssql' ? '1433' : '5432');
    }
    if (next === 'mssql') {
      setTrustServerCertificate(true);
    } else {
      setMssqlAuth('sqlLogin');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const trimmedName = name.trim();
    if (!trimmedName) {
      setErrorMsg(t('presets.validationNameRequired'));
      return;
    }

    const trimmedHost = host.trim();
    if (!trimmedHost) {
      setErrorMsg(t('presets.validationHostRequired'));
      return;
    }

    const portNum = Number(port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      setErrorMsg(t('presets.validationPortInvalid'));
      return;
    }

    const payload: PresetServerInput = {
      name: trimmedName,
      engine,
      host: trimmedHost,
      port: portNum,
      defaultDatabase: defaultDatabase.trim() || undefined,
      defaultUsername: defaultUsername.trim() || undefined,
      trustServerCertificate: engine === 'mssql' ? trustServerCertificate : false,
      sslMode: engine === 'postgres' ? sslMode : 'prefer',
      mssqlAuth: engine === 'mssql' ? mssqlAuth : 'sqlLogin',
    };

    setSaving(true);
    try {
      await onSave(payload);
      onClose();
    } catch (err) {
      if (err instanceof ApiError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg(err instanceof Error ? err.message : t('common.error'));
      }
    } finally {
      setSaving(false);
    }
  };

  const fieldCls = inputClasses('w-full h-8');
  const selectCls = selectClasses('w-full h-8');

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-4"
      style={{ backgroundColor: 'var(--backdrop)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <div className="wb-elevated w-full max-w-lg overflow-hidden rounded-[var(--radius-lg)]">
        <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--bg-app)] px-4 py-3">
          <div className="flex items-center gap-2">
            <Server className="h-4 w-4 text-[var(--accent)]" />
            <h3 className="text-sm font-semibold text-[var(--text)]">
              {editingId ? t('presets.modalEditTitle') : t('presets.modalAddTitle')}
            </h3>
          </div>
          <Button
            variant="ghost"
            size="icon"
            onClick={onClose}
            disabled={saving}
            aria-label={t('common.close')}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3 bg-[var(--bg-elevated)] p-4">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
              {t('presets.nameLabel')}
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('presets.namePlaceholder')}
              className={fieldCls}
              autoFocus
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
              {t('login.engine')}
            </label>
            <div className="grid grid-cols-2 gap-2">
              {(['postgres', 'mssql'] as DbEngine[]).map((eng) => (
                <button
                  key={eng}
                  type="button"
                  onClick={() => handleEngineSwitch(eng)}
                  className={`h-8 rounded-[var(--radius-sm)] border px-3 text-xs font-medium transition-colors ${
                    engine === eng
                      ? 'border-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--text)]'
                      : 'border-[var(--border)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]'
                  }`}
                >
                  {t(`login.engine.${eng}`)}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-12 gap-2.5">
            <div className="col-span-8">
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                {t('login.host')}
              </label>
              <input
                type="text"
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder={t('login.hostPlaceholder')}
                className={`${fieldCls} font-mono`}
              />
            </div>
            <div className="col-span-4">
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                {t('login.port')}
              </label>
              <input
                type="number"
                min={1}
                max={65535}
                value={port}
                onChange={(e) => setPort(e.target.value)}
                className={`${fieldCls} font-mono tabular-nums`}
              />
            </div>
          </div>

          <div className="grid grid-cols-12 gap-2.5">
            <div className="col-span-6">
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                {t('presets.defaultDbLabel')}
              </label>
              <input
                type="text"
                value={defaultDatabase}
                onChange={(e) => setDefaultDatabase(e.target.value)}
                placeholder={
                  engine === 'postgres'
                    ? t('login.databasePlaceholderPg')
                    : t('login.databasePlaceholderMssql')
                }
                className={`${fieldCls} font-mono`}
              />
            </div>
            <div className="col-span-6">
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                {t('presets.defaultUserLabel')}
              </label>
              <input
                type="text"
                value={defaultUsername}
                onChange={(e) => setDefaultUsername(e.target.value)}
                placeholder={t('presets.defaultUserPlaceholder')}
                className={fieldCls}
              />
            </div>
          </div>

          {engine === 'postgres' ? (
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                {t('login.sslMode')}
              </label>
              <select
                value={sslMode}
                onChange={(e) => setSslMode(e.target.value as SslMode)}
                className={selectCls}
              >
                {(['disable', 'prefer', 'require', 'verify-ca', 'verify-full'] as SslMode[]).map(
                  (m) => (
                    <option key={m} value={m}>
                      {t(`login.ssl.${m}` as TranslationKey)}
                    </option>
                  ),
                )}
              </select>
            </div>
          ) : (
            <div className="space-y-2.5">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                  {t('login.authMode')}
                </label>
                <select
                  value={mssqlAuth}
                  onChange={(e) => setMssqlAuth(e.target.value as MssqlAuthMode)}
                  className={selectCls}
                >
                  <option value="sqlLogin">{t('login.auth.sqlLogin')}</option>
                  <option value="windowsIntegrated" disabled={mode !== 'desktop'}>
                    {t('login.auth.windowsIntegrated')}
                    {mode !== 'desktop' ? ` (${t('mode.desktop')})` : ''}
                  </option>
                  <option value="windowsCredentials" disabled={mode !== 'desktop'}>
                    {t('login.auth.windowsCredentials')}
                    {mode !== 'desktop' ? ` (${t('mode.desktop')})` : ''}
                  </option>
                </select>
              </div>
              <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={trustServerCertificate}
                  onChange={(e) => setTrustServerCertificate(e.target.checked)}
                  className="h-3.5 w-3.5 rounded-[var(--radius-sm)] border-[var(--border-strong)]"
                />
                <span>{t('login.trustCert')}</span>
              </label>
            </div>
          )}

          <div className="flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] text-[var(--text-muted)]">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
            <span>{t('presets.passwordNeverSavedNote')}</span>
          </div>

          {errorMsg && (
            <div className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--danger-border)] bg-[var(--danger-subtle)] p-2.5 text-xs text-[var(--danger)]">
              <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="break-words">{errorMsg}</div>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
            <Button variant="secondary" size="md" onClick={onClose} disabled={saving}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant="primary" size="md" disabled={saving}>
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {t('common.save')}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
};
