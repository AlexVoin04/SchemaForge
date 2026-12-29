import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  Columns3,
  Database,
  Eye,
  FolderTree,
  KeyRound,
  Layers,
  ListTree,
  Loader2,
  Lock,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Search,
  Server,
  Table2,
  Trash2,
  Zap,
} from 'lucide-react';
import { apiClient, ApiError } from '../api/client';
import { translate, type TranslationKey } from '../i18n';
import {
  dbSchemaKey,
  tableDetailKey,
  useAppStore,
} from '../store/useAppStore';
import type { ConnectionSummary, DatabaseInfo, ObjectKind, ScriptKind } from '../types/api';
import {
  formatObjectQualifiedName,
  getTransferModalParamsForNode,
  type ExplorerMenuActionId,
  type ExplorerMenuContext,
  type ExplorerMenuEntry,
  type ExplorerNodeKind,
} from '../utils/objectExplorerMenu';
import {
  applyPrunedExpandedKeys,
  pruneDeletedTables,
  refreshConnectionTree,
  refreshDatabaseSubtree,
  refreshSchemaSubtree,
  type ExplorerRefreshFetchers,
} from '../utils/objectExplorerRefresh';
import { CreateDatabaseModal, DropDatabaseModal } from './DatabaseModals';
import { ExplorerContextMenu } from './ExplorerContextMenu';
import { Button, inputClasses } from './ui';

interface ContextMenuState {
  x: number;
  y: number;
  conn: ConnectionSummary;
  database: string;
  dbInfo?: DatabaseInfo;
  schema?: string;
  name?: string;
  objectKind: ExplorerNodeKind;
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
    openDataTransferModal,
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
  const [copiedToast, setCopiedToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const showCopiedToast = (fullName: string) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setCopiedToast(t('ctx.copiedName', { name: fullName }));
    toastTimerRef.current = window.setTimeout(() => {
      setCopiedToast(null);
      toastTimerRef.current = null;
    }, 2200);
  };

