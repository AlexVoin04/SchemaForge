import React, { useEffect, useMemo, useState } from 'react';
import {
  BookmarkPlus,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  FileJson,
  Globe,
  Info,
  Loader2,
  Lock,
  Monitor,
  Moon,
  Pencil,
  PlugZap,
  Plus,
  Server,
  ShieldCheck,
  Sun,
  Trash2,
  Upload,
  User,
  X,
  XCircle,
} from 'lucide-react';
import { apiClient, ApiError } from '../api/client';
import logoMark from '../assets/logo-mark.svg';
import { translate, type TranslationKey } from '../i18n';
import { loadLastConnectionHint, useAppStore } from '../store/useAppStore';
import type {
  ConnectionRequest,
  DbEngine,
  MssqlAuthMode,
  PresetImportMode,
  PresetServer,
  PresetServerInput,
  ServerInfo,
  SslMode,
} from '../types/api';
import { PresetsExportModal, PresetsImportModal } from './PresetsTransferModals';
import { ServerPresetModal } from './ServerPresetModal';
import { Badge, Button, inputClasses, selectClasses } from './ui';

interface ConnectionScreenProps {
  modalMode?: boolean;
  onClose?: () => void;
}

function shortenPath(fullPath: string): string {
  const normalized = fullPath.replace(/\\/g, '/');
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length <= 2) return fullPath;
  const sep = fullPath.includes('\\') ? '\\' : '/';
  return `…${sep}${parts.slice(-2).join(sep)}`;
}

