import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Code2,
  Columns3,
  Database,
  Download,
  Eye,
  FileCode2,
  FolderTree,
  KeyRound,
  Layers,
  ListTree,
  Loader2,
  Lock,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Plus,
  Power,
  RefreshCw,
  Search,
  Server,
  Shield,
  Table2,
  Trash2,
  Upload,
  Wrench,
  Zap,
} from 'lucide-react';
import { apiClient, ApiError } from '../api/client';
import { translate, type TranslationKey } from '../i18n';
import {
  canAccessAdminPanel,
  dbSchemaKey,
  tableDetailKey,
  useAppStore,
} from '../store/useAppStore';
import type { ConnectionSummary, DatabaseInfo, ObjectKind, ScriptKind } from '../types/api';
import { CreateDatabaseModal, DropDatabaseModal } from './DatabaseModals';

interface ContextMenuState {
  x: number;
  y: number;
  conn: ConnectionSummary;
  database: string;
  dbInfo?: DatabaseInfo;
  schema?: string;
  name?: string;
  objectKind?: ObjectKind | 'server' | 'database' | 'schema' | 'tablesFolder';
}

interface DangerConfirmState {
  conn: ConnectionSummary;
  database: string;
  schema: string;
  name: string;
  objectKind: ObjectKind;
  scriptKind: 'truncate' | 'drop';
  sql: string;
  running: boolean;
  error: string | null;
}