  const copyObjectName = async (schema: string | undefined, name: string) => {
    const fullName = formatObjectQualifiedName(schema, name);
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(fullName);
      } else {
        throw new Error('Clipboard API unavailable');
      }
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = fullName;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      try {
        document.execCommand('copy');
      } finally {
        textarea.remove();
      }
    }
    showCopiedToast(fullName);
  };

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

  const handleContextMenuAction = (actionId: ExplorerMenuActionId, entry: ExplorerMenuEntry) => {
    if (!ctxMenu) return;
    const current = ctxMenu;
    const ctx: ExplorerMenuContext = {
      nodeKind: current.objectKind,
      connectionId: current.conn.id,
      database: current.database,
      schema: current.schema,
      name: current.name,
      dbInfo: current.dbInfo,
      capabilities: capabilitiesByConn[current.conn.id],
    };
    const ctxCaps = capabilitiesByConn[current.conn.id];

    setCtxMenu(null);

    switch (actionId) {
      case 'refreshDatabases':
        void handleRefreshConnection(current.conn.id);
        return;
      case 'newQueryServer':
        openSqlTab({
          connectionId: current.conn.id,
          database: current.conn.database,
        });
        return;
      case 'newQueryHere':
        openSqlTab({
          connectionId: current.conn.id,
          database: current.database,
          title: current.schema ? `${current.database}.${current.schema}` : `${current.database}`,
        });
        return;
      case 'createDatabase':
        setCreateDbConn(current.conn);
        return;
      case 'dropDatabase':
        setDropDbState({
          conn: current.conn,
          database: current.database,
        });
        return;
      case 'openServerAdmin':
        openAdmin({
          connectionId: current.conn.id,
          subTab:
            ctxCaps?.isAdmin || ctxCaps?.canCreateDb || ctxCaps?.canDropAnyDb
              ? 'databases'
              : ctxCaps?.canManageRoles
                ? 'roles'
                : 'activity',
        });
        return;
      case 'openAdmin':
        openAdmin({
          connectionId: current.conn.id,
          database: current.database,
          subTab: ctxCaps?.isAdmin || ctxCaps?.canManageRoles ? 'roles' : 'activity',
        });
        return;
      case 'disconnect':
        void disconnect(current.conn.id);
        return;
      case 'runSqlFile': {
        const params = getTransferModalParamsForNode(ctx, 'sql');
        if (params) openDataTransferModal(params);
        return;
      }
      case 'exportDatabase':
      case 'exportSchema':
      case 'exportSchemaTables':
      case 'exportTable': {
        const params = getTransferModalParamsForNode(ctx, 'export');
        if (params) openDataTransferModal(params);
        return;
      }
      case 'importData':
      case 'importIntoTable': {
        const params = getTransferModalParamsForNode(ctx, 'import');
        if (params) openDataTransferModal(params);
        return;
      }
      case 'importIntoNewTable': {
        const params = getTransferModalParamsForNode(ctx, 'importNew');
        if (params) openDataTransferModal(params);
        return;
      }
      case 'createTable':
        if (!current.schema) return;
        openTableDesigner({
          connectionId: current.conn.id,
          database: current.database,
          schema: current.schema,
          isNew: true,
        });
        return;
      case 'openErd':
        if (!current.schema) return;
        openErdDiagram({
          connectionId: current.conn.id,
          database: current.database,
          schema: current.schema,
        });
        return;
      case 'openTableOnErd':
        if (!current.schema || !current.name) return;
        openErdDiagram({
          connectionId: current.conn.id,
          database: current.database,
          schema: current.schema,
          focusTable: current.name,
        });
        return;
      case 'openDataEditor':
        if (!current.schema || !current.name) return;
        openTableInDataGrid({
          connectionId: current.conn.id,
          database: current.database,
          schema: current.schema,
          table: current.name,
        });
        return;
      case 'editTableStructure':
        if (!current.schema || !current.name) return;
        openTableDesigner({
          connectionId: current.conn.id,
          database: current.database,
          schema: current.schema,
          table: current.name,
          isNew: false,
        });
        return;
      case 'selectTop1000':
        if (!current.schema || !current.name) return;
        void handleScriptAction(
          current.conn,
          current.database,
          current.schema,
          current.name,
          current.objectKind === 'view' ? 'view' : 'table',
          'select',
          true,
        );
        return;
      case 'scriptCreate':
      case 'scriptSelect':
      case 'scriptInsert':
      case 'scriptUpdate':
      case 'scriptDelete':
      case 'truncate':
      case 'drop': {
        if (!current.schema || !current.name || !entry.scriptKind) return;
        const kind = current.objectKind as ObjectKind;
        void handleScriptAction(
          current.conn,
          current.database,
          current.schema,
          current.name,
          kind,
          entry.scriptKind,
        );
        return;
      }
      case 'copyName':
        if (!current.name) return;
        void copyObjectName(current.schema, current.name);
        return;
      case 'refresh':
        if (current.objectKind === 'database') {
          void handleRefreshDatabase(current.conn.id, current.database);
        } else if (current.objectKind === 'schema' && current.schema) {
          const sc = current.schema;
          void handleRefreshSchema(current.conn.id, current.database, sc, {
            refreshTables: true,
            refreshViews: Boolean(
              expandedRef.current[`folder:views:${current.conn.id}:${current.database}:${sc}`],
            ),
            refreshRoutines: Boolean(
              expandedRef.current[`folder:routines:${current.conn.id}:${current.database}:${sc}`],
            ),
          });
        } else if (current.objectKind === 'tablesFolder' && current.schema) {
          void handleRefreshSchema(current.conn.id, current.database, current.schema, {
            refreshTables: true,
          });
        } else if (current.objectKind === 'viewsFolder' && current.schema) {
          void handleRefreshSchema(current.conn.id, current.database, current.schema, {
            refreshViews: true,
          });
        } else if (current.objectKind === 'routinesFolder' && current.schema) {
          void handleRefreshSchema(current.conn.id, current.database, current.schema, {
            refreshRoutines: true,
          });
        } else if (current.objectKind === 'table' && current.schema && current.name) {
          void loadTableDetail(current.conn.id, current.database, current.schema, current.name);
        }
        return;
      default:
        return;
    }
  };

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
                                          onContextMenu={(e) => {
                                            e.preventDefault();
                                            setCtxMenu({
                                              x: e.clientX,
                                              y: e.clientY,
                                              conn,
                                              database: db.name,
                                              schema: sc.name,
                                              objectKind: 'viewsFolder',
                                            });
                                          }}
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
                                          onContextMenu={(e) => {
                                            e.preventDefault();
                                            setCtxMenu({
                                              x: e.clientX,
                                              y: e.clientY,
                                              conn,
                                              database: db.name,
                                              schema: sc.name,
                                              objectKind: 'routinesFolder',
                                            });
                                          }}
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
      {ctxMenu && (
        <ExplorerContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          context={{
            nodeKind: ctxMenu.objectKind,
            connectionId: ctxMenu.conn.id,
            database: ctxMenu.database,
            schema: ctxMenu.schema,
            name: ctxMenu.name,
            dbInfo: ctxMenu.dbInfo,
            capabilities: capabilitiesByConn[ctxMenu.conn.id],
          }}
          t={t}
          onAction={handleContextMenuAction}
        />
      )}

      {/* Copy Name Toast */}
      {copiedToast && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none fixed bottom-8 left-1/2 z-[70] flex -translate-x-1/2 items-center gap-2 rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--text)] shadow-lg"
        >
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--run)]" />
          <span className="font-mono">{copiedToast}</span>
        </div>
      )}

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
