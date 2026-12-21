import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Database,
  Eye,
  EyeOff,
  Globe,
  Loader2,
  Lock,
  Monitor,
  Moon,
  PlugZap,
  Server,
  ShieldCheck,
  Sun,
  X,
  XCircle,
} from 'lucide-react';
import { apiClient, ApiError } from '../api/client';
import { translate, type TranslationKey } from '../i18n';
import { loadLastConnectionHint, useAppStore } from '../store/useAppStore';
import type {
  ConnectionRequest,
  DbEngine,
  MssqlAuthMode,
  PresetServer,
  ServerInfo,
  SslMode,
} from '../types/api';
import { Badge, Button, inputClasses, selectClasses } from './ui';

interface ConnectionScreenProps {
  modalMode?: boolean;
  onClose?: () => void;
}

export const ConnectionScreen: React.FC<ConnectionScreenProps> = ({ modalMode = false, onClose }) => {
  const {
    mode,
    version,
    theme,
    locale,
    presets,
    doNotSaveOnThisPc,
    toggleTheme,
    toggleLocale,
    setDoNotSaveOnThisPc,
    connect,
  } = useAppStore();

  const t = (key: TranslationKey, params?: Record<string, string | number>) =>
    translate(locale, key, params);

  const hint = useMemo(() => loadLastConnectionHint(), []);
  const hasPresets = presets.servers.length > 0;
  const locked = presets.lockCustomHosts;

  const initialPreset = useMemo<PresetServer | null>(() => {
    if (!hasPresets) return null;
    if (hint?.presetId) {
      const found = presets.servers.find((s) => s.id === hint.presetId);
      if (found) return found;
    }
    return presets.servers[0];
  }, [hasPresets, hint, presets.servers]);

  const [entryMode, setEntryMode] = useState<'preset' | 'manual'>(
    locked || hasPresets ? 'preset' : 'manual',
  );
  const [selectedPresetId, setSelectedPresetId] = useState<string>(initialPreset?.id ?? '');

  const [name, setName] = useState('');
  const [engine, setEngine] = useState<DbEngine>(
    initialPreset?.engine ?? (hint?.engine === 'mssql' ? 'mssql' : 'postgres'),
  );
  const [host, setHost] = useState(initialPreset?.host ?? hint?.host ?? '127.0.0.1');
  const [port, setPort] = useState<number>(initialPreset?.port ?? hint?.port ?? 5432);
  const [database, setDatabase] = useState(initialPreset?.defaultDatabase ?? hint?.database ?? '');
  const [username, setUsername] = useState(hint?.username ?? '');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [sslMode, setSslMode] = useState<SslMode>(initialPreset?.sslMode ?? 'prefer');
  const [trustServerCertificate, setTrustServerCertificate] = useState<boolean>(
    initialPreset?.trustServerCertificate ?? true,
  );
  const [mssqlAuth, setMssqlAuth] = useState<MssqlAuthMode>(
    initialPreset?.mssqlAuth ?? 'sqlLogin',
  );

  const [testing, setTesting] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [testResult, setTestResult] = useState<ServerInfo | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const selectedPreset = presets.servers.find((p) => p.id === selectedPresetId) ?? null;
  const effectiveEngine: DbEngine =
    entryMode === 'preset' && selectedPreset ? selectedPreset.engine : engine;

  const isWindowsIntegrated =
    effectiveEngine === 'mssql' && mssqlAuth === 'windowsIntegrated';

  const selectPreset = (preset: PresetServer) => {
    setSelectedPresetId(preset.id);
    setEntryMode('preset');
    setEngine(preset.engine);
    setHost(preset.host);
    setPort(preset.port);
    setDatabase(preset.defaultDatabase ?? '');
    setSslMode(preset.sslMode);
    setTrustServerCertificate(preset.trustServerCertificate);
    setMssqlAuth(preset.mssqlAuth ?? 'sqlLogin');
    setTestResult(null);
    setErrorMsg(null);
  };

  const handleEngineSwitch = (next: DbEngine) => {
    setEngine(next);
    setPort(next === 'postgres' ? 5432 : 1433);
    if (next === 'mssql') {
      setTrustServerCertificate(true);
    } else {
      setMssqlAuth('sqlLogin');
    }
    setTestResult(null);
    setErrorMsg(null);
  };

  const buildRequest = (): ConnectionRequest | null => {
    if (locked || entryMode === 'preset') {
      if (!selectedPreset) {
        setErrorMsg(t('login.presetRequired'));
        return null;
      }
      if (!isWindowsIntegrated && !username.trim()) {
        setErrorMsg(t('login.usernameRequired'));
        return null;
      }
      return {
        name: name.trim() || undefined,
        presetId: selectedPreset.id,
        database: database.trim(),
        username: isWindowsIntegrated ? '' : username.trim(),
        password: isWindowsIntegrated ? undefined : password,
        mssqlAuth: selectedPreset.engine === 'mssql' ? mssqlAuth : undefined,
      };
    }

    if (!host.trim()) {
      setErrorMsg(t('login.hostRequired'));
      return null;
    }
    if (!isWindowsIntegrated && !username.trim()) {
      setErrorMsg(t('login.usernameRequired'));
      return null;
    }

    return {
      name: name.trim() || undefined,
      engine,
      host: host.trim(),
      port: Number(port) || (engine === 'postgres' ? 5432 : 1433),
      database: database.trim(),
      username: isWindowsIntegrated ? '' : username.trim(),
      password: isWindowsIntegrated ? undefined : password,
      sslMode,
      trustServerCertificate,
      mssqlAuth: engine === 'mssql' ? mssqlAuth : undefined,
    };
  };

  const formatError = (err: unknown): string => {
    if (err instanceof ApiError) {
      if (err.code === 'NETWORK_ERROR') return t('error.network');
      return err.detail ? `${err.message} (${err.detail})` : err.message;
    }
    return err instanceof Error ? err.message : t('common.error');
  };

  const handleTest = async () => {
    setErrorMsg(null);
    setTestResult(null);
    const payload = buildRequest();
    if (!payload) return;

    setTesting(true);
    try {
      const info = await apiClient.testConnection(payload);
      setTestResult(info);
    } catch (err) {
      setErrorMsg(formatError(err));
    } finally {
      setTesting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const payload = buildRequest();
    if (!payload) return;

    setConnecting(true);
    try {
      await connect(payload);
      setPassword('');
    } catch (err) {
      setErrorMsg(formatError(err));
    } finally {
      setConnecting(false);
    }
  };

  const fieldCls = inputClasses('w-full h-8');
  const selectCls = selectClasses('w-full h-8');

  const card = (
    <div className="wb-elevated w-full max-w-4xl overflow-hidden rounded-[var(--radius-lg)]">
      {/* Header strip */}
      <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--bg-app)] px-5 py-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-[var(--radius-md)] bg-[var(--accent)] text-white">
            <Database className="h-4 w-4" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-semibold tracking-tight text-[var(--text)]">
                {t('app.title')}
              </h1>
              <Badge tone="neutral" className="font-mono tabular-nums">
                {mode === 'desktop' ? (
                  <Monitor className="h-2.5 w-2.5" />
                ) : (
                  <Globe className="h-2.5 w-2.5" />
                )}
                {mode === 'desktop' ? t('mode.desktop') : t('mode.web')} v{version}
              </Badge>
            </div>
            <p className="text-[11px] text-[var(--text-muted)]">{t('app.subtitle')}</p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {!modalMode && (
            <>
              <Button variant="ghost" size="xs" onClick={toggleLocale} className="h-7 font-mono">
                {t('lang.toggle')}
              </Button>
              <Button
                variant="ghost"
                size="icon"
                onClick={toggleTheme}
                title={theme === 'dark' ? t('theme.toLight') : t('theme.toDark')}
              >
                {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              </Button>
            </>
          )}
          {modalMode && onClose && (
            <Button
              variant="ghost"
              size="icon"
              onClick={onClose}
              aria-label={t('common.close')}
            >
              <X className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>

      {/* Main content */}
      <form onSubmit={handleSubmit} className="grid grid-cols-1 md:grid-cols-12">
        {/* Left column: Presets */}
        <div className="border-b border-[var(--border)] bg-[var(--bg-sidebar)] p-4 md:col-span-5 md:border-b-0 md:border-r">
          <div className="mb-2.5 flex items-center justify-between">
            <h2 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              {t('login.presetsTitle')}
            </h2>
            {locked && (
              <Badge tone="warning">
                <Lock className="h-2.5 w-2.5" />
                Locked
              </Badge>
            )}
          </div>

          {hasPresets ? (
            <div className="space-y-1.5">
              {presets.servers.map((preset) => {
                const active = entryMode === 'preset' && selectedPresetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => selectPreset(preset)}
                    className={`relative w-full rounded-[var(--radius-sm)] border px-3 py-2 text-left transition-colors ${
                      active
                        ? 'border-[var(--border-strong)] border-l-2 border-l-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--text)]'
                        : 'border-[var(--border)] bg-[var(--bg-canvas)] text-[var(--text)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <Server
                          className={`h-3.5 w-3.5 shrink-0 ${
                            active ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'
                          }`}
                        />
                        <span className="truncate text-xs font-medium">{preset.name}</span>
                      </div>
                      <Badge tone="neutral" className="shrink-0 font-mono text-[9px] uppercase">
                        {preset.engine === 'postgres' ? 'PG' : 'MSSQL'}
                      </Badge>
                    </div>
                    <div className="mt-1 pl-5 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                      {preset.host}:{preset.port}
                      {preset.defaultDatabase ? ` / ${preset.defaultDatabase}` : ''}
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="rounded-[var(--radius-sm)] border border-dashed border-[var(--border-strong)] p-3 text-xs text-[var(--text-muted)]">
              {t('login.noPresets')}
            </div>
          )}

          {locked && (
            <div className="mt-3 flex gap-2 rounded-[var(--radius-sm)] border border-[var(--warning-border)] bg-[var(--warning-subtle)] p-2.5 text-xs text-[var(--warning)]">
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{t('login.lockedBanner')}</span>
            </div>
          )}

          {presets.allowlistActive && (
            <div className="mt-2.5 flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--run-border)] bg-[var(--run-subtle)] px-2.5 py-2 text-xs text-[var(--run)]">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              <span>{t('login.allowlistActive')}</span>
            </div>
          )}
        </div>

        {/* Right column: Form */}
        <div className="space-y-3.5 bg-[var(--bg-elevated)] p-5 md:col-span-7">
          <div>
            <h2 className="text-sm font-semibold text-[var(--text)]">{t('login.heading')}</h2>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
              {t('login.subheading')}
            </p>
          </div>

          {!locked && (
            <div className="inline-flex rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] p-0.5">
              <button
                type="button"
                disabled={!hasPresets}
                onClick={() => setEntryMode('preset')}
                className={`rounded-[3px] px-2.5 py-1 text-xs font-medium transition-colors ${
                  entryMode === 'preset'
                    ? 'bg-[var(--bg-canvas)] text-[var(--text)] border border-[var(--border)]'
                    : 'border border-transparent text-[var(--text-secondary)] hover:text-[var(--text)] disabled:opacity-40'
                }`}
              >
                {t('login.presetTab')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setEntryMode('manual');
                  setTestResult(null);
                  setErrorMsg(null);
                }}
                className={`rounded-[3px] px-2.5 py-1 text-xs font-medium transition-colors ${
                  entryMode === 'manual'
                    ? 'bg-[var(--bg-canvas)] text-[var(--text)] border border-[var(--border)]'
                    : 'border border-transparent text-[var(--text-secondary)] hover:text-[var(--text)]'
                }`}
              >
                {t('login.manualTab')}
              </button>
            </div>
          )}

          {!locked && entryMode === 'manual' && (
            <div className="space-y-3">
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
                    onChange={(e) => setPort(Number(e.target.value))}
                    className={`${fieldCls} font-mono tabular-nums`}
                  />
                </div>
              </div>
            </div>
          )}

          {/* Database & Optional label */}
          <div className="grid grid-cols-12 gap-2.5">
            <div className="col-span-6">
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                {t('login.database')}
              </label>
              <input
                type="text"
                value={database}
                onChange={(e) => setDatabase(e.target.value)}
                placeholder={
                  effectiveEngine === 'postgres'
                    ? t('login.databasePlaceholderPg')
                    : t('login.databasePlaceholderMssql')
                }
                className={`${fieldCls} font-mono`}
              />
            </div>
            <div className="col-span-6">
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                {t('login.name')}
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('login.namePlaceholder')}
                className={fieldCls}
              />
            </div>
          </div>

          {/* MSSQL Auth selector */}
          {effectiveEngine === 'mssql' && (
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
              {mode !== 'desktop' && (
                <p className="mt-1 text-[11px] text-[var(--text-muted)]">
                  {t('login.auth.sspiHint')}
                </p>
              )}
            </div>
          )}

          {/* Credentials */}
          {isWindowsIntegrated ? (
            <div className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-secondary)]">
              {t('login.auth.integratedInfo')}
            </div>
          ) : (
            <div className="grid grid-cols-12 gap-2.5">
              <div className="col-span-6">
                <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                  {t('login.username')}
                </label>
                <input
                  type="text"
                  autoComplete="off"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder={t('login.usernamePlaceholder')}
                  className={fieldCls}
                />
              </div>
              <div className="col-span-6">
                <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                  {t('login.password')}
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={t('login.passwordPlaceholder')}
                    className={`${fieldCls} pr-8`}
                  />
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text)]"
                  >
                    {showPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* TLS options (only editable when unlocked & manual) */}
          {!locked && entryMode === 'manual' && effectiveEngine === 'postgres' && (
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
          )}

          {!locked && entryMode === 'manual' && effectiveEngine === 'mssql' && (
            <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text-secondary)]">
              <input
                type="checkbox"
                checked={trustServerCertificate}
                onChange={(e) => setTrustServerCertificate(e.target.checked)}
                className="h-3.5 w-3.5 rounded-[var(--radius-sm)] border-[var(--border-strong)]"
              />
              <span>{t('login.trustCert')}</span>
            </label>
          )}

          {/* Shared-PC privacy checkbox */}
          <label className="flex cursor-pointer items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-3 py-2 text-xs">
            <input
              type="checkbox"
              checked={doNotSaveOnThisPc}
              onChange={(e) => setDoNotSaveOnThisPc(e.target.checked)}
              className="mt-0.5 h-3.5 w-3.5 rounded-[var(--radius-sm)] border-[var(--border-strong)]"
            />
            <span>
              <span className="block font-medium text-[var(--text)]">
                {t('login.doNotSave')}
              </span>
              <span className="block text-[11px] text-[var(--text-muted)]">
                {t('login.doNotSaveHint')}
              </span>
            </span>
          </label>

          {/* Inline test feedback / error */}
          {testResult && (
            <div className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--run-border)] bg-[var(--run-subtle)] p-2.5 text-xs text-[var(--text)]">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--run)]" />
              <div className="min-w-0">
                <div className="font-semibold text-[var(--run)]">{t('login.testSuccess')}</div>
                <div className="mt-0.5 truncate text-[var(--text-secondary)]">{testResult.version}</div>
                <div className="mt-1 flex flex-wrap gap-3 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                  <span>{t('login.db', { db: testResult.database })}</span>
                  <span>{t('login.user', { user: testResult.currentUser })}</span>
                  <span>{t('login.latency', { ms: testResult.latencyMs })}</span>
                </div>
              </div>
            </div>
          )}

          {errorMsg && (
            <div className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--danger-border)] bg-[var(--danger-subtle)] p-2.5 text-xs text-[var(--danger)]">
              <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="break-words">{errorMsg}</div>
            </div>
          )}

          {/* Action buttons */}
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
            <Button
              variant="secondary"
              size="md"
              disabled={testing || connecting}
              onClick={handleTest}
            >
              {testing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <PlugZap className="h-3.5 w-3.5" />
              )}
              {testing ? t('login.testing') : t('login.testButton')}
            </Button>

            <Button
              type="submit"
              variant="primary"
              size="md"
              disabled={testing || connecting}
            >
              {connecting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {connecting ? t('login.connecting') : t('login.connectButton')}
            </Button>
          </div>
        </div>
      </form>
    </div>
  );

  if (modalMode) {
    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center p-4"
        style={{ backgroundColor: 'var(--backdrop)' }}
      >
        {card}
      </div>
    );
  }

  return (
    <div className="flex min-h-full items-center justify-center bg-[var(--bg-canvas)] p-4">
      {card}
    </div>
  );
};
