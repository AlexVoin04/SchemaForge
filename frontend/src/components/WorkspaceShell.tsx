import React, { useState } from 'react';
import {
  ArrowLeftRight,
  Code2,
  Database,
  Eye,
  FolderTree,
  Globe,
  Layers,
  Loader2,
  LogOut,
  Monitor,
  Moon,
  Network,
  Play,
  Plus,
  Server,
  ShieldCheck,
  Sun,
  Table2,
  Trash2,
  Wrench,
  XCircle,
} from 'lucide-react';
import { apiClient, ApiError } from '../api/client';
import { translate, type TranslationKey } from '../i18n';
import { useAppStore } from '../store/useAppStore';
import type { CellValue, QueryResult, WorkspaceTab } from '../types/api';
import { ConnectionScreen } from './ConnectionScreen';

function renderCellValue(cell: CellValue): React.ReactNode {
  switch (cell.type) {
    case 'null':
      return (
        <span className="rounded bg-slate-200/80 px-1.5 py-0.5 font-mono text-[10px] italic text-slate-500 dark:bg-slate-800 dark:text-slate-400">
          NULL
        </span>
      );
    case 'bool':
      return (
        <span
          className={`font-mono text-xs ${
            cell.value ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
          }`}
        >
          {cell.value ? 'true' : 'false'}
        </span>
      );
    case 'json':
      return <span className="font-mono text-xs">{JSON.stringify(cell.value)}</span>;
    default:
      return <span className="font-mono text-xs">{String(cell.value)}</span>;
  }
}

