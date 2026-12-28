import React, { useEffect, useRef, useState } from 'react';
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
import {
  applyPrunedExpandedKeys,
  pruneDeletedTables,
  refreshConnectionTree,
  refreshDatabaseSubtree,
  refreshSchemaSubtree,
  type ExplorerRefreshFetchers,
} from '../utils/objectExplorerRefresh';
import { CreateDatabaseModal, DropDatabaseModal } from './DatabaseModals';
import { Button, inputClasses } from './ui';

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
    databasesByConnection,
    setDatabasesCache,
    setSchemasCache,
    setTablesCache,
    setViewsCache,
    setRoutinesCache,
    setTableDetailCache,
    updateConnectionMetadata,
    notifySchemaChanged,
  } = useAppStore();

  const t = (key: TranslationKey, params?: Record<string, string | number>) =>
    translate(locale, key, params);

  const [sidebarWidth, setSidebarWidth] = useState(280);
  const resizingRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const expandedRef = useRef<Record<string, boolean>>({});
  expandedRef.current = expanded;
  const [loadingKeys, setLoadingKeys] = useState<Record<string, boolean>>({});
  const [refreshingAll, setRefreshingAll] = useState(false);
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

  // Drag-resize sidebar width
  const handleResizeStart = (e: React.MouseEvent) => {
    e.preventDefault();
    resizingRef.current = { startX: e.clientX, startWidth: sidebarWidth };
    const onMove = (ev: MouseEvent) => {
      if (!resizingRef.current) return;
      const next = Math.min(
        480,
        Math.max(200, resizingRef.current.startWidth + (ev.clientX - resizingRef.current.startX)),
      );
      setSidebarWidth(next);
    };
    const onUp = () => {
      resizingRef.current = null;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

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

  // Auto-refresh expanded/cached tree nodes after DDL changes from SQL IDE / Table Designer / ERD
  useEffect(() => {
    if (!metadataRefreshToken || !lastSchemaChange) return;
    const change = lastSchemaChange;
    const affectedTableNames = (change.affectedTables ?? []).map((t) => t.name);

    if (change.refreshDatabase) {
      void handleRefreshDatabase(change.connectionId, change.database, {
        includeCachedSchemas: true,
        refreshViews: change.includeViews,
        refreshRoutines: change.includeRoutines,
        affectedTableNames,
      });
      return;
    }

    const uniqueSchemas = Array.from(new Set(change.schemas.filter(Boolean)));
    if (uniqueSchemas.length === 0) return;
    for (const sc of uniqueSchemas) {
      void handleRefreshSchema(change.connectionId, change.database, sc, {
        refreshTables: change.includeTables ?? true,
        refreshViews: change.includeViews,
        refreshRoutines: change.includeRoutines,
        affectedTableNames,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [metadataRefreshToken]);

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

  const refreshFetchers: ExplorerRefreshFetchers = {
    listDatabases: async (connId) => (await apiClient.listDatabases(connId)).databases,
    listSchemas: async (connId, database) => (await apiClient.listSchemas(connId, database)).schemas,
    listTables: async (connId, database, schema) =>
      (await apiClient.listTables(connId, schema, database)).tables,
    listViews: async (connId, database, schema) =>
      (await apiClient.listViews(connId, schema, database)).views,
    listRoutines: async (connId, database, schema) =>
      (await apiClient.listRoutines(connId, schema, database)).routines,
    getTableDetails: async (connId, database, schema, table) =>
      apiClient.getTableDetails(connId, schema, table, database),
    loadCapabilities: async (connId) => loadCapabilities(connId),
  };

  const loadTables = async (connId: string, database: string, schema: string) => {
    const key = `folder:tables:${connId}:${database}:${schema}`;
    setKeyLoading(key, true);
    setErrorBanner(null);
    try {
      const res = await apiClient.listTables(connId, schema, database);
      const currentMeta = useAppStore.getState().metadata[connId];
      if (currentMeta) {
        const pruned = pruneDeletedTables(
          currentMeta,
          expandedRef.current,
          connId,
          database,
          schema,
          res.tables,
        );
        updateConnectionMetadata(connId, () => pruned.cache);
        if (pruned.prunedKeys.length > 0) {
          setExpanded((prev) => applyPrunedExpandedKeys(prev, pruned.prunedKeys));
        }
      } else {
        setTablesCache(connId, database, schema, res.tables);
      }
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
    setRefreshingAll(true);
    try {
      await handleRefreshConnection(activeConnectionId);
    } finally {
      setRefreshingAll(false);
    }
  };

  const handleRefreshConnection = async (connId: string) => {
    const connKey = `conn:${connId}`;
    setKeyLoading(connKey, true);
    setErrorBanner(null);
    try {
      const currentMeta = useAppStore.getState().metadata[connId];
      const res = await refreshConnectionTree(
        refreshFetchers,
        connId,
        currentMeta,
        expandedRef.current,
      );
      updateConnectionMetadata(connId, () => res.cache);
      if (res.prunedKeys.length > 0) {
        setExpanded((prev) => applyPrunedExpandedKeys(prev, res.prunedKeys));
      }
      if (res.errors.length > 0) {
        setErrorBanner(res.errors[0]);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setKeyLoading(connKey, false);
    }
  };

  const handleRefreshDatabase = async (
    connId: string,
    database: string,
    options?: {
      includeCachedSchemas?: boolean;
      refreshViews?: boolean;
      refreshRoutines?: boolean;
      affectedTableNames?: string[];
    },
  ) => {
    const dbKey = `db:${connId}:${database}`;
    setKeyLoading(dbKey, true);
    setErrorBanner(null);
    try {
      const currentMeta = useAppStore.getState().metadata[connId];
      const res = await refreshDatabaseSubtree(
        refreshFetchers,
        connId,
        database,
        currentMeta,
        expandedRef.current,
        options,
      );
      updateConnectionMetadata(connId, () => res.cache);
      if (res.prunedKeys.length > 0) {
        setExpanded((prev) => applyPrunedExpandedKeys(prev, res.prunedKeys));
      }
      if (res.errors.length > 0) {
        setErrorBanner(res.errors[0]);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setKeyLoading(dbKey, false);
    }
  };

  const handleRefreshSchema = async (
    connId: string,
    database: string,
    schema: string,
    options?: {
      refreshTables?: boolean;
      refreshViews?: boolean;
      refreshRoutines?: boolean;
      affectedTableNames?: string[];
    },
  ) => {
    const tblKey = `folder:tables:${connId}:${database}:${schema}`;
    const viewKey = `folder:views:${connId}:${database}:${schema}`;
    const rtKey = `folder:routines:${connId}:${database}:${schema}`;
    if (options?.refreshTables) setKeyLoading(tblKey, true);
    if (options?.refreshViews) setKeyLoading(viewKey, true);
    if (options?.refreshRoutines) setKeyLoading(rtKey, true);
    setErrorBanner(null);
    try {
      const currentMeta = useAppStore.getState().metadata[connId];
      const res = await refreshSchemaSubtree(
        refreshFetchers,
        connId,
        database,
        schema,
        currentMeta,
        expandedRef.current,
        options,
      );
      updateConnectionMetadata(connId, () => res.cache);
      if (res.prunedKeys.length > 0) {
        setExpanded((prev) => applyPrunedExpandedKeys(prev, res.prunedKeys));
      }
      if (res.errors.length > 0) {
        setErrorBanner(res.errors[0]);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : t('common.error'));
    } finally {
      if (options?.refreshTables) setKeyLoading(tblKey, false);
      if (options?.refreshViews) setKeyLoading(viewKey, false);
      if (options?.refreshRoutines) setKeyLoading(rtKey, false);
    }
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
      const { conn, database, schema, name, objectKind } = dangerModal;
      setDangerModal(null);
      if (objectKind === 'table') {
        notifySchemaChanged({
          connectionId: conn.id,
          database,
          schemas: [schema],
          includeTables: true,
          affectedTables: [{ schema, name }],
        });
      } else if (objectKind === 'view') {
        notifySchemaChanged({
          connectionId: conn.id,
          database,
          schemas: [schema],
          includeTables: false,
          includeViews: true,
        });
      } else {
        notifySchemaChanged({
          connectionId: conn.id,
          database,
          schemas: [schema],
          includeTables: false,
          includeRoutines: true,
        });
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

  const menuItemCls =
    'flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1 text-left text-xs text-[var(--text)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-40';
  const menuDangerCls =
    'flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1 text-left text-xs text-[var(--danger)] hover:bg-[var(--danger-subtle)]';

  if (sidebarCollapsed) {
    return (
      <aside className="flex w-9 shrink-0 flex-col items-center border-r border-[var(--border)] bg-[var(--bg-sidebar)] py-1.5">
        <Button
          variant="ghost"
          size="icon"
          onClick={() => setSidebarCollapsed(false)}
          title={t('workspace.explorerExpand')}
        >
          <PanelLeftOpen className="h-3.5 w-3.5" />
        </Button>
      </aside>
    );
  }

  return (
    <aside
      style={{ width: `${sidebarWidth}px` }}
      className="relative flex shrink-0 flex-col border-r border-[var(--border)] bg-[var(--bg-sidebar)] select-none"
    >
      {/* Header */}
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--border)] px-2.5">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
          <FolderTree className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
          {t('workspace.explorerTitle')}
        </span>
        <div className="flex items-center gap-0.5">
          <Button
            variant="ghost"
            size="icon-xs"
            disabled={refreshingAll || !activeConnectionId}
            onClick={() => void handleRefreshAll()}
            title={t('common.refresh')}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshingAll ? 'animate-spin text-[var(--accent)]' : ''}`} />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={() => setSidebarCollapsed(true)}
            title={t('workspace.explorerCollapse')}
          >
            <PanelLeftClose className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* Filter & toggles */}
      <div className="space-y-1.5 border-b border-[var(--border)] px-2 py-1.5">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('workspace.explorerSearchPlaceholder')}
            className={inputClasses('w-full h-6.5 py-0.5 pl-7 pr-2 text-[11px]')}
          />
        </div>
        <div className="flex items-center justify-between gap-2 px-0.5">
          <label className="inline-flex cursor-pointer items-center gap-1 text-[10px] text-[var(--text-muted)] hover:text-[var(--text-secondary)]">
            <input
              type="checkbox"
              checked={showSystem}
              onChange={(e) => setShowSystem(e.target.checked)}
              className="h-3 w-3 rounded-[2px] border-[var(--border-strong)]"
            />
            {t('workspace.explorerShowSystem')}
          </label>
          <label className="inline-flex cursor-pointer items-center gap-1 text-[10px] text-[var(--text-muted)] hover:text-[var(--text-secondary)]">
            <input
              type="checkbox"
              checked={accessibleOnly}
              onChange={(e) => setAccessibleOnly(e.target.checked)}
              className="h-3 w-3 rounded-[2px] border-[var(--border-strong)]"
            />
            {t('workspace.explorerAccessibleOnly')}
          </label>
        </div>
      </div>

      {errorBanner && (
        <div className="mx-2 mt-1.5 rounded-[var(--radius-sm)] border border-[var(--danger-border)] bg-[var(--danger-subtle)] px-2 py-1 text-[11px] text-[var(--danger)]">
          {errorBanner}
        </div>
      )}

      {/* Dense IDE Tree */}
      <div className="flex-1 overflow-y-auto px-1.5 py-1.5 text-xs">
        {connections.map((conn) => {
          const connKey = `conn:${conn.id}`;
          const connOpen = !!expanded[connKey];
          const connMeta = metadata[conn.id];
          const isActive = activeConnectionId === conn.id;
          const databases = (databasesByConnection[conn.id] ?? connMeta?.databases ?? []).filter(
            (db) =>
              (showSystem || !db.isSystem || db.name === conn.database) &&
              (!accessibleOnly || db.hasAccess !== false),
          );

          return (
            <div key={conn.id} className="mb-1">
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
                className={`group flex h-[26px] items-center gap-1 rounded-[var(--radius-sm)] px-1 transition-colors ${
                  isActive
                    ? 'bg-[var(--bg-selected)] text-[var(--text)]'
                    : 'text-[var(--text)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                <button
                  type="button"
                  onClick={() =>
                    void toggleNode(connKey, async () => {
                      if (!connMeta?.databases) await loadDatabases(conn.id);
                    })
                  }
                  className="rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text)]"
                >
                  {loadingKeys[connKey] ? (
                    <Loader2 className="h-3 w-3 animate-spin text-[var(--accent)]" />
                  ) : connOpen ? (
                    <ChevronDown className="h-3 w-3" />
                  ) : (
                    <ChevronRight className="h-3 w-3" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setActiveConnectionId(conn.id)}
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                >
                  <Server className="h-3.5 w-3.5 shrink-0 text-[var(--run)]" />
                  <span className="truncate font-medium">{conn.name}</span>
                  <span className="shrink-0 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-1 font-mono text-[9px] uppercase text-[var(--text-muted)]">
                    {conn.engine === 'postgres' ? 'PG' : 'MSSQL'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => void disconnect(conn.id)}
                  title={t('workspace.disconnectTooltip')}
                  className="rounded p-0.5 text-[var(--text-muted)] opacity-0 hover:bg-[var(--danger-subtle)] hover:text-[var(--danger)] group-hover:opacity-100"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>

              {/* Databases */}
              {connOpen && (
                <div className="ml-3 mt-0.5 border-l border-[var(--border-subtle)] pl-1">
                  {databases.length === 0 && !loadingKeys[connKey] && (
                    <div className="px-2 py-0.5 text-[11px] italic text-[var(--text-muted)]">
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

                    const isPublicOnly =
                      conn.engine === 'postgres' &&
                      !db.isSystem &&
                      hasAccess &&
                      db.onlyPublicConnect === true;
                    const dbTooltip = !hasAccess
                      ? t('workspace.explorerNoAccessTooltip')
                      : isPublicOnly
                        ? db.ownerName
                          ? t('workspace.explorerPublicOnlyWithOwnerTooltip', {
                              owner: db.ownerName,
                            })
                          : t('workspace.explorerPublicOnlyTooltip')
                        : undefined;

                    return (
                      <div key={db.name}>
                        <div
                          title={dbTooltip}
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
                          className={`flex h-[24px] items-center gap-1 rounded-[var(--radius-sm)] px-1 ${
                            hasAccess
                              ? 'text-[var(--text)] hover:bg-[var(--bg-hover)]'
                              : 'cursor-not-allowed text-[var(--text-muted)] opacity-55'
                          }`}
                        >
                          <button
                            type="button"
                            disabled={!hasAccess}
                            onClick={handleToggleDb}
                            className="rounded p-0.5 text-[var(--text-muted)] disabled:cursor-not-allowed"
                          >
                            {!hasAccess ? (
                              <Lock className="h-3 w-3" />
                            ) : loadingKeys[dbKey] ? (
                              <Loader2 className="h-3 w-3 animate-spin text-[var(--accent)]" />
                            ) : dbOpen ? (
                              <ChevronDown className="h-3 w-3" />
                            ) : (
                              <ChevronRight className="h-3 w-3" />
                            )}
                          </button>
                          <Database
                            className={`h-3.5 w-3.5 shrink-0 ${
                              !hasAccess
                                ? 'text-[var(--text-muted)]'
                                : db.name === conn.database
                                  ? 'text-[var(--accent)]'
                                  : isPublicOnly
                                    ? 'text-[var(--text-muted)]'
                                    : 'text-[var(--text-secondary)]'
                            }`}
                          />
                          <span
                            onClick={handleToggleDb}
                            className={`flex-1 truncate font-mono text-[11.5px] ${
                              hasAccess ? 'cursor-pointer' : 'cursor-not-allowed'
                            } ${db.name === conn.database && hasAccess ? 'font-semibold text-[var(--text)]' : ''}`}
                          >
                            {db.name}
                          </span>
                          {isPublicOnly && (
                            <span className="shrink-0 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-1 font-mono text-[9px] uppercase text-[var(--text-muted)]">
                              {t('workspace.explorerPublicOnlyBadge')}
                            </span>
                          )}
                        </div>

                        {/* Schemas */}
                        {dbOpen && (
                          <div className="ml-3 border-l border-[var(--border-subtle)] pl-1">
                            {schemas.length === 0 && !loadingKeys[dbKey] && (
                              <div className="px-2 py-0.5 text-[11px] italic text-[var(--text-muted)]">
                                {t('workspace.explorerNoItems')}
                              </div>
                            )}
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
                                    className="flex h-[24px] w-full items-center gap-1 rounded-[var(--radius-sm)] px-1 text-left text-[var(--text)] hover:bg-[var(--bg-hover)]"
                                  >
                                    {scOpen ? (
                                      <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                                    ) : (
                                      <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                                    )}
                                    <Layers className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                                    <span className="truncate font-mono text-[11.5px] font-medium">
                                      {sc.name}
                                    </span>
                                  </button>

                                  {scOpen && (
                                    <div className="ml-3 border-l border-[var(--border-subtle)] pl-1">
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
                                          className="flex h-[24px] w-full items-center gap-1 rounded-[var(--radius-sm)] px-1 text-left text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]"
                                        >
                                          {loadingKeys[tblFolderKey] ? (
                                            <Loader2 className="h-3 w-3 animate-spin text-[var(--accent)]" />
                                          ) : expanded[tblFolderKey] ? (
                                            <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
                                          ) : (
                                            <ChevronRight className="h-3 w-3 text-[var(--text-muted)]" />
                                          )}
                                          <Table2 className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                                          <span>{t('workspace.explorerTables')}</span>
                                          {connMeta?.tablesByDbSchema[dsKey] && (
                                            <span className="ml-auto font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                                              {tables.length}
                                            </span>
                                          )}
                                        </button>

                                        {expanded[tblFolderKey] && (
                                          <div className="ml-3 border-l border-[var(--border-subtle)] pl-1">
                                            {tables.length === 0 && !loadingKeys[tblFolderKey] && (
                                              <div className="px-2 py-0.5 text-[11px] italic text-[var(--text-muted)]">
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
                                                    className="flex h-[24px] cursor-pointer items-center gap-1 rounded-[var(--radius-sm)] px-1 text-[var(--text)] hover:bg-[var(--bg-hover)]"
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
                                                      className="rounded p-0.5 text-[var(--text-muted)]"
                                                    >
                                                      {loadingKeys[tKey] ? (
                                                        <Loader2 className="h-3 w-3 animate-spin text-[var(--accent)]" />
                                                      ) : tOpen ? (
                                                        <ChevronDown className="h-3 w-3" />
                                                      ) : (
                                                        <ChevronRight className="h-3 w-3" />
                                                      )}
                                                    </button>
                                                    <Table2 className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />
                                                    <span className="truncate font-mono text-[11.5px]">
                                                      {tbl.name}
                                                    </span>
                                                  </div>

                                                  {tOpen && def && (
                                                    <div className="ml-3 border-l border-[var(--border-subtle)] pl-1 text-[11px]">
                                                      {/* Columns */}
                                                      <button
                                                        type="button"
                                                        onClick={() => void toggleNode(colsKey)}
                                                        className="flex h-[22px] w-full items-center gap-1 rounded-[var(--radius-sm)] px-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                                      >
                                                        {expanded[colsKey] ? (
                                                          <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
                                                        ) : (
                                                          <ChevronRight className="h-3 w-3 text-[var(--text-muted)]" />
                                                        )}
                                                        <Columns3 className="h-3 w-3 text-[var(--text-muted)]" />
                                                        <span className="tabular-nums">
                                                          {t('workspace.explorerColumns')} (
                                                          {def.columns.length})
                                                        </span>
                                                      </button>
                                                      {expanded[colsKey] && (
                                                        <div className="ml-3.5 space-y-0.5 py-0.5">
                                                          {def.columns.map((col) => (
                                                            <div
                                                              key={col.name}
                                                              className="flex h-[21px] items-center justify-between gap-1 rounded-[var(--radius-sm)] px-1 hover:bg-[var(--bg-hover)]"
                                                            >
                                                              <span className="flex items-center gap-1 truncate">
                                                                {col.isPrimaryKey && (
                                                                  <KeyRound className="h-2.5 w-2.5 shrink-0 text-[var(--pk)]" />
                                                                )}
                                                                <span className="truncate font-mono text-[var(--text)]">
                                                                  {col.name}
                                                                </span>
                                                              </span>
                                                              <span className="shrink-0 font-mono text-[10px] text-[var(--text-muted)]">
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
                                                        className="flex h-[22px] w-full items-center gap-1 rounded-[var(--radius-sm)] px-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                                      >
                                                        {expanded[keysKey] ? (
                                                          <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
                                                        ) : (
                                                          <ChevronRight className="h-3 w-3 text-[var(--text-muted)]" />
                                                        )}
                                                        <KeyRound className="h-3 w-3 text-[var(--pk)]" />
                                                        <span className="tabular-nums">
                                                          {t('workspace.explorerKeys')} (
                                                          {def.foreignKeys.length +
                                                            def.constraints.length}
                                                          )
                                                        </span>
                                                      </button>
                                                      {expanded[keysKey] && (
                                                        <div className="ml-3.5 space-y-0.5 py-0.5">
                                                          {def.constraints.map((c) => (
                                                            <div
                                                              key={c.name}
                                                              title={c.definition ?? undefined}
                                                              className="flex items-center justify-between gap-1 truncate px-1 py-0.5 font-mono text-[10px] text-[var(--text)]"
                                                            >
                                                              <span className="truncate">{c.name}</span>
                                                              <span className="shrink-0 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-1 text-[9px] text-[var(--text-muted)]">
                                                                {c.constraintType}
                                                              </span>
                                                            </div>
                                                          ))}
                                                          {def.foreignKeys.map((fk, idx) => (
                                                            <div
                                                              key={`${fk.name}-${idx}`}
                                                              className="truncate px-1 py-0.5 font-mono text-[10px] text-[var(--accent)]"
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
                                                        className="flex h-[22px] w-full items-center gap-1 rounded-[var(--radius-sm)] px-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                                      >
                                                        {expanded[idxKey] ? (
                                                          <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
                                                        ) : (
                                                          <ChevronRight className="h-3 w-3 text-[var(--text-muted)]" />
                                                        )}
                                                        <ListTree className="h-3 w-3 text-[var(--text-muted)]" />
                                                        <span className="tabular-nums">
                                                          {t('workspace.explorerIndexes')} (
                                                          {def.indexes.length})
                                                        </span>
                                                      </button>
                                                      {expanded[idxKey] && (
                                                        <div className="ml-3.5 space-y-0.5 py-0.5">
                                                          {def.indexes.map((ix) => (
                                                            <div
                                                              key={ix.name}
                                                              title={ix.columns.join(', ')}
                                                              className="flex items-center justify-between gap-1 px-1 py-0.5 font-mono text-[10px] text-[var(--text)]"
                                                            >
                                                              <span className="truncate">{ix.name}</span>
                                                              <span className="shrink-0 text-[9px] text-[var(--text-muted)]">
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
                                                        className="flex h-[22px] w-full items-center gap-1 rounded-[var(--radius-sm)] px-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                                      >
                                                        {expanded[trigKey] ? (
                                                          <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
                                                        ) : (
                                                          <ChevronRight className="h-3 w-3 text-[var(--text-muted)]" />
                                                        )}
                                                        <Zap className="h-3 w-3 text-[var(--text-muted)]" />
                                                        <span className="tabular-nums">
                                                          {t('workspace.explorerTriggers')} (
                                                          {def.triggers.length})
                                                        </span>
                                                      </button>
                                                      {expanded[trigKey] && (
                                                        <div className="ml-3.5 space-y-0.5 py-0.5">
                                                          {def.triggers.map((tr) => (
                                                            <div
                                                              key={tr.name}
                                                              className="truncate px-1 py-0.5 font-mono text-[10px] text-[var(--text)]"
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
                                          className="flex h-[24px] w-full items-center gap-1 rounded-[var(--radius-sm)] px-1 text-left text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]"
                                        >
                                          {loadingKeys[viewFolderKey] ? (
                                            <Loader2 className="h-3 w-3 animate-spin text-[var(--accent)]" />
                                          ) : expanded[viewFolderKey] ? (
                                            <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
                                          ) : (
                                            <ChevronRight className="h-3 w-3 text-[var(--text-muted)]" />
                                          )}
                                          <Eye className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                                          <span>{t('workspace.explorerViews')}</span>
                                          {connMeta?.viewsByDbSchema[dsKey] && (
                                            <span className="ml-auto font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                                              {views.length}
                                            </span>
                                          )}
                                        </button>

                                        {expanded[viewFolderKey] && (
                                          <div className="ml-3 border-l border-[var(--border-subtle)] pl-1">
                                            {views.length === 0 && !loadingKeys[viewFolderKey] && (
                                              <div className="px-2 py-0.5 text-[11px] italic text-[var(--text-muted)]">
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
                                                className="flex h-[24px] cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] px-1.5 text-[var(--text)] hover:bg-[var(--bg-hover)]"
                                              >
                                                <Eye className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />
                                                <span className="truncate font-mono text-[11.5px]">
                                                  {vw.name}
                                                </span>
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
                                          className="flex h-[24px] w-full items-center gap-1 rounded-[var(--radius-sm)] px-1 text-left text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]"
                                        >
                                          {loadingKeys[rtFolderKey] ? (
                                            <Loader2 className="h-3 w-3 animate-spin text-[var(--accent)]" />
                                          ) : expanded[rtFolderKey] ? (
                                            <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
                                          ) : (
                                            <ChevronRight className="h-3 w-3 text-[var(--text-muted)]" />
                                          )}
                                          <Code2 className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                                          <span>{t('workspace.explorerRoutines')}</span>
                                          {connMeta?.routinesByDbSchema[dsKey] && (
                                            <span className="ml-auto font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                                              {routines.length}
                                            </span>
                                          )}
                                        </button>

                                        {expanded[rtFolderKey] && (
                                          <div className="ml-3 border-l border-[var(--border-subtle)] pl-1">
                                            {routines.length === 0 && !loadingKeys[rtFolderKey] && (
                                              <div className="px-2 py-0.5 text-[11px] italic text-[var(--text-muted)]">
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
                                                  className="flex h-[24px] cursor-pointer items-center justify-between gap-1 rounded-[var(--radius-sm)] px-1.5 text-[var(--text)] hover:bg-[var(--bg-hover)]"
                                                >
                                                  <span className="flex items-center gap-1.5 truncate">
                                                    <Code2 className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />
                                                    <span className="truncate font-mono text-[11.5px]">
                                                      {rt.name}
                                                    </span>
                                                  </span>
                                                  <span className="shrink-0 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-1 font-mono text-[9px] text-[var(--text-muted)]">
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

      {/* Right-edge resize handle */}
      <div
        role="separator"
        aria-orientation="vertical"
        onMouseDown={handleResizeStart}
        className="absolute right-0 top-0 bottom-0 z-10 w-1 cursor-col-resize hover:bg-[var(--accent)] transition-colors"
      />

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
              left: Math.min(ctxMenu.x, window.innerWidth - 230),
              top: Math.min(ctxMenu.y, window.innerHeight - 320),
            }}
            onClick={(e) => e.stopPropagation()}
            className="wb-popover fixed z-50 w-52 rounded-[var(--radius-md)] p-1 text-xs"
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
                  className={menuItemCls}
                >
                  <RefreshCw className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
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
                  className={menuItemCls}
                >
                  <FileCode2 className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                  {t('ctx.newQueryServer')}
                </button>
                {ctxCanCreateDb && (
                  <button
                    type="button"
                    onClick={() => {
                      setCreateDbConn(ctxMenu.conn);
                      setCtxMenu(null);
                    }}
                    className={menuItemCls}
                  >
                    <Plus className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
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
                    className={menuItemCls}
                  >
                    <Shield className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                    {t('ctx.openServerAdmin')}
                  </button>
                )}
                <div className="my-1 border-t border-[var(--border-subtle)]" />
                <button
                  type="button"
                  onClick={() => {
                    const cid = ctxMenu.conn.id;
                    setCtxMenu(null);
                    void disconnect(cid);
                  }}
                  className={menuDangerCls}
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
                  className={menuItemCls}
                >
                  <FileCode2 className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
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
                  className={menuItemCls}
                >
                  <Play className="h-3.5 w-3.5 text-[var(--run)]" />
                  {t('ctx.runSqlFile')}
                </button>
                {(ctxCanCreateDb || ctxCanDropDb || ctxCanAdmin) && (
                  <div className="my-1 border-t border-[var(--border-subtle)]" />
                )}
                {ctxCanCreateDb && (
                  <button
                    type="button"
                    onClick={() => {
                      setCreateDbConn(ctxMenu.conn);
                      setCtxMenu(null);
                    }}
                    className={menuItemCls}
                  >
                    <Plus className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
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
                    className={menuDangerCls}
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
                    className={menuItemCls}
                  >
                    <Shield className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                    {t('ctx.openAdmin')}
                  </button>
                )}
                {ctxHasAccess && (
                  <>
                    <div className="my-1 border-t border-[var(--border-subtle)]" />
                    <button
                      type="button"
                      onClick={() => {
                        setCtxMenu(null);
                        void handleRefreshDatabase(ctxMenu.conn.id, ctxMenu.database);
                      }}
                      className={menuItemCls}
                    >
                      <RefreshCw className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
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
                    className={menuItemCls}
                  >
                    <Plus className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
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
                    className={menuItemCls}
                  >
                    <Network className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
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
                    className={menuItemCls}
                  >
                    <Download className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                    {t('ctx.exportSchema')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const isTablesFolder = ctxMenu.objectKind === 'tablesFolder';
                      const sc = ctxMenu.schema!;
                      setCtxMenu(null);
                      if (isTablesFolder) {
                        void handleRefreshSchema(ctxMenu.conn.id, ctxMenu.database, sc, {
                          refreshTables: true,
                        });
                      } else {
                        void handleRefreshSchema(ctxMenu.conn.id, ctxMenu.database, sc, {
                          refreshTables: true,
                          refreshViews: Boolean(
                            expandedRef.current[
                              `folder:views:${ctxMenu.conn.id}:${ctxMenu.database}:${sc}`
                            ],
                          ),
                          refreshRoutines: Boolean(
                            expandedRef.current[
                              `folder:routines:${ctxMenu.conn.id}:${ctxMenu.database}:${sc}`
                            ],
                          ),
                        });
                      }
                    }}
                    className={menuItemCls}
                  >
                    <RefreshCw className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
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
                  className={menuItemCls}
                >
                  <Play className="h-3.5 w-3.5 text-[var(--run)]" />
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
                  className={menuItemCls}
                >
                  <Table2 className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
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
                  className={menuItemCls}
                >
                  <Wrench className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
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
                  className={menuItemCls}
                >
                  <Network className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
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
                  className={menuItemCls}
                >
                  <Download className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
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
                  className={menuItemCls}
                >
                  <Upload className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                  {t('ctx.importIntoTable')}
                </button>

                <div className="my-1 border-t border-[var(--border-subtle)]" />
                <div className="px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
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
                    className={menuItemCls}
                  >
                    <FileCode2 className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    {t(
                      `ctx.script${sk.charAt(0).toUpperCase()}${sk.slice(1)}` as TranslationKey,
                    )}
                  </button>
                ))}

                <div className="my-1 border-t border-[var(--border-subtle)]" />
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
                  className="flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1 text-left text-xs text-[var(--warning)] hover:bg-[var(--warning-subtle)]"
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
                  className={menuDangerCls}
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
                      className={menuItemCls}
                    >
                      <Play className="h-3.5 w-3.5 text-[var(--run)]" />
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
                    className={menuItemCls}
                  >
                    <FileCode2 className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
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
                    className={menuItemCls}
                  >
                    <FileCode2 className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                    {t('ctx.scriptSelect')}
                  </button>
                  <div className="my-1 border-t border-[var(--border-subtle)]" />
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
                    className={menuDangerCls}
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
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'var(--backdrop)' }}
        >
          <div className="wb-elevated w-full max-w-md rounded-[var(--radius-lg)] p-5">
            <div className="flex items-center gap-2 text-[var(--danger)]">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <h3 className="text-sm font-semibold text-[var(--text)]">{t('ctx.confirmTitle')}</h3>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
              {dangerModal.scriptKind === 'truncate'
                ? t('ctx.confirmTruncate', {
                    name: `${dangerModal.schema}.${dangerModal.name}`,
                  })
                : t('ctx.confirmDrop', {
                    name: `${dangerModal.schema}.${dangerModal.name}`,
                  })}
            </p>
            <pre className="mt-3 overflow-x-auto rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-canvas)] p-2.5 font-mono text-xs text-[var(--text)]">
              {dangerModal.sql}
            </pre>
            {dangerModal.error && (
              <div className="mt-2.5 rounded-[var(--radius-sm)] border border-[var(--danger-border)] bg-[var(--danger-subtle)] p-2 text-xs text-[var(--danger)]">
                {dangerModal.error}
              </div>
            )}
            <div className="mt-4 flex justify-end gap-2">
              <Button
                variant="secondary"
                size="md"
                disabled={dangerModal.running}
                onClick={() => setDangerModal(null)}
              >
                {t('common.cancel')}
              </Button>
              <Button
                variant="danger"
                size="md"
                disabled={dangerModal.running}
                onClick={() => void executeDangerAction()}
              >
                {dangerModal.running && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {t('ctx.executeDanger')}
              </Button>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
};