export const ConnectionScreen: React.FC<ConnectionScreenProps> = ({ modalMode = false, onClose }) => {
  const {
    mode,
    version,
    theme,
    locale,
    presets,
    browserPresets,
    doNotSaveOnThisPc,
    toggleTheme,
    toggleLocale,
    setDoNotSaveOnThisPc,
    connect,
    addServerPreset,
    updateServerPreset,
    deleteServerPreset,
    importServerPresets,
  } = useAppStore();

  const t = (key: TranslationKey, params?: Record<string, string | number>) =>
    translate(locale, key, params);

  const locked = presets.lockCustomHosts;

  const allServers = useMemo<PresetServer[]>(() => {
    if (mode === 'desktop') {
      return presets.servers;
    }
    const systemServers: PresetServer[] = presets.servers.map((s) => ({
      ...s,
      editable: false,
      source: 'system',
      isBrowserLocal: false,
    }));
    if (locked) {
      return systemServers;
    }
    const systemIds = new Set(systemServers.map((s) => s.id));
    const localUserServers = browserPresets
      .filter((s) => !systemIds.has(s.id))
      .map((s) => ({
        ...s,
        editable: true,
        source: 'user' as const,
        isBrowserLocal: true,
      }));
    return [...systemServers, ...localUserServers];
  }, [mode, presets.servers, browserPresets, locked]);

  const hint = useMemo(() => loadLastConnectionHint(), []);
  const hasPresets = allServers.length > 0;

  const initialPreset = useMemo<PresetServer | null>(() => {
    if (!hasPresets) return null;
    if (hint?.presetId) {
      const found = allServers.find((s) => s.id === hint.presetId);
      if (found) return found;
    }
    return allServers[0];
  }, [hasPresets, hint, allServers]);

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
  const [username, setUsername] = useState(
    initialPreset?.defaultUsername ?? hint?.username ?? '',
  );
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

  // Preset management modal state
  const [presetModalOpen, setPresetModalOpen] = useState(false);
  const [editingPresetId, setEditingPresetId] = useState<string | null>(null);
  const [presetModalInitial, setPresetModalInitial] = useState<Partial<PresetServerInput> | undefined>(
    undefined,
  );
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [presetNotice, setPresetNotice] = useState<string | null>(null);

  const selectedPreset = allServers.find((p) => p.id === selectedPresetId) ?? null;

  // Keep selectedPresetId valid if list changes (e.g., deletion or import)
  useEffect(() => {
    if (allServers.length === 0) {
      if (selectedPresetId) setSelectedPresetId('');
      if (!locked && entryMode === 'preset') {
        setEntryMode('manual');
      }
      return;
    }
    if (!selectedPresetId || !allServers.some((s) => s.id === selectedPresetId)) {
      const first = allServers[0];
      setSelectedPresetId(first.id);
      if (entryMode === 'preset' || locked) {
        setEngine(first.engine);
        setHost(first.host);
        setPort(first.port);
        setDatabase(first.defaultDatabase ?? '');
        if (first.defaultUsername) {
          setUsername(first.defaultUsername);
        }
        setSslMode(first.sslMode);
        setTrustServerCertificate(first.trustServerCertificate);
        setMssqlAuth(first.mssqlAuth ?? 'sqlLogin');
      }
    }
  }, [allServers, selectedPresetId, entryMode, locked]);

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
    if (preset.defaultUsername) {
      setUsername(preset.defaultUsername);
    }
    setSslMode(preset.sslMode);
    setTrustServerCertificate(preset.trustServerCertificate);
    setMssqlAuth(preset.mssqlAuth ?? 'sqlLogin');
    setTestResult(null);
    setErrorMsg(null);
    setConfirmDeleteId(null);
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

  const openAddPresetModal = () => {
    setEditingPresetId(null);
    setPresetModalInitial(undefined);
    setPresetModalOpen(true);
    setConfirmDeleteId(null);
  };

  const openSaveFromManualModal = () => {
    setEditingPresetId(null);
    setPresetModalInitial({
      name: name.trim() || `${host.trim() || '127.0.0.1'}:${Number(port) || (engine === 'postgres' ? 5432 : 1433)}`,
      engine,
      host: host.trim() || '127.0.0.1',
      port: Number(port) || (engine === 'postgres' ? 5432 : 1433),
      defaultDatabase: database.trim() || undefined,
      defaultUsername: username.trim() || undefined,
      sslMode,
      trustServerCertificate,
      mssqlAuth,
    });
    setPresetModalOpen(true);
    setConfirmDeleteId(null);
  };

  const openEditPresetModal = (preset: PresetServer) => {
    setEditingPresetId(preset.id);
    setPresetModalInitial({
      name: preset.name,
      engine: preset.engine,
      host: preset.host,
      port: preset.port,
      defaultDatabase: preset.defaultDatabase,
      defaultUsername: preset.defaultUsername,
      sslMode: preset.sslMode,
      trustServerCertificate: preset.trustServerCertificate,
      mssqlAuth: preset.mssqlAuth,
    });
    setPresetModalOpen(true);
    setConfirmDeleteId(null);
  };

  const handleSavePreset = async (input: PresetServerInput) => {
    let saved: PresetServer;
    if (editingPresetId) {
      saved = await updateServerPreset(editingPresetId, input);
    } else {
      saved = await addServerPreset(input);
    }
    selectPreset(saved);
    setPresetNotice(t('presets.savedToast', { name: saved.name }));
  };

  const handleDeletePreset = async (id: string) => {
    setDeletingId(id);
    setErrorMsg(null);
    try {
      await deleteServerPreset(id);
      setConfirmDeleteId(null);
    } catch (err) {
      setErrorMsg(formatError(err));
    } finally {
      setDeletingId(null);
    }
  };

  const handleImportPresets = async (
    servers: PresetServerInput[],
    importMode: PresetImportMode,
  ) => {
    const summary = await importServerPresets(servers, importMode);
    setPresetNotice(
      t('presets.importSummary', {
        added: summary.added,
        updated: summary.updated,
        skipped: summary.skipped,
      }),
    );
    return summary;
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
      // Browser-local servers in Web/Docker mode are sent as normal connection requests
      // (without presetId) so the server always enforces ALLOWED_DB_HOSTS.
      if (selectedPreset.isBrowserLocal) {
        return {
          name: name.trim() || selectedPreset.name,
          engine: selectedPreset.engine,
          host: selectedPreset.host,
          port: selectedPreset.port,
          database: database.trim(),
          username: isWindowsIntegrated ? '' : username.trim(),
          password: isWindowsIntegrated ? undefined : password,
          sslMode: selectedPreset.sslMode,
          trustServerCertificate: selectedPreset.trustServerCertificate,
          mssqlAuth: selectedPreset.engine === 'mssql' ? mssqlAuth : undefined,
        };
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
          <img
            src={logoMark}
            alt="SchemaForge"
            width={36}
            height={36}
            className="h-9 w-9 shrink-0"
          />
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
        <div className="flex flex-col border-b border-[var(--border)] bg-[var(--bg-sidebar)] p-4 md:col-span-5 md:border-b-0 md:border-r">
          <div className="mb-2 flex items-center justify-between gap-2">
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

          {/* Compact server management toolbar */}
          {(!locked || hasPresets) && (
            <div className="mb-2.5 flex flex-wrap items-center gap-1">
              {!locked && (
                <>
                  <Button variant="secondary" size="xs" onClick={openAddPresetModal}>
                    <Plus className="h-3 w-3" />
                    {t('presets.addButton')}
                  </Button>
                  <Button variant="ghost" size="xs" onClick={() => setImportModalOpen(true)}>
                    <Upload className="h-3 w-3" />
                    {t('presets.importButton')}
                  </Button>
                </>
              )}
              {hasPresets && (
                <Button variant="ghost" size="xs" onClick={() => setExportModalOpen(true)}>
                  <Download className="h-3 w-3" />
                  {t('presets.exportButton')}
                </Button>
              )}
            </div>
          )}

          {presetNotice && (
            <div className="mb-2.5 flex items-start justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--run-border)] bg-[var(--run-subtle)] px-2.5 py-1.5 text-[11px] text-[var(--run)]">
              <span>{presetNotice}</span>
              <button
                type="button"
                onClick={() => setPresetNotice(null)}
                className="shrink-0 opacity-70 hover:opacity-100"
                aria-label={t('common.close')}
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          {hasPresets ? (
            <div className="max-h-[340px] space-y-1.5 overflow-y-auto pr-0.5">
              {allServers.map((preset) => {
                const active = entryMode === 'preset' && selectedPresetId === preset.id;
                const isConfirmingDelete = confirmDeleteId === preset.id;
                return (
                  <div
                    key={preset.id}
                    className={`group relative rounded-[var(--radius-sm)] border transition-colors ${
                      active
                        ? 'border-[var(--border-strong)] border-l-2 border-l-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--text)]'
                        : 'border-[var(--border)] bg-[var(--bg-canvas)] text-[var(--text)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => selectPreset(preset)}
                      className="w-full px-3 py-2 text-left"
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
                        <div className="flex shrink-0 items-center gap-1">
                          {!preset.editable && (
                            <span
                              title={t('presets.systemPresetTooltip')}
                              className="text-[var(--text-muted)]"
                            >
                              <Lock className="h-3 w-3" />
                            </span>
                          )}
                          <Badge tone="neutral" className="font-mono text-[9px] uppercase">
                            {preset.engine === 'postgres' ? 'PG' : 'MSSQL'}
                          </Badge>
                        </div>
                      </div>
                      <div className="mt-1 flex items-center justify-between gap-2 pl-5">
                        <span className="truncate font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                          {preset.host}:{preset.port}
                          {preset.defaultDatabase ? ` / ${preset.defaultDatabase}` : ''}
                        </span>
                      </div>
                      {preset.defaultUsername && (
                        <div className="mt-0.5 flex items-center gap-1 pl-5 text-[11px] text-[var(--text-muted)]">
                          <User className="h-2.5 w-2.5 shrink-0" />
                          <span className="truncate font-mono">{preset.defaultUsername}</span>
                        </div>
                      )}
                    </button>

                    {preset.editable && !locked && !isConfirmingDelete && (
                      <div className="absolute bottom-1.5 right-1.5 flex items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          title={t('presets.editTooltip')}
                          aria-label={t('presets.editTooltip')}
                          onClick={(e) => {
                            e.stopPropagation();
                            openEditPresetModal(preset);
                          }}
                        >
                          <Pencil className="h-3 w-3" />
                        </Button>
                        <Button
                          variant="danger-ghost"
                          size="icon-xs"
                          title={t('presets.deleteTooltip')}
                          aria-label={t('presets.deleteTooltip')}
                          onClick={(e) => {
                            e.stopPropagation();
                            setConfirmDeleteId(preset.id);
                          }}
                        >
                          <Trash2 className="h-3 w-3" />
                        </Button>
                      </div>
                    )}

                    {isConfirmingDelete && (
                      <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px]">
                        <span className="truncate text-[var(--danger)]">
                          {t('presets.deleteConfirmPrompt', { name: preset.name })}
                        </span>
                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            variant="ghost"
                            size="xs"
                            disabled={deletingId === preset.id}
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            {t('common.cancel')}
                          </Button>
                          <Button
                            variant="danger"
                            size="xs"
                            disabled={deletingId === preset.id}
                            onClick={() => void handleDeletePreset(preset.id)}
                          >
                            {deletingId === preset.id && (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            )}
                            {t('common.delete')}
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="rounded-[var(--radius-sm)] border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3.5 text-xs">
              <div className="font-medium text-[var(--text)]">{t('presets.emptyTitle')}</div>
              <p className="mt-1 text-[11px] text-[var(--text-muted)]">
                {locked ? t('login.noPresets') : t('presets.emptyDescription')}
              </p>
              {!locked && (
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  <Button variant="secondary" size="xs" onClick={openAddPresetModal}>
                    <Plus className="h-3 w-3" />
                    {t('presets.addServerButton')}
                  </Button>
                  <Button variant="ghost" size="xs" onClick={() => setImportModalOpen(true)}>
                    <FileJson className="h-3 w-3" />
                    {t('presets.importJsonButton')}
                  </Button>
                </div>
              )}
            </div>
          )}

          <div className="mt-auto space-y-2 pt-3">
            {locked && (
              <div className="flex gap-2 rounded-[var(--radius-sm)] border border-[var(--warning-border)] bg-[var(--warning-subtle)] p-2.5 text-xs text-[var(--warning)]">
                <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{t('login.lockedBanner')}</span>
              </div>
            )}

            {presets.allowlistActive && (
              <div className="flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--run-border)] bg-[var(--run-subtle)] px-2.5 py-2 text-xs text-[var(--run)]">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                <span>{t('login.allowlistActive')}</span>
              </div>
            )}

            {mode === 'web' && !locked && doNotSaveOnThisPc && (
              <div className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-2.5 py-2 text-[11px] leading-relaxed text-[var(--text-muted)]">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                <span>{t('presets.webSessionOnlyHint')}</span>
              </div>
            )}

            {mode === 'desktop' && presets.presetsFilePath && (
              <div
                title={presets.presetsFilePath}
                className="truncate font-mono text-[10px] text-[var(--text-muted)]"
              >
                {t('presets.configFileLabel', {
                  path: shortenPath(presets.presetsFilePath),
                })}
              </div>
            )}
          </div>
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
                    ? 'border border-[var(--border)] bg-[var(--bg-canvas)] text-[var(--text)]'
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
                    ? 'border border-[var(--border)] bg-[var(--bg-canvas)] text-[var(--text)]'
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
                    aria-label={showPassword ? t('password.hidePassword') : t('password.showPassword')}
                    title={showPassword ? t('password.hidePassword') : t('password.showPassword')}
                    aria-pressed={showPassword}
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
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
            <div>
              {!locked && entryMode === 'manual' && (
                <Button
                  variant="secondary"
                  size="md"
                  disabled={testing || connecting}
                  onClick={openSaveFromManualModal}
                >
                  <BookmarkPlus className="h-3.5 w-3.5" />
                  {t('presets.saveToServers')}
                </Button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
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
        </div>
      </form>

      <ServerPresetModal
        open={presetModalOpen}
        mode={mode}
        locale={locale}
        editingId={editingPresetId}
        initialValues={presetModalInitial}
        onClose={() => setPresetModalOpen(false)}
        onSave={handleSavePreset}
      />

      <PresetsExportModal
        open={exportModalOpen}
        locale={locale}
        servers={allServers}
        onClose={() => setExportModalOpen(false)}
      />

      <PresetsImportModal
        open={importModalOpen}
        locale={locale}
        existingServers={allServers}
        onClose={() => setImportModalOpen(false)}
        onImport={handleImportPresets}
      />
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