export const WorkspaceShell: React.FC = () => {
  const {
    mode,
    version,
    theme,
    locale,
    session,
    connections,
    activeConnectionId,
    activeTab,
    showNewConnectionModal,
    loggingOut,
    toggleTheme,
    toggleLocale,
    setActiveConnectionId,
    setActiveTab,
    setShowNewConnectionModal,
    disconnect,
    endSession,
  } = useAppStore();

  const t = (key: TranslationKey, params?: Record<string, string | number>) =>
    translate(locale, key, params);

  const activeConnection =
    connections.find((c) => c.id === activeConnectionId) ?? connections[0] ?? null;

  const [sql, setSql] = useState(
    activeConnection?.engine === 'mssql'
      ? 'SELECT 1 AS status, DB_NAME() AS current_db, SUSER_SNAME() AS current_user;'
      : 'SELECT 1 AS status, current_database() AS current_db, current_user AS current_user;',
  );
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<QueryResult | null>(null);
  const [queryError, setQueryError] = useState<string | null>(null);

  const runQuery = async () => {
    if (!activeConnection || !sql.trim()) return;
    setRunning(true);
    setQueryError(null);
    setResult(null);
    try {
      const res = await apiClient.executeQuery(activeConnection.id, sql, 200);
      setResult(res);
    } catch (err) {
      if (err instanceof ApiError) {
        setQueryError(err.detail ? `${err.message} (${err.detail})` : err.message);
      } else {
        setQueryError(err instanceof Error ? err.message : t('common.error'));
      }
    } finally {
      setRunning(false);
    }
  };

  const tabs: { id: WorkspaceTab; label: string; icon: React.ReactNode; stage?: string }[] = [
    { id: 'sql', label: t('tab.sql'), icon: <Code2 className="h-4 w-4" /> },
    { id: 'data', label: t('tab.data'), icon: <Table2 className="h-4 w-4" />, stage: '2–3' },
    { id: 'designer', label: t('tab.designer'), icon: <Wrench className="h-4 w-4" />, stage: '3' },
    { id: 'erd', label: t('tab.erd'), icon: <Network className="h-4 w-4" />, stage: '3' },
    { id: 'transfer', label: t('tab.transfer'), icon: <ArrowLeftRight className="h-4 w-4" />, stage: '4' },
  ];

  const renderStubCard = (
    icon: React.ReactNode,
    titleKey: TranslationKey,
    stageKey: TranslationKey,
    descKey: TranslationKey,
  ) => (
    <div className="flex h-full items-center justify-center p-8">
      <div className="max-w-lg rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center dark:border-slate-700 dark:bg-slate-900">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-300">
          {icon}
        </div>
        <span className="inline-block rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 dark:bg-amber-950/70 dark:text-amber-300">
          {t(stageKey)}
        </span>
        <h3 className="mt-3 text-base font-semibold">{t(titleKey)}</h3>
        <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">{t(descKey)}</p>
      </div>
    </div>
  );

  return (
    <div className="flex h-full flex-col bg-slate-100 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Top Header */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white">
            <Database className="h-4 w-4" />
          </div>
          <div className="hidden sm:flex items-center gap-2">
            <span className="text-sm font-semibold tracking-tight">{t('app.title')}</span>
            <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              {mode === 'desktop' ? <Monitor className="h-3 w-3" /> : <Globe className="h-3 w-3" />}
              {mode === 'desktop' ? t('mode.desktop') : t('mode.web')}
            </span>
          </div>

          {activeConnection && (
            <div
              title={activeConnection.serverVersion}
              className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/80 px-2.5 py-1 text-xs text-emerald-900 min-w-0 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200"
            >
              <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" />
              <span className="shrink-0 font-semibold uppercase text-[10px]">
                {activeConnection.engine === 'postgres' ? 'PG' : 'MSSQL'}
              </span>
              <span className="truncate font-mono">
                {activeConnection.username}@{activeConnection.host}:{activeConnection.port}/
                {activeConnection.database}
              </span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowNewConnectionModal(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            <Plus className="h-3.5 w-3.5" />
            <span className="hidden md:inline">{t('workspace.newConnection')}</span>
          </button>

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

          <button
            type="button"
            disabled={loggingOut}
            onClick={endSession}
            className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-rose-700 disabled:opacity-50"
          >
            {loggingOut ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <LogOut className="h-3.5 w-3.5" />
            )}
            <span>{loggingOut ? t('workspace.endingSession') : t('workspace.endSession')}</span>
          </button>
        </div>
      </header>

      {/* Main Split */}
      <div className="flex flex-1 min-h-0">
        {/* Left Sidebar */}
        <aside className="flex w-72 shrink-0 flex-col border-r border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          {/* Active Connections */}
          <div className="border-b border-slate-200 p-3 dark:border-slate-800">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                {t('workspace.connections')}
              </span>
              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                {connections.length}
              </span>
            </div>
            <div className="space-y-1.5 max-h-40 overflow-y-auto">
              {connections.map((conn) => {
                const isActive = activeConnection?.id === conn.id;
                return (
                  <div
                    key={conn.id}
                    className={`group flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-xs transition ${
                      isActive
                        ? 'border-indigo-400 bg-indigo-50/70 dark:border-indigo-500/70 dark:bg-indigo-950/40'
                        : 'border-transparent hover:bg-slate-50 dark:hover:bg-slate-800/70'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setActiveConnectionId(conn.id)}
                      className="flex flex-1 items-center gap-2 text-left min-w-0"
                    >
                      <Server className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                      <div className="min-w-0">
                        <div className="truncate font-medium">{conn.name}</div>
                        <div className="truncate font-mono text-[10px] text-slate-500 dark:text-slate-400">
                          {conn.database} ({conn.engine === 'postgres' ? 'PG' : 'MSSQL'})
                        </div>
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => disconnect(conn.id)}
                      title={t('workspace.disconnectTooltip')}
                      className="rounded p-1 text-slate-400 opacity-60 hover:bg-rose-50 hover:text-rose-600 hover:opacity-100 dark:hover:bg-rose-950/60"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Object Explorer Stub (Stage 2) */}
          <div className="flex flex-1 flex-col overflow-y-auto p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                <FolderTree className="h-3.5 w-3.5" />
                {t('workspace.explorerTitle')}
              </span>
              <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-950/70 dark:text-amber-300">
                {t('workspace.explorerStage')}
              </span>
            </div>

            {activeConnection && (
              <div className="space-y-1 text-xs text-slate-600 dark:text-slate-300">
                <div className="flex items-center gap-2 rounded-md bg-slate-100 px-2 py-1.5 font-medium dark:bg-slate-800">
                  <Database className="h-3.5 w-3.5 text-indigo-500" />
                  <span className="truncate">{activeConnection.database}</span>
                </div>
                <div className="ml-4 space-y-1 border-l border-slate-200 pl-3 py-1 text-slate-500 dark:border-slate-700 dark:text-slate-400">
                  <div className="flex items-center gap-2">
                    <Layers className="h-3.5 w-3.5" /> {t('workspace.explorerSchemas')}
                  </div>
                  <div className="flex items-center gap-2">
                    <Table2 className="h-3.5 w-3.5" /> {t('workspace.explorerTables')}
                  </div>
                  <div className="flex items-center gap-2">
                    <Eye className="h-3.5 w-3.5" /> {t('workspace.explorerViews')}
                  </div>
                  <div className="flex items-center gap-2">
                    <Code2 className="h-3.5 w-3.5" /> {t('workspace.explorerRoutines')}
                  </div>
                </div>
              </div>
            )}

            <div className="mt-4 rounded-xl border border-dashed border-slate-300 bg-slate-50 p-3 text-[11px] leading-relaxed text-slate-500 dark:border-slate-700 dark:bg-slate-950/60 dark:text-slate-400">
              {t('workspace.explorerStubDesc')}
            </div>
          </div>
        </aside>

        {/* Center Pane */}
        <main className="flex flex-1 flex-col min-w-0">
          {/* Tabs */}
          <div className="flex shrink-0 items-center gap-1 border-b border-slate-200 bg-white px-3 dark:border-slate-800 dark:bg-slate-900 overflow-x-auto">
            {tabs.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-xs font-medium whitespace-nowrap transition ${
                    active
                      ? 'border-indigo-600 text-indigo-600 dark:border-indigo-400 dark:text-indigo-300'
                      : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                  {tab.stage && (
                    <span className="rounded bg-slate-100 px-1 py-0.5 text-[9px] font-semibold text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                      {tab.stage}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Tab content */}
          <div className="flex-1 min-h-0 overflow-hidden">
            {activeTab === 'sql' && (
              <div className="flex h-full flex-col">
                <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-2 dark:border-slate-800 dark:bg-slate-900/60">
                  <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span className="rounded bg-indigo-100 px-2 py-0.5 text-[10px] font-semibold text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300">
                      {t('sql.stubBadge')}
                    </span>
                    <span className="hidden md:inline text-[11px]">{t('sql.hint')}</span>
                  </div>
                  <button
                    type="button"
                    disabled={running || !sql.trim()}
                    onClick={runQuery}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    {running ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Play className="h-3.5 w-3.5" />
                    )}
                    {running ? t('sql.running') : t('sql.run')}
                  </button>
                </div>

                <textarea
                  value={sql}
                  onChange={(e) => setSql(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                      e.preventDefault();
                      void runQuery();
                    }
                  }}
                  placeholder={t('sql.placeholder')}
                  spellCheck={false}
                  className="h-44 w-full shrink-0 resize-none border-b border-slate-200 bg-white p-4 font-mono text-sm leading-relaxed outline-none dark:border-slate-800 dark:bg-slate-950"
                />

                <div className="flex-1 overflow-auto bg-white p-4 dark:bg-slate-900">
                  {queryError && (
                    <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
                      <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      <span className="font-mono break-words">{queryError}</span>
                    </div>
                  )}

                  {result && (
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                        <span className="font-mono">
                          {t('sql.meta', {
                            rows: result.rowCount,
                            ms: result.executionTimeMs,
                          })}
                        </span>
                        {result.truncated && (
                          <span className="rounded bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                            {t('sql.truncated', { rows: result.rowCount })}
                          </span>
                        )}
                      </div>

                      {result.columns.length === 0 ? (
                        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
                          {t('sql.emptyResult')}
                        </div>
                      ) : (
                        <div className="overflow-auto rounded-lg border border-slate-200 dark:border-slate-800">
                          <table className="min-w-full divide-y divide-slate-200 text-left dark:divide-slate-800">
                            <thead className="bg-slate-50 dark:bg-slate-950">
                              <tr>
                                {result.columns.map((col, idx) => (
                                  <th
                                    key={`${col.name}-${idx}`}
                                    className="whitespace-nowrap px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200"
                                  >
                                    <div>{col.name}</div>
                                    <div className="font-mono text-[10px] font-normal text-slate-400">
                                      {col.dataType}
                                    </div>
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                              {result.rows.map((row, rIdx) => (
                                <tr
                                  key={rIdx}
                                  className="hover:bg-slate-50 dark:hover:bg-slate-800/40"
                                >
                                  {row.map((cell, cIdx) => (
                                    <td
                                      key={cIdx}
                                      className="whitespace-nowrap px-3 py-1.5 align-top"
                                    >
                                      {renderCellValue(cell)}
                                    </td>
                                  ))}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}

            {activeTab === 'data' &&
              renderStubCard(
                <Table2 className="h-6 w-6" />,
                'stub.data.title',
                'stub.data.stage',
                'stub.data.desc',
              )}
            {activeTab === 'designer' &&
              renderStubCard(
                <Wrench className="h-6 w-6" />,
                'stub.designer.title',
                'stub.designer.stage',
                'stub.designer.desc',
              )}
            {activeTab === 'erd' &&
              renderStubCard(
                <Network className="h-6 w-6" />,
                'stub.erd.title',
                'stub.erd.stage',
                'stub.erd.desc',
              )}
            {activeTab === 'transfer' &&
              renderStubCard(
                <ArrowLeftRight className="h-6 w-6" />,
                'stub.transfer.title',
                'stub.transfer.stage',
                'stub.transfer.desc',
              )}
          </div>
        </main>
      </div>

      {/* Status Bar */}
      <footer className="flex h-7 shrink-0 items-center justify-between border-t border-slate-200 bg-white px-4 text-[11px] text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
            <ShieldCheck className="h-3.5 w-3.5" />
            {t('status.isolatedSession')}
          </span>
          {session && (
            <span className="font-mono">
              {t('status.ttl', { min: Math.round(session.ttlSeconds / 60) })}
            </span>
          )}
        </div>
        <div className="flex items-center gap-3">
          <span className="hidden sm:inline">{t('status.noPrivacyRisk')}</span>
          <span className="font-mono">v{version}</span>
        </div>
      </footer>

      {showNewConnectionModal && (
        <ConnectionScreen modalMode onClose={() => setShowNewConnectionModal(false)} />
      )}
    </div>
  );
};