export const ObjectExplorer: React.FC = () => {
  const {
    locale,
    connections,
    activeConnectionId,
    sidebarCollapsed,
    metadata,
    capabilitiesByConn,
    setSidebarCollapsed,
    setActiveConnectionId,
    disconnect,
    openSqlTab,
    openTableInDataGrid,
    openTableDesigner,
    openErdDiagram,
    openTransfer,
    openAdmin,
    notifyDatabasesChanged,
    loadCapabilities,
    metadataRefreshToken,
    lastSchemaChange,
    databasesRefreshToken,
    databasesRefreshConnId,
    setDatabasesCache,
    setSchemasCache,
    setTablesCache,
    setViewsCache,
    setRoutinesCache,
    setTableDetailCache,
    clearConnectionMetadata,
  } = useAppStore();

  const t = (key: TranslationKey, params?: Record<string, string | number>) =>
    translate(locale, key, params);

  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [loadingKeys, setLoadingKeys] = useState<Record<string, boolean>>({});
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [showSystem, setShowSystem] = useState(false);
  const [accessibleOnly, setAccessibleOnly] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [dangerModal, setDangerModal] = useState<DangerConfirmState | null>(null);
  const [createDbConn, setCreateDbConn] = useState<ConnectionSummary | null>(null);
  const [dropDbState, setDropDbState] = useState<{
    conn: ConnectionSummary;
    database: string;
  } | null>(null);

  // Auto-expand active connection and load its databases
  useEffect(() => {
    if (!activeConnectionId) return;
    const connKey = `conn:${activeConnectionId}`;
    setExpanded((prev) => (prev[connKey] ? prev : { ...prev, [connKey]: true }));
    if (!metadata[activeConnectionId]?.databases) {
      void loadDatabases(activeConnectionId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeConnectionId]);

  // Auto-refresh expanded schema table lists after DDL changes from Table Designer / ERD
  useEffect(() => {
    if (!metadataRefreshToken || !lastSchemaChange) return;
    for (const sc of lastSchemaChange.schemas) {
      if (!sc) continue;
      void loadTables(lastSchemaChange.connectionId, lastSchemaChange.database, sc);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [metadataRefreshToken]);

  // Auto-refresh databases list after Create / Drop Database in Admin Panel
  useEffect(() => {
    if (!databasesRefreshToken || !databasesRefreshConnId) return;
    void loadDatabases(databasesRefreshConnId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [databasesRefreshToken]);

  // Close context menu on outside click / escape
  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [ctxMenu]);

  const setKeyLoading = (key: string, val: boolean) =>
    setLoadingKeys((prev) => ({ ...prev, [key]: val }));

  const loadDatabases = async (connId: string) => {
    const key = `conn:${connId}`;
    setKeyLoading(key, true);
    setErrorBanner(null);
    try {
      const res = await apiClient.listDatabases(connId);
      setDatabasesCache(connId, res.databases);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setKeyLoading(key, false);
    }
  };

  const loadSchemas = async (connId: string, database: string) => {
    const key = `db:${connId}:${database}`;
    setKeyLoading(key, true);
    setErrorBanner(null);
    try {
      const res = await apiClient.listSchemas(connId, database);
      setSchemasCache(connId, database, res.schemas);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setKeyLoading(key, false);
    }
  };

  const loadTables = async (connId: string, database: string, schema: string) => {
    const key = `folder:tables:${connId}:${database}:${schema}`;
    setKeyLoading(key, true);
    setErrorBanner(null);
    try {
      const res = await apiClient.listTables(connId, schema, database);
      setTablesCache(connId, database, schema, res.tables);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setKeyLoading(key, false);
    }
  };

  const loadViews = async (connId: string, database: string, schema: string) => {
    const key = `folder:views:${connId}:${database}:${schema}`;
    setKeyLoading(key, true);
    setErrorBanner(null);
    try {
      const res = await apiClient.listViews(connId, schema, database);
      setViewsCache(connId, database, schema, res.views);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setKeyLoading(key, false);
    }
  };

  const loadRoutines = async (connId: string, database: string, schema: string) => {
    const key = `folder:routines:${connId}:${database}:${schema}`;
    setKeyLoading(key, true);
    setErrorBanner(null);
    try {
      const res = await apiClient.listRoutines(connId, schema, database);
      setRoutinesCache(connId, database, schema, res.routines);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setKeyLoading(key, false);
    }
  };

  const loadTableDetail = async (
    connId: string,
    database: string,
    schema: string,
    table: string,
  ) => {
    const key = `table:${connId}:${database}:${schema}:${table}`;
    setKeyLoading(key, true);
    setErrorBanner(null);
    try {
      const def = await apiClient.getTableDetails(connId, schema, table, database);
      setTableDetailCache(connId, database, schema, table, def);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setKeyLoading(key, false);
    }
  };

  const toggleNode = async (key: string, loader?: () => Promise<void>) => {
    const nextOpen = !expanded[key];
    setExpanded((prev) => ({ ...prev, [key]: nextOpen }));
    if (nextOpen && loader) {
      await loader();
    }
  };

  const handleRefreshAll = async () => {
    if (!activeConnectionId) return;
    clearConnectionMetadata(activeConnectionId);
    await Promise.all([
      loadDatabases(activeConnectionId),
      loadCapabilities(activeConnectionId),
    ]);
  };

  const handleRefreshConnection = async (connId: string) => {
    clearConnectionMetadata(connId);
    await Promise.all([loadDatabases(connId), loadCapabilities(connId)]);
  };

  const handleScriptAction = async (
    conn: ConnectionSummary,
    database: string,
    schema: string,
    name: string,
    objectKind: ObjectKind,
    scriptKind: ScriptKind,
    autoRun = false,
  ) => {
    setCtxMenu(null);
    setErrorBanner(null);
    try {
      const res = await apiClient.generateScript(conn.id, {
        database,
        objectKind,
        schema,
        name,
        scriptKind,
      });

      if (scriptKind === 'truncate' || scriptKind === 'drop') {
        setDangerModal({
          conn,
          database,
          schema,
          name,
          objectKind,
          scriptKind,
          sql: res.sql,
          running: false,
          error: null,
        });
        return;
      }

      openSqlTab({
        connectionId: conn.id,
        database,
        title: `${scriptKind.toUpperCase()} ${name}`,
        sql: res.sql,
        autoRun,
      });
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : t('common.error'));
    }
  };

  const executeDangerAction = async () => {
    if (!dangerModal) return;
    setDangerModal({ ...dangerModal, running: true, error: null });
    try {
      await apiClient.executeQuery(dangerModal.conn.id, {
        sql: dangerModal.sql,
        database: dangerModal.database,
        maxRows: 100,
      });
      const { conn, database, schema, objectKind } = dangerModal;
      setDangerModal(null);
      if (objectKind === 'table') {
        await loadTables(conn.id, database, schema);
      } else if (objectKind === 'view') {
        await loadViews(conn.id, database, schema);
      } else {
        await loadRoutines(conn.id, database, schema);
      }
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? err.detail
            ? `${err.message} (${err.detail})`
            : err.message
          : err instanceof Error
            ? err.message
            : t('common.error');
      setDangerModal((prev) => (prev ? { ...prev, running: false, error: msg } : null));
    }
  };

  const filterNeedle = search.trim().toLowerCase();
  const matchesFilter = (name: string) =>
    !filterNeedle || name.toLowerCase().includes(filterNeedle);

  if (sidebarCollapsed) {
    return (
      <aside className="flex w-10 shrink-0 flex-col items-center border-r border-slate-200 bg-white py-2 dark:border-slate-800 dark:bg-slate-900">
        <button
          type="button"
          onClick={() => setSidebarCollapsed(false)}
          title={t('workspace.explorerExpand')}
          className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
        >
          <PanelLeftOpen className="h-4 w-4" />
        </button>
      </aside>
    );
  }

  return (
    <aside className="flex w-80 shrink-0 flex-col border-r border-slate-200 bg-white select-none dark:border-slate-800 dark:bg-slate-900">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2 dark:border-slate-800">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
          <FolderTree className="h-3.5 w-3.5 text-indigo-500" />
          {t('workspace.explorerTitle')}
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => void handleRefreshAll()}
            title={t('common.refresh')}
            className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setSidebarCollapsed(true)}
            title={t('workspace.explorerCollapse')}
            className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <PanelLeftClose className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Filter & toggles */}
      <div className="space-y-1.5 border-b border-slate-200 px-2.5 py-2 dark:border-slate-800">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('workspace.explorerSearchPlaceholder')}
            className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1 pl-7 pr-2 text-xs outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-950"
          />
        </div>
        <div className="flex items-center justify-between gap-2 px-0.5">
          <label className="inline-flex cursor-pointer items-center gap-1 text-[10px] text-slate-500 dark:text-slate-400">
            <input
              type="checkbox"
              checked={showSystem}
              onChange={(e) => setShowSystem(e.target.checked)}
              className="rounded border-slate-300 text-indigo-600 focus:ring-0"
            />
            {t('workspace.explorerShowSystem')}
          </label>
          <label className="inline-flex cursor-pointer items-center gap-1 text-[10px] text-slate-500 dark:text-slate-400">
            <input
              type="checkbox"
              checked={accessibleOnly}
              onChange={(e) => setAccessibleOnly(e.target.checked)}
              className="rounded border-slate-300 text-indigo-600 focus:ring-0"
            />
            {t('workspace.explorerAccessibleOnly')}
          </label>
        </div>
      </div>

      {errorBanner && (
        <div className="mx-2 mt-2 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
          {errorBanner}
        </div>
      )}

      {/* Tree */}
      <div className="flex-1 overflow-y-auto p-2 text-xs">
        {connections.map((conn) => {
          const connKey = `conn:${conn.id}`;
          const connOpen = !!expanded[connKey];
          const connMeta = metadata[conn.id];
          const isActive = activeConnectionId === conn.id;
          const databases = (connMeta?.databases ?? []).filter(
            (db) =>
              (showSystem || !db.isSystem || db.name === conn.database) &&
              (!accessibleOnly || db.hasAccess !== false),
          );

          return (
            <div key={conn.id} className="mb-1.5">
              {/* Connection Row */}
              <div
                onContextMenu={(e) => {
                  e.preventDefault();
                  setCtxMenu({
                    x: e.clientX,
                    y: e.clientY,
                    conn,
                    database: conn.database,
                    objectKind: 'server',
                  });
                }}
                className={`group flex items-center gap-1 rounded-lg px-1.5 py-1.5 transition ${
                  isActive
                    ? 'bg-indigo-50/90 text-indigo-900 dark:bg-indigo-950/50 dark:text-indigo-100'
                    : 'hover:bg-slate-100 dark:hover:bg-slate-800/70'
                }`}
              >
                <button
                  type="button"
                  onClick={() =>
                    void toggleNode(connKey, async () => {
                      if (!connMeta?.databases) await loadDatabases(conn.id);
                    })
                  }
                  className="rounded p-0.5 hover:bg-slate-200/70 dark:hover:bg-slate-700"
                >
                  {loadingKeys[connKey] ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-500" />
                  ) : connOpen ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setActiveConnectionId(conn.id)}
                  className="flex flex-1 items-center gap-1.5 min-w-0 text-left"
                >
                  <Server className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                  <span className="truncate font-semibold">{conn.name}</span>
                  <span className="shrink-0 rounded bg-slate-200/80 px-1 py-0.2 font-mono text-[9px] uppercase text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    {conn.engine === 'postgres' ? 'PG' : 'MSSQL'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => void disconnect(conn.id)}
                  title={t('workspace.disconnectTooltip')}
                  className="rounded p-1 text-slate-400 opacity-0 hover:bg-rose-50 hover:text-rose-600 group-hover:opacity-100 dark:hover:bg-rose-950/60"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>

              {/* Databases */}
              {connOpen && (
                <div className="ml-3 border-l border-slate-200 pl-1.5 mt-0.5 dark:border-slate-800">
                  {databases.length === 0 && !loadingKeys[connKey] && (
                    <div className="px-2 py-1 text-[11px] italic text-slate-400">
                      {t('workspace.explorerNoItems')}
                    </div>
                  )}
                  {databases.map((db) => {
                    const dbKey = `db:${conn.id}:${db.name}`;
                    const hasAccess = db.hasAccess !== false;
                    const dbOpen = hasAccess && !!expanded[dbKey];
                    const schemas = (connMeta?.schemasByDb[db.name] ?? []).filter(
                      (s) => showSystem || !s.isSystem,
                    );

                    const handleToggleDb = () => {
                      if (!hasAccess) return;
                      void toggleNode(dbKey, async () => {
                        if (!connMeta?.schemasByDb[db.name]) {
                          await loadSchemas(conn.id, db.name);
                        }
                      });
                    };

                    return (
                      <div key={db.name}>
                        <div
                          title={!hasAccess ? t('workspace.explorerNoAccessTooltip') : undefined}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            setCtxMenu({
                              x: e.clientX,
                              y: e.clientY,
                              conn,
                              database: db.name,
                              dbInfo: db,
                              objectKind: 'database',
                            });
                          }}
                          className={`flex items-center gap-1 rounded-md px-1 py-1 ${
                            hasAccess
                              ? 'hover:bg-slate-100 dark:hover:bg-slate-800/70'
                              : 'opacity-55 text-slate-400 dark:text-slate-500 cursor-not-allowed'
                          }`}
                        >
                          <button
                            type="button"
                            disabled={!hasAccess}
                            onClick={handleToggleDb}
                            className="rounded p-0.5 disabled:cursor-not-allowed"
                          >
                            {!hasAccess ? (
                              <Lock className="h-3 w-3 text-slate-400" />
                            ) : loadingKeys[dbKey] ? (
                              <Loader2 className="h-3 w-3 animate-spin text-indigo-500" />
                            ) : dbOpen ? (
                              <ChevronDown className="h-3 w-3" />
                            ) : (
                              <ChevronRight className="h-3 w-3" />
                            )}
                          </button>
                          <Database
                            className={`h-3.5 w-3.5 shrink-0 ${
                              !hasAccess
                                ? 'text-slate-400 dark:text-slate-600'
                                : db.name === conn.database
                                  ? 'text-indigo-500'
                                  : 'text-slate-400 dark:text-slate-500'
                            }`}
                          />
                          <span
                            onClick={handleToggleDb}
                            className={`flex-1 truncate ${
                              hasAccess ? 'cursor-pointer' : 'cursor-not-allowed'
                            } ${db.name === conn.database && hasAccess ? 'font-medium' : ''}`}
                          >
                            {db.name}
                          </span>
                        </div>

                        {/* Schemas */}
                        {dbOpen && (
                          <div className="ml-3 border-l border-slate-200 pl-1.5 dark:border-slate-800">
                            {schemas.map((sc) => {
                              const scKey = `schema:${conn.id}:${db.name}:${sc.name}`;
                              const scOpen = !!expanded[scKey];
                              const dsKey = dbSchemaKey(db.name, sc.name);

                              const tblFolderKey = `folder:tables:${conn.id}:${db.name}:${sc.name}`;
                              const viewFolderKey = `folder:views:${conn.id}:${db.name}:${sc.name}`;
                              const rtFolderKey = `folder:routines:${conn.id}:${db.name}:${sc.name}`;

                              const tables = (connMeta?.tablesByDbSchema[dsKey] ?? []).filter(
                                (tbl) => matchesFilter(tbl.name),
                              );
                              const views = (connMeta?.viewsByDbSchema[dsKey] ?? []).filter((v) =>
                                matchesFilter(v.name),
                              );
                              const routines = (connMeta?.routinesByDbSchema[dsKey] ?? []).filter(
                                (r) => matchesFilter(r.name),
                              );

                              return (
                                <div key={sc.name}>
                                  <button
                                    type="button"
                                    onClick={() => void toggleNode(scKey)}
                                    onContextMenu={(e) => {
                                      e.preventDefault();
                                      setCtxMenu({
                                        x: e.clientX,
                                        y: e.clientY,
                                        conn,
                                        database: db.name,
                                        schema: sc.name,
                                        objectKind: 'schema',
                                      });
                                    }}
                                    className="flex w-full items-center gap-1 rounded-md px-1 py-1 text-left hover:bg-slate-100 dark:hover:bg-slate-800/70"
                                  >
                                    {scOpen ? (
                                      <ChevronDown className="h-3 w-3 shrink-0" />
                                    ) : (
                                      <ChevronRight className="h-3 w-3 shrink-0" />
                                    )}
                                    <Layers className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                                    <span className="truncate font-medium">{sc.name}</span>
                                  </button>

                                  {scOpen && (
                                    <div className="ml-3 border-l border-slate-200 pl-1.5 dark:border-slate-800">
                                      {/* Tables Folder */}
                                      <div>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            void toggleNode(tblFolderKey, async () => {
                                              if (!connMeta?.tablesByDbSchema[dsKey]) {
                                                await loadTables(conn.id, db.name, sc.name);
                                              }
                                            })
                                          }
                                          onContextMenu={(e) => {
                                            e.preventDefault();
                                            setCtxMenu({
                                              x: e.clientX,
                                              y: e.clientY,
                                              conn,
                                              database: db.name,
                                              schema: sc.name,
                                              objectKind: 'tablesFolder',
                                            });
                                          }}
                                          className="flex w-full items-center gap-1 rounded-md px-1 py-1 text-left text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800/70"
                                        >
                                          {loadingKeys[tblFolderKey] ? (
                                            <Loader2 className="h-3 w-3 animate-spin text-indigo-500" />
                                          ) : expanded[tblFolderKey] ? (
                                            <ChevronDown className="h-3 w-3" />
                                          ) : (
                                            <ChevronRight className="h-3 w-3" />
                                          )}
                                          <Table2 className="h-3.5 w-3.5 text-sky-500" />
                                          <span>{t('workspace.explorerTables')}</span>
                                          {connMeta?.tablesByDbSchema[dsKey] && (
                                            <span className="ml-auto font-mono text-[10px] text-slate-400">
                                              {tables.length}
                                            </span>
                                          )}
                                        </button>

                                        {expanded[tblFolderKey] && (
                                          <div className="ml-3 border-l border-slate-200 pl-1.5 dark:border-slate-800">
                                            {tables.length === 0 && !loadingKeys[tblFolderKey] && (
                                              <div className="px-2 py-0.5 text-[11px] italic text-slate-400">
                                                {t('workspace.explorerNoItems')}
                                              </div>
                                            )}
                                            {tables.map((tbl) => {
                                              const tKey = `table:${conn.id}:${db.name}:${sc.name}:${tbl.name}`;
                                              const tOpen = !!expanded[tKey];
                                              const detailKey = tableDetailKey(
                                                db.name,
                                                sc.name,
                                                tbl.name,
                                              );
                                              const def = connMeta?.tableDetailsByKey[detailKey];

                                              const colsKey = `${tKey}:cols`;
                                              const keysKey = `${tKey}:keys`;
                                              const idxKey = `${tKey}:idx`;
                                              const trigKey = `${tKey}:trig`;

                                              return (
                                                <div key={tbl.name}>
                                                  <div
                                                    onContextMenu={(e) => {
                                                      e.preventDefault();
                                                      setCtxMenu({
                                                        x: e.clientX,
                                                        y: e.clientY,
                                                        conn,
                                                        database: db.name,
                                                        schema: sc.name,
                                                        name: tbl.name,
                                                        objectKind: 'table',
                                                      });
                                                    }}
                                                    onDoubleClick={() =>
                                                      openTableInDataGrid({
                                                        connectionId: conn.id,
                                                        database: db.name,
                                                        schema: sc.name,
                                                        table: tbl.name,
                                                      })
                                                    }
                                                    className="flex cursor-pointer items-center gap-1 rounded-md px-1 py-0.5 hover:bg-slate-100 dark:hover:bg-slate-800/70"
                                                  >
                                                    <button
                                                      type="button"
                                                      onClick={() =>
                                                        void toggleNode(tKey, async () => {
                                                          if (!def) {
                                                            await loadTableDetail(
                                                              conn.id,
                                                              db.name,
                                                              sc.name,
                                                              tbl.name,
                                                            );
                                                          }
                                                        })
                                                      }
                                                      className="rounded p-0.5"
                                                    >
                                                      {loadingKeys[tKey] ? (
                                                        <Loader2 className="h-3 w-3 animate-spin text-indigo-500" />
                                                      ) : tOpen ? (
                                                        <ChevronDown className="h-3 w-3" />
                                                      ) : (
                                                        <ChevronRight className="h-3 w-3" />
                                                      )}
                                                    </button>
                                                    <Table2 className="h-3 w-3 shrink-0 text-sky-600 dark:text-sky-400" />
                                                    <span className="truncate">{tbl.name}</span>
                                                  </div>

                                                  {tOpen && def && (
                                                    <div className="ml-3 border-l border-slate-200 pl-1.5 text-[11px] dark:border-slate-800">
                                                      {/* Columns */}
                                                      <button
                                                        type="button"
                                                        onClick={() => void toggleNode(colsKey)}
                                                        className="flex w-full items-center gap-1 rounded px-1 py-0.5 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
                                                      >
                                                        {expanded[colsKey] ? (
                                                          <ChevronDown className="h-3 w-3" />
                                                        ) : (
                                                          <ChevronRight className="h-3 w-3" />
                                                        )}
                                                        <Columns3 className="h-3 w-3" />
                                                        <span>
                                                          {t('workspace.explorerColumns')} (
                                                          {def.columns.length})
                                                        </span>
                                                      </button>
                                                      {expanded[colsKey] && (
                                                        <div className="ml-4 space-y-0.5 py-0.5">
                                                          {def.columns.map((col) => (
                                                            <div
                                                              key={col.name}
                                                              className="flex items-center justify-between gap-1 rounded px-1 py-0.5 hover:bg-slate-50 dark:hover:bg-slate-800/50"
                                                            >
                                                              <span className="flex items-center gap-1 truncate">
                                                                {col.isPrimaryKey && (
                                                                  <KeyRound className="h-2.5 w-2.5 shrink-0 text-amber-500" />
                                                                )}
                                                                <span className="truncate font-mono">
                                                                  {col.name}
                                                                </span>
                                                              </span>
                                                              <span className="shrink-0 font-mono text-[10px] text-slate-400">
                                                                {col.dataType}
                                                                {col.isNullable ? '?' : ''}
                                                              </span>
                                                            </div>
                                                          ))}
                                                        </div>
                                                      )}

                                                      {/* Keys & Constraints */}
                                                      <button
                                                        type="button"
                                                        onClick={() => void toggleNode(keysKey)}
                                                        className="flex w-full items-center gap-1 rounded px-1 py-0.5 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
                                                      >
                                                        {expanded[keysKey] ? (
                                                          <ChevronDown className="h-3 w-3" />
                                                        ) : (
                                                          <ChevronRight className="h-3 w-3" />
                                                        )}
                                                        <KeyRound className="h-3 w-3 text-amber-500" />
                                                        <span>
                                                          {t('workspace.explorerKeys')} (
                                                          {def.foreignKeys.length +
                                                            def.constraints.length}
                                                          )
                                                        </span>
                                                      </button>
                                                      {expanded[keysKey] && (
                                                        <div className="ml-4 space-y-0.5 py-0.5">
                                                          {def.constraints.map((c) => (
                                                            <div
                                                              key={c.name}
                                                              title={c.definition ?? undefined}
                                                              className="flex items-center justify-between gap-1 truncate px-1 py-0.5 font-mono text-[10px]"
                                                            >
                                                              <span className="truncate">{c.name}</span>
                                                              <span className="shrink-0 rounded bg-slate-100 px-1 text-[9px] text-slate-500 dark:bg-slate-800">
                                                                {c.constraintType}
                                                              </span>
                                                            </div>
                                                          ))}
                                                          {def.foreignKeys.map((fk, idx) => (
                                                            <div
                                                              key={`${fk.name}-${idx}`}
                                                              className="truncate px-1 py-0.5 font-mono text-[10px] text-indigo-600 dark:text-indigo-400"
                                                              title={`${fk.sourceColumn} -> ${fk.targetSchema}.${fk.targetTable}.${fk.targetColumn}`}
                                                            >
                                                              FK {fk.sourceColumn} →{' '}
                                                              {fk.targetTable}.{fk.targetColumn}
                                                            </div>
                                                          ))}
                                                        </div>
                                                      )}

                                                      {/* Indexes */}
                                                      <button
                                                        type="button"
                                                        onClick={() => void toggleNode(idxKey)}
                                                        className="flex w-full items-center gap-1 rounded px-1 py-0.5 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
                                                      >
                                                        {expanded[idxKey] ? (
                                                          <ChevronDown className="h-3 w-3" />
                                                        ) : (
                                                          <ChevronRight className="h-3 w-3" />
                                                        )}
                                                        <ListTree className="h-3 w-3 text-emerald-500" />
                                                        <span>
                                                          {t('workspace.explorerIndexes')} (
                                                          {def.indexes.length})
                                                        </span>
                                                      </button>
                                                      {expanded[idxKey] && (
                                                        <div className="ml-4 space-y-0.5 py-0.5">
                                                          {def.indexes.map((ix) => (
                                                            <div
                                                              key={ix.name}
                                                              title={ix.columns.join(', ')}
                                                              className="flex items-center justify-between gap-1 px-1 py-0.5 font-mono text-[10px]"
                                                            >
                                                              <span className="truncate">{ix.name}</span>
                                                              <span className="shrink-0 text-[9px] text-slate-400">
                                                                {ix.isPrimary
                                                                  ? 'PK'
                                                                  : ix.isUnique
                                                                    ? 'UQ'
                                                                    : 'IX'}
                                                              </span>
                                                            </div>
                                                          ))}
                                                        </div>
                                                      )}

                                                      {/* Triggers */}
                                                      <button
                                                        type="button"
                                                        onClick={() => void toggleNode(trigKey)}
                                                        className="flex w-full items-center gap-1 rounded px-1 py-0.5 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
                                                      >
                                                        {expanded[trigKey] ? (
                                                          <ChevronDown className="h-3 w-3" />
                                                        ) : (
                                                          <ChevronRight className="h-3 w-3" />
                                                        )}
                                                        <Zap className="h-3 w-3 text-purple-500" />
                                                        <span>
                                                          {t('workspace.explorerTriggers')} (
                                                          {def.triggers.length})
                                                        </span>
                                                      </button>
                                                      {expanded[trigKey] && (
                                                        <div className="ml-4 space-y-0.5 py-0.5">
                                                          {def.triggers.map((tr) => (
                                                            <div
                                                              key={tr.name}
                                                              className="truncate px-1 py-0.5 font-mono text-[10px]"
                                                              title={tr.definition ?? undefined}
                                                            >
                                                              {tr.name} ({tr.timing}{' '}
                                                              {tr.events.join('/')})
                                                            </div>
                                                          ))}
                                                        </div>
                                                      )}
                                                    </div>
                                                  )}
                                                </div>
                                              );
                                            })}
                                          </div>
                                        )}
                                      </div>

                                      {/* Views Folder */}
                                      <div>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            void toggleNode(viewFolderKey, async () => {
                                              if (!connMeta?.viewsByDbSchema[dsKey]) {
                                                await loadViews(conn.id, db.name, sc.name);
                                              }
                                            })
                                          }
                                          className="flex w-full items-center gap-1 rounded-md px-1 py-1 text-left text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800/70"
                                        >
                                          {loadingKeys[viewFolderKey] ? (
                                            <Loader2 className="h-3 w-3 animate-spin text-indigo-500" />
                                          ) : expanded[viewFolderKey] ? (
                                            <ChevronDown className="h-3 w-3" />
                                          ) : (
                                            <ChevronRight className="h-3 w-3" />
                                          )}
                                          <Eye className="h-3.5 w-3.5 text-teal-500" />
                                          <span>{t('workspace.explorerViews')}</span>
                                          {connMeta?.viewsByDbSchema[dsKey] && (
                                            <span className="ml-auto font-mono text-[10px] text-slate-400">
                                              {views.length}
                                            </span>
                                          )}
                                        </button>

                                        {expanded[viewFolderKey] && (
                                          <div className="ml-3 border-l border-slate-200 pl-1.5 dark:border-slate-800">
                                            {views.length === 0 && !loadingKeys[viewFolderKey] && (
                                              <div className="px-2 py-0.5 text-[11px] italic text-slate-400">
                                                {t('workspace.explorerNoItems')}
                                              </div>
                                            )}
                                            {views.map((vw) => (
                                              <div
                                                key={vw.name}
                                                onContextMenu={(e) => {
                                                  e.preventDefault();
                                                  setCtxMenu({
                                                    x: e.clientX,
                                                    y: e.clientY,
                                                    conn,
                                                    database: db.name,
                                                    schema: sc.name,
                                                    name: vw.name,
                                                    objectKind: 'view',
                                                  });
                                                }}
                                                onDoubleClick={() =>
                                                  void handleScriptAction(
                                                    conn,
                                                    db.name,
                                                    sc.name,
                                                    vw.name,
                                                    'view',
                                                    'create',
                                                  )
                                                }
                                                className="flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-0.5 hover:bg-slate-100 dark:hover:bg-slate-800/70"
                                              >
                                                <Eye className="h-3 w-3 shrink-0 text-teal-500" />
                                                <span className="truncate">{vw.name}</span>
                                              </div>
                                            ))}
                                          </div>
                                        )}
                                      </div>

                                      {/* Routines Folder */}
                                      <div>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            void toggleNode(rtFolderKey, async () => {
                                              if (!connMeta?.routinesByDbSchema[dsKey]) {
                                                await loadRoutines(conn.id, db.name, sc.name);
                                              }
                                            })
                                          }
                                          className="flex w-full items-center gap-1 rounded-md px-1 py-1 text-left text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800/70"
                                        >
                                          {loadingKeys[rtFolderKey] ? (
                                            <Loader2 className="h-3 w-3 animate-spin text-indigo-500" />
                                          ) : expanded[rtFolderKey] ? (
                                            <ChevronDown className="h-3 w-3" />
                                          ) : (
                                            <ChevronRight className="h-3 w-3" />
                                          )}
                                          <Code2 className="h-3.5 w-3.5 text-violet-500" />
                                          <span>{t('workspace.explorerRoutines')}</span>
                                          {connMeta?.routinesByDbSchema[dsKey] && (
                                            <span className="ml-auto font-mono text-[10px] text-slate-400">
                                              {routines.length}
                                            </span>
                                          )}
                                        </button>

                                        {expanded[rtFolderKey] && (
                                          <div className="ml-3 border-l border-slate-200 pl-1.5 dark:border-slate-800">
                                            {routines.length === 0 && !loadingKeys[rtFolderKey] && (
                                              <div className="px-2 py-0.5 text-[11px] italic text-slate-400">
                                                {t('workspace.explorerNoItems')}
                                              </div>
                                            )}
                                            {routines.map((rt, idx) => {
                                              const kind: ObjectKind =
                                                rt.routineType.toUpperCase() === 'PROCEDURE'
                                                  ? 'procedure'
                                                  : 'function';
                                              return (
                                                <div
                                                  key={`${rt.name}-${idx}`}
                                                  onContextMenu={(e) => {
                                                    e.preventDefault();
                                                    setCtxMenu({
                                                      x: e.clientX,
                                                      y: e.clientY,
                                                      conn,
                                                      database: db.name,
                                                      schema: sc.name,
                                                      name: rt.name,
                                                      objectKind: kind,
                                                    });
                                                  }}
                                                  onDoubleClick={() =>
                                                    void handleScriptAction(
                                                      conn,
                                                      db.name,
                                                      sc.name,
                                                      rt.name,
                                                      kind,
                                                      'create',
                                                    )
                                                  }
                                                  className="flex cursor-pointer items-center justify-between gap-1 rounded-md px-1.5 py-0.5 hover:bg-slate-100 dark:hover:bg-slate-800/70"
                                                >
                                                  <span className="flex items-center gap-1.5 truncate">
                                                    <Code2 className="h-3 w-3 shrink-0 text-violet-500" />
                                                    <span className="truncate">{rt.name}</span>
                                                  </span>
                                                  <span className="shrink-0 rounded bg-violet-100 px-1 font-mono text-[9px] text-violet-700 dark:bg-violet-950/60 dark:text-violet-300">
                                                    {kind === 'procedure' ? 'SP' : 'FN'}
                                                  </span>
                                                </div>
                                              );
                                            })}
                                          </div>
                                        )}
                                      </div>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Right-click Context Menu */}
      {ctxMenu && (() => {
        const ctxCaps = capabilitiesByConn[ctxMenu.conn.id];
        const ctxCanCreateDb = Boolean(ctxCaps?.isAdmin || ctxCaps?.canCreateDb);
        const ctxCanAdmin = canAccessAdminPanel(ctxCaps);
        const ctxDb = ctxMenu.dbInfo;
        const ctxHasAccess = ctxDb ? ctxDb.hasAccess !== false : true;
        const ctxCanDropDb = Boolean(
          ctxDb &&
            !ctxDb.isSystem &&
            (ctxDb.isOwner || ctxCaps?.isAdmin || ctxCaps?.canDropAnyDb),
        );

        return (
        <div
          style={{
            left: Math.min(ctxMenu.x, window.innerWidth - 240),
            top: Math.min(ctxMenu.y, window.innerHeight - 320),
          }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-56 rounded-xl border border-slate-200 bg-white p-1.5 text-xs shadow-xl dark:border-slate-700 dark:bg-slate-900"
        >
          {ctxMenu.objectKind === 'server' && (
            <>
              <button
                type="button"
                onClick={() => {
                  const cid = ctxMenu.conn.id;
                  setCtxMenu(null);
                  void handleRefreshConnection(cid);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <RefreshCw className="h-3.5 w-3.5 text-slate-500" />
                {t('ctx.refreshDatabases')}
              </button>
              <button
                type="button"
                onClick={() => {
                  openSqlTab({
                    connectionId: ctxMenu.conn.id,
                    database: ctxMenu.conn.database,
                  });
                  setCtxMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <FileCode2 className="h-3.5 w-3.5 text-indigo-500" />
                {t('ctx.newQueryServer')}
              </button>
              {ctxCanCreateDb && (
                <button
                  type="button"
                  onClick={() => {
                    setCreateDbConn(ctxMenu.conn);
                    setCtxMenu(null);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <Plus className="h-3.5 w-3.5 text-emerald-500" />
                  {t('ctx.createDatabase')}
                </button>
              )}
              {ctxCanAdmin && (
                <button
                  type="button"
                  onClick={() => {
                    openAdmin({
                      connectionId: ctxMenu.conn.id,
                      subTab: ctxCaps?.isAdmin || ctxCaps?.canCreateDb || ctxCaps?.canDropAnyDb
                        ? 'databases'
                        : ctxCaps?.canManageRoles
                          ? 'roles'
                          : 'activity',
                    });
                    setCtxMenu(null);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <Shield className="h-3.5 w-3.5 text-indigo-500" />
                  {t('ctx.openServerAdmin')}
                </button>
              )}
              <div className="my-1 border-t border-slate-200 dark:border-slate-800" />
              <button
                type="button"
                onClick={() => {
                  const cid = ctxMenu.conn.id;
                  setCtxMenu(null);
                  void disconnect(cid);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/50"
              >
                <Power className="h-3.5 w-3.5" />
                {t('common.remove')}
              </button>
            </>
          )}

          {ctxMenu.objectKind === 'database' && (
            <>
              <button
                type="button"
                disabled={!ctxHasAccess}
                onClick={() => {
                  if (!ctxHasAccess) return;
                  openSqlTab({
                    connectionId: ctxMenu.conn.id,
                    database: ctxMenu.database,
                    title: `${ctxMenu.database}`,
                  });
                  setCtxMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-slate-800"
              >
                <FileCode2 className="h-3.5 w-3.5 text-indigo-500" />
                {t('ctx.newQueryHere')}
              </button>
              <button
                type="button"
                disabled={!ctxHasAccess}
                onClick={() => {
                  if (!ctxHasAccess) return;
                  openTransfer({
                    connectionId: ctxMenu.conn.id,
                    database: ctxMenu.database,
                    subTab: 'script',
                  });
                  setCtxMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-slate-800"
              >
                <Play className="h-3.5 w-3.5 text-emerald-500" />
                {t('ctx.runSqlFile')}
              </button>
              {(ctxCanCreateDb || ctxCanDropDb || ctxCanAdmin) && (
                <div className="my-1 border-t border-slate-200 dark:border-slate-800" />
              )}
              {ctxCanCreateDb && (
                <button
                  type="button"
                  onClick={() => {
                    setCreateDbConn(ctxMenu.conn);
                    setCtxMenu(null);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <Plus className="h-3.5 w-3.5 text-emerald-500" />
                  {t('ctx.createDatabase')}
                </button>
              )}
              {ctxCanDropDb && (
                <button
                  type="button"
                  onClick={() => {
                    setDropDbState({
                      conn: ctxMenu.conn,
                      database: ctxMenu.database,
                    });
                    setCtxMenu(null);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {t('ctx.dropDatabase')}
                </button>
              )}
              {ctxCanAdmin && (
                <button
                  type="button"
                  onClick={() => {
                    openAdmin({
                      connectionId: ctxMenu.conn.id,
                      database: ctxMenu.database,
                      subTab: ctxCaps?.isAdmin || ctxCaps?.canManageRoles ? 'roles' : 'activity',
                    });
                    setCtxMenu(null);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <Shield className="h-3.5 w-3.5 text-indigo-500" />
                  {t('ctx.openAdmin')}
                </button>
              )}
              {ctxHasAccess && (
                <>
                  <div className="my-1 border-t border-slate-200 dark:border-slate-800" />
                  <button
                    type="button"
                    onClick={() => {
                      setCtxMenu(null);
                      void loadSchemas(ctxMenu.conn.id, ctxMenu.database);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <RefreshCw className="h-3.5 w-3.5 text-slate-500" />
                    {t('common.refresh')}
                  </button>
                </>
              )}
            </>
          )}

          {(ctxMenu.objectKind === 'schema' || ctxMenu.objectKind === 'tablesFolder') &&
            ctxMenu.schema && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    openTableDesigner({
                      connectionId: ctxMenu.conn.id,
                      database: ctxMenu.database,
                      schema: ctxMenu.schema!,
                      isNew: true,
                    });
                    setCtxMenu(null);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <Plus className="h-3.5 w-3.5 text-emerald-500" />
                  {t('ctx.createTable')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    openErdDiagram({
                      connectionId: ctxMenu.conn.id,
                      database: ctxMenu.database,
                      schema: ctxMenu.schema!,
                    });
                    setCtxMenu(null);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <Network className="h-3.5 w-3.5 text-indigo-500" />
                  {t('ctx.openErd')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    openTransfer({
                      connectionId: ctxMenu.conn.id,
                      database: ctxMenu.database,
                      subTab: 'export',
                      sourceKind: 'schema',
                      schema: ctxMenu.schema!,
                    });
                    setCtxMenu(null);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <Download className="h-3.5 w-3.5 text-sky-500" />
                  {t('ctx.exportSchema')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCtxMenu(null);
                    void loadTables(ctxMenu.conn.id, ctxMenu.database, ctxMenu.schema!);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <RefreshCw className="h-3.5 w-3.5 text-slate-500" />
                  {t('common.refresh')}
                </button>
              </>
            )}

          {ctxMenu.objectKind === 'table' && ctxMenu.schema && ctxMenu.name && (
            <>
              <button
                type="button"
                onClick={() =>
                  void handleScriptAction(
                    ctxMenu.conn,
                    ctxMenu.database,
                    ctxMenu.schema!,
                    ctxMenu.name!,
                    'table',
                    'select',
                    true,
                  )
                }
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <Play className="h-3.5 w-3.5 text-emerald-500" />
                {t('ctx.selectTop1000')}
              </button>
              <button
                type="button"
                onClick={() => {
                  openTableInDataGrid({
                    connectionId: ctxMenu.conn.id,
                    database: ctxMenu.database,
                    schema: ctxMenu.schema!,
                    table: ctxMenu.name!,
                  });
                  setCtxMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <Table2 className="h-3.5 w-3.5 text-sky-500" />
                {t('ctx.openDataEditor')}
              </button>
              <button
                type="button"
                onClick={() => {
                  openTableDesigner({
                    connectionId: ctxMenu.conn.id,
                    database: ctxMenu.database,
                    schema: ctxMenu.schema!,
                    table: ctxMenu.name!,
                    isNew: false,
                  });
                  setCtxMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <Wrench className="h-3.5 w-3.5 text-amber-500" />
                {t('ctx.editTableStructure')}
              </button>
              <button
                type="button"
                onClick={() => {
                  openErdDiagram({
                    connectionId: ctxMenu.conn.id,
                    database: ctxMenu.database,
                    schema: ctxMenu.schema!,
                    focusTable: ctxMenu.name!,
                  });
                  setCtxMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <Network className="h-3.5 w-3.5 text-indigo-500" />
                {t('ctx.openErd')}
              </button>
              <button
                type="button"
                onClick={() => {
                  openTransfer({
                    connectionId: ctxMenu.conn.id,
                    database: ctxMenu.database,
                    subTab: 'export',
                    sourceKind: 'table',
                    schema: ctxMenu.schema!,
                    table: ctxMenu.name!,
                  });
                  setCtxMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <Download className="h-3.5 w-3.5 text-sky-500" />
                {t('ctx.exportTable')}
              </button>
              <button
                type="button"
                onClick={() => {
                  openTransfer({
                    connectionId: ctxMenu.conn.id,
                    database: ctxMenu.database,
                    subTab: 'import',
                    schema: ctxMenu.schema!,
                    table: ctxMenu.name!,
                  });
                  setCtxMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <Upload className="h-3.5 w-3.5 text-emerald-500" />
                {t('ctx.importIntoTable')}
              </button>

              <div className="my-1 border-t border-slate-200 dark:border-slate-800" />
              <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                {t('ctx.generateScript')}
              </div>
              {(['create', 'select', 'insert', 'update', 'delete'] as ScriptKind[]).map((sk) => (
                <button
                  key={sk}
                  type="button"
                  onClick={() =>
                    void handleScriptAction(
                      ctxMenu.conn,
                      ctxMenu.database,
                      ctxMenu.schema!,
                      ctxMenu.name!,
                      'table',
                      sk,
                    )
                  }
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <FileCode2 className="h-3.5 w-3.5 text-indigo-400" />
                  {t(
                    `ctx.script${sk.charAt(0).toUpperCase()}${sk.slice(1)}` as TranslationKey,
                  )}
                </button>
              ))}

              <div className="my-1 border-t border-slate-200 dark:border-slate-800" />
              <button
                type="button"
                onClick={() =>
                  void handleScriptAction(
                    ctxMenu.conn,
                    ctxMenu.database,
                    ctxMenu.schema!,
                    ctxMenu.name!,
                    'table',
                    'truncate',
                  )
                }
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-amber-600 hover:bg-amber-50 dark:text-amber-400 dark:hover:bg-amber-950/50"
              >
                <AlertTriangle className="h-3.5 w-3.5" />
                {t('ctx.truncate')}
              </button>
              <button
                type="button"
                onClick={() =>
                  void handleScriptAction(
                    ctxMenu.conn,
                    ctxMenu.database,
                    ctxMenu.schema!,
                    ctxMenu.name!,
                    'table',
                    'drop',
                  )
                }
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {t('ctx.drop')}
              </button>
            </>
          )}

          {(ctxMenu.objectKind === 'view' ||
            ctxMenu.objectKind === 'function' ||
            ctxMenu.objectKind === 'procedure') &&
            ctxMenu.schema &&
            ctxMenu.name && (
              <>
                {ctxMenu.objectKind === 'view' && (
                  <button
                    type="button"
                    onClick={() =>
                      void handleScriptAction(
                        ctxMenu.conn,
                        ctxMenu.database,
                        ctxMenu.schema!,
                        ctxMenu.name!,
                        'view',
                        'select',
                        true,
                      )
                    }
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <Play className="h-3.5 w-3.5 text-emerald-500" />
                    {t('ctx.selectTop1000')}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    void handleScriptAction(
                      ctxMenu.conn,
                      ctxMenu.database,
                      ctxMenu.schema!,
                      ctxMenu.name!,
                      ctxMenu.objectKind as ObjectKind,
                      'create',
                    )
                  }
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <FileCode2 className="h-3.5 w-3.5 text-indigo-500" />
                  {t('ctx.scriptCreate')}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void handleScriptAction(
                      ctxMenu.conn,
                      ctxMenu.database,
                      ctxMenu.schema!,
                      ctxMenu.name!,
                      ctxMenu.objectKind as ObjectKind,
                      'select',
                    )
                  }
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <FileCode2 className="h-3.5 w-3.5 text-sky-500" />
                  {t('ctx.scriptSelect')}
                </button>
                <div className="my-1 border-t border-slate-200 dark:border-slate-800" />
                <button
                  type="button"
                  onClick={() =>
                    void handleScriptAction(
                      ctxMenu.conn,
                      ctxMenu.database,
                      ctxMenu.schema!,
                      ctxMenu.name!,
                      ctxMenu.objectKind as ObjectKind,
                      'drop',
                    )
                  }
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {t('ctx.drop')}
                </button>
              </>
            )}
        </div>
        );
      })()}

      {/* Reusable Create / Drop Database Modals (accessible to students without Admin tab) */}
      {createDbConn && (
        <CreateDatabaseModal
          connection={createDbConn}
          capabilities={capabilitiesByConn[createDbConn.id]}
          locale={locale}
          onClose={() => setCreateDbConn(null)}
          onSuccess={() => {
            notifyDatabasesChanged(createDbConn.id);
          }}
        />
      )}

      {dropDbState && (
        <DropDatabaseModal
          connection={dropDbState.conn}
          databaseName={dropDbState.database}
          locale={locale}
          onClose={() => setDropDbState(null)}
          onSuccess={() => {
            notifyDatabasesChanged(dropDbState.conn.id);
          }}
        />
      )}

      {/* Confirmation Modal for TRUNCATE / DROP */}
      {dangerModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-700 dark:bg-slate-900">
            <div className="flex items-center gap-2.5 text-rose-600 dark:text-rose-400">
              <AlertTriangle className="h-5 w-5 shrink-0" />
              <h3 className="text-sm font-semibold">{t('ctx.confirmTitle')}</h3>
            </div>
            <p className="mt-2.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              {dangerModal.scriptKind === 'truncate'
                ? t('ctx.confirmTruncate', {
                    name: `${dangerModal.schema}.${dangerModal.name}`,
                  })
                : t('ctx.confirmDrop', {
                    name: `${dangerModal.schema}.${dangerModal.name}`,
                  })}
            </p>
            <pre className="mt-3 overflow-x-auto rounded-xl border border-slate-200 bg-slate-50 p-2.5 font-mono text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200">
              {dangerModal.sql}
            </pre>
            {dangerModal.error && (
              <div className="mt-2.5 rounded-lg border border-rose-200 bg-rose-50 p-2 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
                {dangerModal.error}
              </div>
            )}
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                disabled={dangerModal.running}
                onClick={() => setDangerModal(null)}
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                disabled={dangerModal.running}
                onClick={() => void executeDangerAction()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {dangerModal.running && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {t('ctx.executeDanger')}
              </button>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
};
