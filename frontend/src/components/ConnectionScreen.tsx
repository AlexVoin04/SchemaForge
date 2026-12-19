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

  const card = (
    <div className="w-full max-w-4xl rounded-2xl border border-slate-200 bg-white shadow-xl dark:border-slate-800 dark:bg-slate-900 overflow-hidden">
      {/* Header strip */}
      <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4 dark:border-slate-800">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-sm">
            <Database className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-lg font-semibold tracking-tight">{t('app.title')}</h1>
              <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                {mode === 'desktop' ? (
                  <Monitor className="h-3 w-3" />
                ) : (
                  <Globe className="h-3 w-3" />
                )}
                {mode === 'desktop' ? t('mode.desktop') : t('mode.web')} v{version}
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">{t('app.subtitle')}</p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {!modalMode && (
            <>
              <button
                type="button"
                onClick={toggleLocale}
                className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                {t('lang.toggle')}
              </button>
              <button
                type="button"
                onClick={toggleTheme}
                title={theme === 'dark' ? t('theme.toLight') : t('theme.toDark')}
                className="rounded-lg border border-slate-200 p-1.5 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </button>
            </>
          )}
          {modalMode && onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label={t('common.close')}
              className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Main content */}
      <form onSubmit={handleSubmit} className="grid grid-cols-1 md:grid-cols-12">
        {/* Left column: Presets */}
        <div className="border-b border-slate-200 bg-slate-50/70 p-6 md:col-span-5 md:border-b-0 md:border-r dark:border-slate-800 dark:bg-slate-950/50">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              {t('login.presetsTitle')}
            </h2>
            {locked && (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-950/70 dark:text-amber-300">
                <Lock className="h-3 w-3" />
                Locked
              </span>
            )}
          </div>

          {hasPresets ? (
            <div className="space-y-2.5">
              {presets.servers.map((preset) => {
                const active = entryMode === 'preset' && selectedPresetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => selectPreset(preset)}
                    className={`w-full rounded-xl border p-3.5 text-left transition ${
                      active
                        ? 'border-indigo-500 bg-indigo-50/80 ring-1 ring-indigo-500 dark:border-indigo-400 dark:bg-indigo-950/40'
                        : 'border-slate-200 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <Server className="h-4 w-4 shrink-0 text-slate-400" />
                        <span className="truncate text-sm font-medium">{preset.name}</span>
                      </div>
                      <span
                        className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                          preset.engine === 'postgres'
                            ? 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300'
                            : 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300'
                        }`}
                      >
                        {preset.engine === 'postgres' ? 'PG' : 'MSSQL'}
                      </span>
                    </div>
                    <div className="mt-1.5 font-mono text-xs text-slate-500 dark:text-slate-400">
                      {preset.host}:{preset.port}
                      {preset.defaultDatabase ? ` / ${preset.defaultDatabase}` : ''}
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-slate-300 p-4 text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
              {t('login.noPresets')}
            </div>
          )}

          {locked && (
            <div className="mt-4 flex gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{t('login.lockedBanner')}</span>
            </div>
          )}

          {presets.allowlistActive && (
            <div className="mt-3 flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-300">
              <ShieldCheck className="h-4 w-4 shrink-0" />
              <span>{t('login.allowlistActive')}</span>
            </div>
          )}
        </div>

        {/* Right column: Form */}
        <div className="space-y-4 p-6 md:col-span-7">
          <div>
            <h2 className="text-base font-semibold">{t('login.heading')}</h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              {t('login.subheading')}
            </p>
          </div>

          {!locked && (
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5 dark:border-slate-800 dark:bg-slate-950">
              <button
                type="button"
                disabled={!hasPresets}
                onClick={() => setEntryMode('preset')}
                className={`rounded-md px-3 py-1 text-xs font-medium transition ${
                  entryMode === 'preset'
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white'
                    : 'text-slate-500 hover:text-slate-800 disabled:opacity-40 dark:text-slate-400'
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
                className={`rounded-md px-3 py-1 text-xs font-medium transition ${
                  entryMode === 'manual'
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white'
                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
                }`}
              >
                {t('login.manualTab')}
              </button>
            </div>
          )}

          {!locked && entryMode === 'manual' && (
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  {t('login.engine')}
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {(['postgres', 'mssql'] as DbEngine[]).map((eng) => (
                    <button
                      key={eng}
                      type="button"
                      onClick={() => handleEngineSwitch(eng)}
                      className={`rounded-lg border px-3 py-2 text-xs font-medium transition ${
                        engine === eng
                          ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-400 dark:bg-indigo-950/40 dark:text-indigo-200'
                          : 'border-slate-200 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800'
                      }`}
                    >
                      {t(`login.engine.${eng}`)}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-12 gap-3">
                <div className="col-span-8">
                  <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    {t('login.host')}
                  </label>
                  <input
                    type="text"
                    value={host}
                    onChange={(e) => setHost(e.target.value)}
                    placeholder={t('login.hostPlaceholder')}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div className="col-span-4">
                  <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    {t('login.port')}
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    value={port}
                    onChange={(e) => setPort(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Database & Optional label */}
          <div className="grid grid-cols-12 gap-3">
            <div className="col-span-6">
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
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
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div className="col-span-6">
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                {t('login.name')}
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('login.namePlaceholder')}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
          </div>

          {/* MSSQL Auth selector */}
          {effectiveEngine === 'mssql' && (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                {t('login.authMode')}
              </label>
              <select
                value={mssqlAuth}
                onChange={(e) => setMssqlAuth(e.target.value as MssqlAuthMode)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 dark:border-slate-700 dark:bg-slate-950"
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
                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  {t('login.auth.sspiHint')}
                </p>
              )}
            </div>
          )}

          {/* Credentials */}
          {isWindowsIntegrated ? (
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300">
              {t('login.auth.integratedInfo')}
            </div>
          ) : (
            <div className="grid grid-cols-12 gap-3">
              <div className="col-span-6">
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  {t('login.username')}
                </label>
                <input
                  type="text"
                  autoComplete="off"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder={t('login.usernamePlaceholder')}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div className="col-span-6">
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  {t('login.password')}
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={t('login.passwordPlaceholder')}
                    className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-3 pr-9 text-sm outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 dark:border-slate-700 dark:bg-slate-950"
                  />
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* TLS options (only editable when unlocked & manual) */}
          {!locked && entryMode === 'manual' && effectiveEngine === 'postgres' && (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                {t('login.sslMode')}
              </label>
              <select
                value={sslMode}
                onChange={(e) => setSslMode(e.target.value as SslMode)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 dark:border-slate-700 dark:bg-slate-950"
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
            <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={trustServerCertificate}
                onChange={(e) => setTrustServerCertificate(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              <span>{t('login.trustCert')}</span>
            </label>
          )}

          {/* Shared-PC privacy checkbox */}
          <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs cursor-pointer dark:border-slate-800 dark:bg-slate-950/60">
            <input
              type="checkbox"
              checked={doNotSaveOnThisPc}
              onChange={(e) => setDoNotSaveOnThisPc(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
            <span>
              <span className="block font-medium text-slate-800 dark:text-slate-200">
                {t('login.doNotSave')}
              </span>
              <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                {t('login.doNotSaveHint')}
              </span>
            </span>
          </label>

          {/* Inline test feedback / error */}
          {testResult && (
            <div className="flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <div className="min-w-0">
                <div className="font-semibold">{t('login.testSuccess')}</div>
                <div className="mt-0.5 truncate opacity-90">{testResult.version}</div>
                <div className="mt-1 flex flex-wrap gap-3 font-mono text-[11px] opacity-80">
                  <span>{t('login.db', { db: testResult.database })}</span>
                  <span>{t('login.user', { user: testResult.currentUser })}</span>
                  <span>{t('login.latency', { ms: testResult.latencyMs })}</span>
                </div>
              </div>
            </div>
          )}

          {errorMsg && (
            <div className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
              <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
              <div className="break-words">{errorMsg}</div>
            </div>
          )}

          {/* Action buttons */}
          <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              disabled={testing || connecting}
              onClick={handleTest}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
            >
              {testing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <PlugZap className="h-4 w-4" />
              )}
              {testing ? t('login.testing') : t('login.testButton')}
            </button>

            <button
              type="submit"
              disabled={testing || connecting}
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-5 py-2 text-sm font-medium text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50"
            >
              {connecting && <Loader2 className="h-4 w-4 animate-spin" />}
              {connecting ? t('login.connecting') : t('login.connectButton')}
            </button>
          </div>
        </div>
      </form>
    </div>
  );

  if (modalMode) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm">
        {card}
      </div>
    );
  }

  return (
    <div className="flex min-h-full items-center justify-center bg-gradient-to-br from-slate-100 via-slate-50 to-indigo-50/40 p-4 dark:from-slate-950 dark:via-slate-950 dark:to-indigo-950/30">
      {card}
    </div>
  );
};
