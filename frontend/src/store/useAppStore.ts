import { create } from 'zustand';
import packageJson from '../../package.json';
import { apiClient, bootstrapRuntime, clearSessionToken, setSessionToken } from '../api/client';
import type { Locale } from '../i18n';
import type {
  ConnectionCapabilities,
  ConnectionRequest,
  ConnectionSummary,
  DatabaseInfo,
  ExplainResult,
  PresetImportMode,
  PresetServer,
  PresetServerInput,
  PresetsResponse,
  QueryResult,
  RoutineInfo,
  RuntimeMode,
  SchemaInfo,
  SessionInfo,
  TableDefinition,
  TableInfo,
  TableSpec,
  ViewInfo,
  WorkspaceTab,
} from '../types/api';
import {
  type DataTransferModalState,
  type DataTransferModalTab,
  type OpenDataTransferModalParams,
} from '../utils/objectExplorerMenu';
import { ensureUniquePresetId, mergeBrowserPresets } from '../utils/presetsTransfer';
import { doesSchemaChangeAffectTable } from '../utils/sqlHelpers';
import { cloneTableSpec, createEmptyTableSpec } from '../utils/tableSpec';
import {
  clearUserPresetsOnEndSession,
  hasPersistedUserPresets,
  loadUserPresets,
  migrateUserPresetsStorage,
  saveUserPresets,
} from '../utils/userPresetsStorage';
import {
  closeAllTabs,
  closeOtherTabs,
  closeTabById,
  formatConnectionDisplay,
  handleTabsOnDisconnect,
  hasDataPendingChanges,
  openOrFocusDataTab,
  openOrFocusDesignerTab,
  openOrFocusErdTab,
  transitionDesignerTabToEdit,
  type DataGridPendingChanges,
  type DataGridTab,
  type DesignerSubTab,
  type DesignerTab,
  type DesignerTabMode,
  type ErdTab,
  type ErdViewport,
} from '../utils/workspaceTabs';

export type {
  DataGridPendingChanges,
  DataGridTab,
  DataTransferModalState,
  DataTransferModalTab,
  DesignerSubTab,
  DesignerTab,
  DesignerTabMode,
  ErdTab,
  ErdViewport,
  OpenDataTransferModalParams,
};

export type Theme = 'dark' | 'light';

const STORAGE_THEME_KEY = 'sf_theme';
const STORAGE_LOCALE_KEY = 'sf_locale';
const STORAGE_RECENT_KEY = 'sf_last_connection_meta';

function readInitialTheme(): Theme {
  try {
    const saved = localStorage.getItem(STORAGE_THEME_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // ignore storage errors
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    try {
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    } catch {
      // ignore matchMedia errors
    }
  }
  return 'dark';
}

function readInitialLocale(): Locale {
  try {
    const saved = localStorage.getItem(STORAGE_LOCALE_KEY);
    if (saved === 'ru' || saved === 'en') return saved;
  } catch {
    // ignore storage errors
  }
  return 'ru';
}

function applyThemeClass(theme: Theme): void {
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }
}

export interface LastConnectionHint {
  presetId?: string;
  engine?: string;
  host?: string;
  port?: number;
  database?: string;
  username?: string;
}

export function loadLastConnectionHint(): LastConnectionHint | null {
  try {
    const raw = localStorage.getItem(STORAGE_RECENT_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as LastConnectionHint;
  } catch {
    return null;
  }
}

export interface SqlErrorState {
  message: string;
  code?: string;
  dbCode?: string;
  detail?: string;
  hint?: string;
  line?: number;
  column?: number;
}

export interface SqlTab {
  id: string;
  title: string;
  connectionId: string;
  connectionLabel?: string;
  connectionAddress?: string;
  database: string;
  sql: string;
  fileName?: string;
  savedContent?: string;
  isDirty?: boolean;
  disconnected?: boolean;
  running: boolean;
  activeQueryId: string | null;
  result: QueryResult | null;
  activeResultSetIndex: number;
  error: SqlErrorState | null;
  explain: ExplainResult | null;
  explainLoading: boolean;
  bottomTab: 'results' | 'messages' | 'plan';
  autoRunCounter: number;
}

export interface QueryHistoryItem {
  id: string;
  timestamp: string;
  connectionId: string;
  database: string;
  sql: string;
  status: 'ok' | 'error' | 'cancelled';
  durationMs: number;
  rowCount: number;
  errorMessage?: string;
}

const CLOSED_DATA_TRANSFER_MODAL: DataTransferModalState = {
  isOpen: false,
  initialTab: 'export',
  refreshToken: 0,
};

export interface AdminTarget {
  connectionId: string;
  database?: string;
  subTab: 'databases' | 'roles' | 'activity';
  modal?: 'createDb' | 'dropDb';
  targetDb?: string;
  refreshToken: number;
}

export interface SchemaChangeEvent {
  connectionId: string;
  database: string;
  schemas: string[];
  refreshDatabase?: boolean;
  includeSchemas?: boolean;
  includeTables?: boolean;
  includeViews?: boolean;
  includeRoutines?: boolean;
  /** True when DDL might affect arbitrary tables even if not parsed explicitly. */
  broadTableChange?: boolean;
  affectedTables?: Array<{ schema?: string; name: string }>;
  revision: number;
  timestamp: number;
}

export interface ConnectionMetadataCache {
  databases?: DatabaseInfo[];
  schemasByDb: Record<string, SchemaInfo[]>;
  tablesByDbSchema: Record<string, TableInfo[]>;
  viewsByDbSchema: Record<string, ViewInfo[]>;
  routinesByDbSchema: Record<string, RoutineInfo[]>;
  tableDetailsByKey: Record<string, TableDefinition>;
}

function emptyMetaCache(): ConnectionMetadataCache {
  return {
    schemasByDb: {},
    tablesByDbSchema: {},
    viewsByDbSchema: {},
    routinesByDbSchema: {},
    tableDetailsByKey: {},
  };
}

export function dbSchemaKey(database: string, schema: string): string {
  return `${database}::${schema}`;
}

export function tableDetailKey(database: string, schema: string, table: string): string {
  return `${database}::${schema}::${table}`;
}

export function canAccessAdminPanel(caps?: ConnectionCapabilities | null): boolean {
  return Boolean(caps && (caps.isAdmin || caps.canManageRoles || caps.canViewActivity));
}

function makeDefaultSql(conn: ConnectionSummary): string {
  return conn.engine === 'mssql'
    ? 'SELECT 1 AS status, DB_NAME() AS current_db, SUSER_SNAME() AS current_user;'
    : 'SELECT 1 AS status, current_database() AS current_db, current_user AS current_user;';
}

function makeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

let tabSequence = 1;

function createSqlTabObj(
  conn: ConnectionSummary,
  opts?: {
    title?: string;
    database?: string;
    sql?: string;
    autoRun?: boolean;
    fileName?: string;
    savedContent?: string;
  },
): SqlTab {
  const num = tabSequence++;
  const initialSql = opts?.sql ?? makeDefaultSql(conn);
  const baseline = opts?.savedContent ?? initialSql;
  const connInfo = formatConnectionDisplay(conn);
  return {
    id: makeId(),
    title: opts?.title ?? opts?.fileName ?? `SQL #${num}`,
    connectionId: conn.id,
    connectionLabel: connInfo.connectionLabel,
    connectionAddress: connInfo.connectionAddress,
    database: opts?.database ?? conn.database,
    sql: initialSql,
    fileName: opts?.fileName,
    savedContent: baseline,
    isDirty: initialSql !== baseline,
    disconnected: false,
    running: false,
    activeQueryId: null,
    result: null,
    activeResultSetIndex: 0,
    error: null,
    explain: null,
    explainLoading: false,
    bottomTab: 'results',
    autoRunCounter: opts?.autoRun ? 1 : 0,
  };
}

interface AppState {
  bootstrapped: boolean;
  bootstrapError: string | null;
  mode: RuntimeMode;
  version: string;
  theme: Theme;
  locale: Locale;
  doNotSaveOnThisPc: boolean;

  presets: PresetsResponse;
  browserPresets: PresetServer[];
  session: SessionInfo | null;
  connections: ConnectionSummary[];
  activeConnectionId: string | null;
  activeTab: WorkspaceTab;
  sidebarCollapsed: boolean;
  showNewConnectionModal: boolean;
  loggingOut: boolean;

  // Stage 2: SQL IDE
  sqlTabs: SqlTab[];
  activeSqlTabId: string | null;
  queryHistory: QueryHistoryItem[];

  // Multi-tab Data Grid
  dataTabs: DataGridTab[];
  activeDataTabId: string | null;

  // Multi-tab Table Designer & ERD
  designerTabs: DesignerTab[];
  activeDesignerTabId: string | null;
  erdTabs: ErdTab[];
  activeErdTabId: string | null;
  metadataRefreshToken: number;
  schemaRevision: number;
  lastSchemaChange: SchemaChangeEvent | null;

  // Stage 4: Data Transfer modal & Administration
  dataTransferModal: DataTransferModalState;
  adminTarget: AdminTarget | null;
  databasesRefreshToken: number;
  databasesRefreshConnId: string | null;
  capabilitiesByConn: Record<string, ConnectionCapabilities>;
  databasesByConnection: Record<string, DatabaseInfo[]>;

  // Stage 2: Metadata cache (shared between Object Explorer & Monaco Autocomplete)
  metadata: Record<string, ConnectionMetadataCache>;

  bootstrap: () => Promise<void>;
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
  setLocale: (locale: Locale) => void;
  toggleLocale: () => void;
  setDoNotSaveOnThisPc: (value: boolean) => void;
  setActiveConnectionId: (id: string | null) => void;
  setActiveTab: (tab: WorkspaceTab) => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
  setShowNewConnectionModal: (show: boolean) => void;
  connect: (req: ConnectionRequest) => Promise<void>;
  disconnect: (id: string) => Promise<void>;
  endSession: () => Promise<void>;

  // Server presets management (Desktop -> presets.json, Web -> localStorage/sessionStorage)
  addServerPreset: (input: PresetServerInput) => Promise<PresetServer>;
  updateServerPreset: (id: string, input: PresetServerInput) => Promise<PresetServer>;
  deleteServerPreset: (id: string) => Promise<void>;
  importServerPresets: (
    servers: PresetServerInput[],
    importMode: PresetImportMode,
  ) => Promise<{ added: number; updated: number; skipped: number }>;

  // SQL IDE actions
  openSqlTab: (opts?: {
    connectionId?: string;
    database?: string;
    title?: string;
    sql?: string;
    autoRun?: boolean;
    fileName?: string;
    savedContent?: string;
  }) => string | null;
  closeSqlTab: (tabId: string) => void;
  closeOtherSqlTabs: (tabId: string) => void;
  closeAllSqlTabs: () => void;
  setActiveSqlTabId: (tabId: string) => void;
  updateSqlTab: (tabId: string, patch: Partial<SqlTab>) => void;
  renameSqlTab: (tabId: string, title: string) => void;
  addQueryHistory: (item: Omit<QueryHistoryItem, 'id' | 'timestamp'>) => void;
  clearQueryHistory: () => void;

  // Data Grid tab actions
  openTableInDataGrid: (target: {
    connectionId: string;
    database: string;
    schema: string;
    table: string;
  }) => void;
  setActiveDataTabId: (tabId: string) => void;
  updateDataTab: (tabId: string, patch: Partial<DataGridTab>) => void;
  closeDataTab: (tabId: string) => void;
  closeOtherDataTabs: (tabId: string) => void;
  closeAllDataTabs: () => void;

  // Table Designer tab actions
  openTableDesigner: (target: {
    connectionId: string;
    database: string;
    schema: string;
    table?: string;
    isNew: boolean;
  }) => void;
  openNewDesignerTab: (opts?: {
    connectionId?: string;
    database?: string;
    schema?: string;
  }) => string | null;
  setActiveDesignerTabId: (tabId: string) => void;
  updateDesignerTab: (tabId: string, patch: Partial<DesignerTab>) => void;
  transitionDesignerTab: (tabId: string, savedSpec: TableSpec) => void;
  closeDesignerTab: (tabId: string) => void;
  closeOtherDesignerTabs: (tabId: string) => void;
  closeAllDesignerTabs: () => void;

  // ERD tab actions
  openErdDiagram: (target: {
    connectionId: string;
    database: string;
    schema: string;
    focusTable?: string;
  }) => void;
  openBlankErdTab: (opts?: {
    connectionId?: string;
    database?: string;
    schema?: string;
  }) => string | null;
  setActiveErdTabId: (tabId: string) => void;
  updateErdTab: (tabId: string, patch: Partial<ErdTab>) => void;
  closeErdTab: (tabId: string) => void;
  closeOtherErdTabs: (tabId: string) => void;
  closeAllErdTabs: () => void;

  notifySchemaChanged: (change: {
    connectionId: string;
    database: string;
    schemas?: string[];
    refreshDatabase?: boolean;
    includeSchemas?: boolean;
    includeTables?: boolean;
    includeViews?: boolean;
    includeRoutines?: boolean;
    broadTableChange?: boolean;
    affectedTables?: Array<{ schema?: string; name: string }>;
  }) => void;

  // Stage 4: Data Transfer modal & Administration actions
  openDataTransferModal: (params?: OpenDataTransferModalParams) => void;
  closeDataTransferModal: () => void;
  openAdmin: (target: Omit<AdminTarget, 'refreshToken'>) => void;
  notifyDatabasesChanged: (connId: string) => void;
  refreshDatabases: (connId: string) => Promise<DatabaseInfo[] | null>;
  refreshCapabilities: (connId: string) => Promise<ConnectionCapabilities | null>;
  loadCapabilities: (connId: string) => Promise<ConnectionCapabilities | null>;

  // Metadata cache actions
  setDatabasesCache: (connId: string, databases: DatabaseInfo[]) => void;
  setSchemasCache: (connId: string, database: string, schemas: SchemaInfo[]) => void;
  setTablesCache: (connId: string, database: string, schema: string, tables: TableInfo[]) => void;
  setViewsCache: (connId: string, database: string, schema: string, views: ViewInfo[]) => void;
  setRoutinesCache: (
    connId: string,
    database: string,
    schema: string,
    routines: RoutineInfo[],
  ) => void;
  setTableDetailCache: (
    connId: string,
    database: string,
    schema: string,
    table: string,
    def: TableDefinition,
  ) => void;
  updateConnectionMetadata: (
    connId: string,
    updater: (prev: ConnectionMetadataCache) => ConnectionMetadataCache,
  ) => void;
  clearConnectionMetadata: (connId: string) => void;
}

const initialTheme = readInitialTheme();
applyThemeClass(initialTheme);

export const useAppStore = create<AppState>((set, get) => ({
  bootstrapped: false,
  bootstrapError: null,
  mode: 'web',
  version: packageJson.version,
  theme: initialTheme,
  locale: readInitialLocale(),
  doNotSaveOnThisPc: !hasPersistedUserPresets(),

  presets: {
    lockCustomHosts: false,
    servers: [],
    allowlistActive: false,
    canManageServerPresets: false,
  },
  browserPresets: [],
  session: null,
  connections: [],
  activeConnectionId: null,
  activeTab: 'sql',
  sidebarCollapsed: false,
  showNewConnectionModal: false,
  loggingOut: false,

  sqlTabs: [],
  activeSqlTabId: null,
  queryHistory: [],
  dataTabs: [],
  activeDataTabId: null,
  designerTabs: [],
  activeDesignerTabId: null,
  erdTabs: [],
  activeErdTabId: null,
  metadataRefreshToken: 0,
  schemaRevision: 0,
  lastSchemaChange: null,
  dataTransferModal: CLOSED_DATA_TRANSFER_MODAL,
  adminTarget: null,
  databasesRefreshToken: 0,
  databasesRefreshConnId: null,
  capabilitiesByConn: {},
  databasesByConnection: {},
  metadata: {},

  bootstrap: async () => {
    try {
      const mode = await bootstrapRuntime();
      const [health, presets, session, conns] = await Promise.all([
        apiClient.fetchHealth(),
        apiClient.fetchPresets(),
        apiClient.fetchSession(),
        apiClient.listConnections(),
      ]);

      const firstConn = conns.connections[0] ?? null;
      const initialTabs = firstConn ? [createSqlTabObj(firstConn)] : [];
      const loadedBrowserPresets =
        mode === 'web' && !presets.lockCustomHosts
          ? loadUserPresets(get().doNotSaveOnThisPc)
          : [];
      set({
        bootstrapped: true,
        bootstrapError: null,
        mode,
        version: health.version,
        presets,
        browserPresets: loadedBrowserPresets,
        session,
        connections: conns.connections,
        activeConnectionId: firstConn?.id ?? null,
        sqlTabs: initialTabs,
        activeSqlTabId: initialTabs[0]?.id ?? null,
      });

      // Fetch capabilities & databases for all restored connections in parallel
      if (conns.connections.length > 0) {
        await Promise.all(
          conns.connections.flatMap((c) => [
            get().loadCapabilities(c.id),
            get().refreshDatabases(c.id),
          ]),
        );
      }
    } catch (err) {
      set({
        bootstrapped: true,
        bootstrapError: err instanceof Error ? err.message : 'Failed to initialize SchemaForge',
      });
    }
  },

  setTheme: (theme) => {
    applyThemeClass(theme);
    try {
      localStorage.setItem(STORAGE_THEME_KEY, theme);
    } catch {
      // ignore
    }
    set({ theme });
  },

  toggleTheme: () => {
    get().setTheme(get().theme === 'dark' ? 'light' : 'dark');
  },

  setLocale: (locale) => {
    try {
      localStorage.setItem(STORAGE_LOCALE_KEY, locale);
    } catch {
      // ignore
    }
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale;
    }
    set({ locale });
  },

  toggleLocale: () => {
    get().setLocale(get().locale === 'ru' ? 'en' : 'ru');
  },

  setDoNotSaveOnThisPc: (value) => {
    if (value) {
      try {
        localStorage.removeItem(STORAGE_RECENT_KEY);
      } catch {
        // ignore
      }
    }
    const migrated =
      get().mode === 'web' && !get().presets.lockCustomHosts
        ? migrateUserPresetsStorage(value)
        : get().browserPresets;
    set({ doNotSaveOnThisPc: value, browserPresets: migrated });
  },

  setActiveConnectionId: (id) => {
    set((state) => {
      const caps = id ? state.capabilitiesByConn[id] : undefined;
      const nextTab =
        state.activeTab === 'admin' && !canAccessAdminPanel(caps) ? 'sql' : state.activeTab;
      return { activeConnectionId: id, activeTab: nextTab };
    });
    if (id && !get().capabilitiesByConn[id]) {
      void get().loadCapabilities(id);
    }
  },

  setActiveTab: (tab) => {
    if (tab === 'admin') {
      const state = get();
      const connId = state.activeConnectionId ?? state.connections[0]?.id ?? null;
      const caps = connId ? state.capabilitiesByConn[connId] : undefined;
      if (!canAccessAdminPanel(caps)) {
        set({ activeTab: 'sql' });
        return;
      }
    }
    set({ activeTab: tab });
  },

  setSidebarCollapsed: (collapsed) => set({ sidebarCollapsed: collapsed }),

  setShowNewConnectionModal: (show) => set({ showNewConnectionModal: show }),

  connect: async (req) => {
    const res = await apiClient.createConnection(req);
    if (res.sessionToken) {
      setSessionToken(res.sessionToken);
    }

    // Never persist passwords under any circumstance.
    if (get().doNotSaveOnThisPc) {
      try {
        localStorage.removeItem(STORAGE_RECENT_KEY);
      } catch {
        // ignore
      }
    } else {
      try {
        const hint: LastConnectionHint = {
          presetId: req.presetId,
          engine: req.engine ?? res.connection.engine,
          host: req.host ?? res.connection.host,
          port: req.port ?? res.connection.port,
          database: req.database || res.connection.database,
          username: req.username || res.connection.username,
        };
        localStorage.setItem(STORAGE_RECENT_KEY, JSON.stringify(hint));
      } catch {
        // ignore
      }
    }

    const [session, caps, dbsRes] = await Promise.all([
      apiClient.fetchSession().catch(() => null),
      apiClient.getCapabilities(res.connection.id).catch(() => null),
      apiClient.listDatabases(res.connection.id).catch(() => null),
    ]);
    set((state) => {
      const newTab = createSqlTabObj(res.connection);
      const nextTabs = [...state.sqlTabs, newTab];
      const nextCaps = caps
        ? { ...state.capabilitiesByConn, [res.connection.id]: caps }
        : state.capabilitiesByConn;
      const nextDbsByConn = dbsRes
        ? { ...state.databasesByConnection, [res.connection.id]: dbsRes.databases }
        : state.databasesByConnection;
      const prevMeta = state.metadata[res.connection.id] ?? emptyMetaCache();
      const nextMetadata = dbsRes
        ? {
            ...state.metadata,
            [res.connection.id]: { ...prevMeta, databases: dbsRes.databases },
          }
        : state.metadata;
      const nextActiveTab =
        state.activeTab === 'admin' && !canAccessAdminPanel(caps) ? 'sql' : state.activeTab;
      return {
        connections: [...state.connections, res.connection],
        activeConnectionId: res.connection.id,
        activeTab: nextActiveTab,
        showNewConnectionModal: false,
        session,
        capabilitiesByConn: nextCaps,
        databasesByConnection: nextDbsByConn,
        metadata: nextMetadata,
        sqlTabs: nextTabs,
        activeSqlTabId: newTab.id,
      };
    });
  },

  disconnect: async (id) => {
    await apiClient.deleteConnection(id);
    const remaining = get().connections.filter((c) => c.id !== id);
    const nextActive =
      get().activeConnectionId === id
        ? remaining.length > 0
          ? remaining[0].id
          : null
        : get().activeConnectionId;

    const session = await apiClient.fetchSession().catch(() => null);
    set((state) => {
      const sqlAfter = handleTabsOnDisconnect(
        state.sqlTabs.map((t) => ({
          ...t,
          isDirty: Boolean(t.isDirty && t.sql.trim().length > 0),
        })),
        state.activeSqlTabId,
        id,
      );
      const dataAfter = handleTabsOnDisconnect(state.dataTabs, state.activeDataTabId, id);
      const designerAfter = handleTabsOnDisconnect(
        state.designerTabs,
        state.activeDesignerTabId,
        id,
      );
      const erdAfter = handleTabsOnDisconnect(state.erdTabs, state.activeErdTabId, id);

      const nextMetadata = { ...state.metadata };
      delete nextMetadata[id];
      const nextDbsByConn = { ...state.databasesByConnection };
      delete nextDbsByConn[id];
      const nextCaps = { ...state.capabilitiesByConn };
      delete nextCaps[id];
      const nextActiveCaps = nextActive ? nextCaps[nextActive] : undefined;
      const nextActiveTab =
        state.activeTab === 'admin' && !canAccessAdminPanel(nextActiveCaps)
          ? 'sql'
          : state.activeTab;
      const nextDataTransferModal =
        state.dataTransferModal.isOpen && state.dataTransferModal.connectionId === id
          ? CLOSED_DATA_TRANSFER_MODAL
          : state.dataTransferModal;
      const nextAdminTarget =
        state.adminTarget?.connectionId === id ? null : state.adminTarget;
      return {
        connections: remaining,
        activeConnectionId: nextActive,
        activeTab: nextActiveTab,
        session,
        capabilitiesByConn: nextCaps,
        databasesByConnection: nextDbsByConn,
        sqlTabs: sqlAfter.tabs,
        activeSqlTabId: sqlAfter.activeTabId,
        dataTabs: dataAfter.tabs,
        activeDataTabId: dataAfter.activeTabId,
        designerTabs: designerAfter.tabs,
        activeDesignerTabId: designerAfter.activeTabId,
        erdTabs: erdAfter.tabs,
        activeErdTabId: erdAfter.activeTabId,
        metadata: nextMetadata,
        dataTransferModal: nextDataTransferModal,
        adminTarget: nextAdminTarget,
      };
    });
  },

  endSession: async () => {
    set({ loggingOut: true });
    try {
      await apiClient.logoutSession();
    } catch {
      // Proceed with local cleanup even if backend request already expired.
    } finally {
      clearSessionToken();
      const noPersist = get().doNotSaveOnThisPc;
      let remainingBrowserPresets = get().browserPresets;
      try {
        sessionStorage.clear();
        if (noPersist) {
          localStorage.removeItem(STORAGE_RECENT_KEY);
        }
        remainingBrowserPresets = clearUserPresetsOnEndSession(noPersist);
      } catch {
        // ignore
      }
      set({
        connections: [],
        activeConnectionId: null,
        browserPresets:
          get().mode === 'web' && !get().presets.lockCustomHosts ? remainingBrowserPresets : [],
        session: {
          active: false,
          connectionCount: 0,
          ttlSeconds: get().session?.ttlSeconds ?? 3600,
        },
        showNewConnectionModal: false,
        loggingOut: false,
        activeTab: 'sql',
        sqlTabs: [],
        activeSqlTabId: null,
        queryHistory: [],
        dataTabs: [],
        activeDataTabId: null,
        designerTabs: [],
        activeDesignerTabId: null,
        erdTabs: [],
        activeErdTabId: null,
        dataTransferModal: CLOSED_DATA_TRANSFER_MODAL,
        adminTarget: null,
        databasesRefreshToken: 0,
        databasesRefreshConnId: null,
        capabilitiesByConn: {},
        databasesByConnection: {},
        metadataRefreshToken: 0,
        schemaRevision: 0,
        lastSchemaChange: null,
        metadata: {},
      });
    }
  },

  addServerPreset: async (input) => {
    const state = get();
    if (state.presets.lockCustomHosts) {
      throw new Error('Custom hosts are locked by administrator configuration');
    }

    if (state.mode === 'desktop' && state.presets.canManageServerPresets) {
      const res = await apiClient.createPresetServer(input);
      set({ presets: res.presets });
      return res.server;
    }

    const taken = new Set<string>([
      ...state.presets.servers.map((s) => s.id),
      ...state.browserPresets.map((s) => s.id),
    ]);
    const id = ensureUniquePresetId(input.id, input.name, input.engine, input.host, taken);
    const created: PresetServer = {
      id,
      name: input.name.trim(),
      engine: input.engine,
      host: input.host.trim(),
      port: input.port,
      defaultDatabase: input.defaultDatabase?.trim() || undefined,
      defaultUsername: input.defaultUsername?.trim() || undefined,
      trustServerCertificate: input.trustServerCertificate,
      sslMode: input.sslMode,
      mssqlAuth: input.mssqlAuth,
      editable: true,
      source: 'user',
      isBrowserLocal: true,
    };
    const next = [...state.browserPresets, created];
    saveUserPresets(next, state.doNotSaveOnThisPc);
    set({ browserPresets: next });
    return created;
  },

  updateServerPreset: async (id, input) => {
    const state = get();
    if (state.presets.lockCustomHosts) {
      throw new Error('Custom hosts are locked by administrator configuration');
    }

    if (state.mode === 'desktop' && state.presets.canManageServerPresets) {
      const res = await apiClient.updatePresetServer(id, input);
      set({ presets: res.presets });
      return res.server;
    }

    let updated: PresetServer | null = null;
    const next = state.browserPresets.map((s) => {
      if (s.id !== id) return s;
      updated = {
        ...s,
        name: input.name.trim(),
        engine: input.engine,
        host: input.host.trim(),
        port: input.port,
        defaultDatabase: input.defaultDatabase?.trim() || undefined,
        defaultUsername: input.defaultUsername?.trim() || undefined,
        trustServerCertificate: input.trustServerCertificate,
        sslMode: input.sslMode,
        mssqlAuth: input.mssqlAuth,
        editable: true,
        source: 'user',
        isBrowserLocal: true,
      };
      return updated;
    });
    if (!updated) {
      throw new Error(`Server preset '${id}' not found`);
    }
    saveUserPresets(next, state.doNotSaveOnThisPc);
    set({ browserPresets: next });
    return updated;
  },

  deleteServerPreset: async (id) => {
    const state = get();
    if (state.presets.lockCustomHosts) {
      throw new Error('Custom hosts are locked by administrator configuration');
    }

    if (state.mode === 'desktop' && state.presets.canManageServerPresets) {
      const res = await apiClient.deletePresetServer(id);
      set({ presets: res.presets });
      return;
    }

    const next = state.browserPresets.filter((s) => s.id !== id);
    saveUserPresets(next, state.doNotSaveOnThisPc);
    set({ browserPresets: next });
  },

  importServerPresets: async (servers, importMode) => {
    const state = get();
    if (state.presets.lockCustomHosts) {
      throw new Error('Custom hosts are locked by administrator configuration');
    }

    if (state.mode === 'desktop' && state.presets.canManageServerPresets) {
      const res = await apiClient.importPresetServers({ mode: importMode, servers });
      set({ presets: res.presets });
      return { added: res.added, updated: res.updated, skipped: res.skipped };
    }

    const systemIds = new Set(state.presets.servers.map((s) => s.id));
    const merged = mergeBrowserPresets(state.browserPresets, systemIds, servers, importMode);
    saveUserPresets(merged.servers, state.doNotSaveOnThisPc);
    set({ browserPresets: merged.servers });
    return { added: merged.added, updated: merged.updated, skipped: merged.skipped };
  },

  openSqlTab: (opts) => {
    const state = get();
    const connId = opts?.connectionId ?? state.activeConnectionId ?? state.connections[0]?.id;
    const conn = state.connections.find((c) => c.id === connId);
    if (!conn) return null;

    const tab = createSqlTabObj(conn, opts);
    set((s) => ({
      sqlTabs: [...s.sqlTabs, tab],
      activeSqlTabId: tab.id,
      activeConnectionId: conn.id,
      activeTab: 'sql',
    }));
    return tab.id;
  },

  closeSqlTab: (tabId) => {
    set((state) => {
      const idx = state.sqlTabs.findIndex((t) => t.id === tabId);
      if (idx === -1) return state;
      const nextTabs = state.sqlTabs.filter((t) => t.id !== tabId);
      let nextActive = state.activeSqlTabId;
      if (state.activeSqlTabId === tabId) {
        const fallback = nextTabs[idx] ?? nextTabs[idx - 1] ?? null;
        nextActive = fallback?.id ?? null;
      }
      return { sqlTabs: nextTabs, activeSqlTabId: nextActive };
    });
  },

  closeOtherSqlTabs: (tabId) => {
    set((state) => {
      const kept = state.sqlTabs.find((t) => t.id === tabId);
      if (!kept) return state;
      return { sqlTabs: [kept], activeSqlTabId: kept.id };
    });
  },

  closeAllSqlTabs: () => {
    set({ sqlTabs: [], activeSqlTabId: null });
  },

  setActiveSqlTabId: (tabId) => set({ activeSqlTabId: tabId }),

  updateSqlTab: (tabId, patch) => {
    set((state) => ({
      sqlTabs: state.sqlTabs.map((t) => {
        if (t.id !== tabId) return t;
        const next = { ...t, ...patch };
        if ('sql' in patch || 'savedContent' in patch) {
          const baseline = next.savedContent ?? '';
          next.isDirty = next.sql !== baseline;
        }
        if ('connectionId' in patch && patch.connectionId) {
          const bound = state.connections.find((c) => c.id === patch.connectionId);
          if (bound) {
            const info = formatConnectionDisplay(bound);
            next.connectionLabel = info.connectionLabel;
            next.connectionAddress = info.connectionAddress;
            next.disconnected = false;
          }
        }
        return next;
      }),
    }));
  },

  renameSqlTab: (tabId, title) => {
    const trimmed = title.trim();
    if (!trimmed) return;
    set((state) => ({
      sqlTabs: state.sqlTabs.map((t) => (t.id === tabId ? { ...t, title: trimmed } : t)),
    }));
  },

  addQueryHistory: (item) => {
    const entry: QueryHistoryItem = {
      ...item,
      id: makeId(),
      timestamp: new Date().toLocaleTimeString(),
    };
    set((state) => ({
      queryHistory: [entry, ...state.queryHistory].slice(0, 100),
    }));
  },

  clearQueryHistory: () => set({ queryHistory: [] }),

  openTableInDataGrid: (target) => {
    set((state) => {
      const conn = state.connections.find((c) => c.id === target.connectionId);
      const res = openOrFocusDataTab(
        state.dataTabs,
        {
          ...target,
          schemaRevision: state.schemaRevision,
          connInfo: formatConnectionDisplay(conn),
        },
        makeId,
      );
      return {
        dataTabs: res.tabs,
        activeDataTabId: res.activeTabId,
        activeConnectionId: target.connectionId,
        activeTab: 'data',
      };
    });
  },

  setActiveDataTabId: (tabId) => set({ activeDataTabId: tabId }),

  updateDataTab: (tabId, patch) => {
    set((state) => ({
      dataTabs: state.dataTabs.map((t) => {
        if (t.id !== tabId) return t;
        const next: DataGridTab = { ...t, ...patch };
        if ('pendingChanges' in patch && patch.pendingChanges) {
          next.isDirty = hasDataPendingChanges(patch.pendingChanges);
        }
        return next;
      }),
    }));
  },

  closeDataTab: (tabId) => {
    set((state) => {
      const res = closeTabById(state.dataTabs, state.activeDataTabId, tabId);
      return { dataTabs: res.tabs, activeDataTabId: res.activeTabId };
    });
  },

  closeOtherDataTabs: (tabId) => {
    set((state) => {
      const res = closeOtherTabs(state.dataTabs, state.activeDataTabId, tabId);
      return { dataTabs: res.tabs, activeDataTabId: res.activeTabId };
    });
  },

  closeAllDataTabs: () => {
    const res = closeAllTabs<DataGridTab>();
    set({ dataTabs: res.tabs, activeDataTabId: res.activeTabId });
  },

  openTableDesigner: (target) => {
    set((state) => {
      const conn = state.connections.find((c) => c.id === target.connectionId);
      const engine = conn?.engine ?? 'postgres';
      const mode: DesignerTabMode = target.isNew || !target.table ? 'create' : 'edit';
      const emptySpec = createEmptyTableSpec(
        engine,
        target.schema,
        mode === 'edit' && target.table ? target.table : 'new_table',
      );
      const res = openOrFocusDesignerTab(
        state.designerTabs,
        {
          connectionId: target.connectionId,
          database: target.database,
          schema: target.schema,
          table: target.table,
          mode,
          initialSpec: cloneTableSpec(emptySpec),
          connInfo: formatConnectionDisplay(conn),
        },
        makeId,
      );
      return {
        designerTabs: res.tabs,
        activeDesignerTabId: res.activeTabId,
        activeConnectionId: target.connectionId,
        activeTab: 'designer',
      };
    });
  },

  openNewDesignerTab: (opts) => {
    const state = get();
    const activeTab = state.designerTabs.find((t) => t.id === state.activeDesignerTabId);
    const connId =
      opts?.connectionId ??
      (activeTab && !activeTab.disconnected ? activeTab.connectionId : undefined) ??
      state.activeConnectionId ??
      state.connections[0]?.id;
    const conn = state.connections.find((c) => c.id === connId);
    if (!conn) return null;

    const defaultSchema = conn.engine === 'mssql' ? 'dbo' : 'public';
    const database =
      opts?.database ??
      (activeTab && activeTab.connectionId === conn.id ? activeTab.database : undefined) ??
      conn.database;
    const schema =
      opts?.schema ??
      (activeTab && activeTab.connectionId === conn.id && activeTab.database === database
        ? activeTab.schema
        : undefined) ??
      defaultSchema;

    const emptySpec = createEmptyTableSpec(conn.engine, schema, 'new_table');
    const res = openOrFocusDesignerTab(
      state.designerTabs,
      {
        connectionId: conn.id,
        database,
        schema,
        mode: 'create',
        initialSpec: cloneTableSpec(emptySpec),
        connInfo: formatConnectionDisplay(conn),
      },
      makeId,
    );
    set({
      designerTabs: res.tabs,
      activeDesignerTabId: res.activeTabId,
      activeConnectionId: conn.id,
      activeTab: 'designer',
    });
    return res.tabId;
  },

  setActiveDesignerTabId: (tabId) => set({ activeDesignerTabId: tabId }),

  updateDesignerTab: (tabId, patch) => {
    set((state) => ({
      designerTabs: state.designerTabs.map((t) => (t.id === tabId ? { ...t, ...patch } : t)),
    }));
  },

  transitionDesignerTab: (tabId, savedSpec) => {
    set((state) => ({
      designerTabs: transitionDesignerTabToEdit(state.designerTabs, tabId, cloneTableSpec(savedSpec)),
    }));
  },

  closeDesignerTab: (tabId) => {
    set((state) => {
      const res = closeTabById(state.designerTabs, state.activeDesignerTabId, tabId);
      return { designerTabs: res.tabs, activeDesignerTabId: res.activeTabId };
    });
  },

  closeOtherDesignerTabs: (tabId) => {
    set((state) => {
      const res = closeOtherTabs(state.designerTabs, state.activeDesignerTabId, tabId);
      return { designerTabs: res.tabs, activeDesignerTabId: res.activeTabId };
    });
  },

  closeAllDesignerTabs: () => {
    const res = closeAllTabs<DesignerTab>();
    set({ designerTabs: res.tabs, activeDesignerTabId: res.activeTabId });
  },

  openErdDiagram: (target) => {
    set((state) => {
      const conn = state.connections.find((c) => c.id === target.connectionId);
      const res = openOrFocusErdTab(
        state.erdTabs,
        {
          ...target,
          connInfo: formatConnectionDisplay(conn),
        },
        makeId,
      );
      return {
        erdTabs: res.tabs,
        activeErdTabId: res.activeTabId,
        activeConnectionId: target.connectionId,
        activeTab: 'erd',
      };
    });
  },

  openBlankErdTab: (opts) => {
    const state = get();
    const activeTab = state.erdTabs.find((t) => t.id === state.activeErdTabId);
    const connId =
      opts?.connectionId ??
      (activeTab && !activeTab.disconnected ? activeTab.connectionId : undefined) ??
      state.activeConnectionId ??
      state.connections[0]?.id;
    const conn = state.connections.find((c) => c.id === connId);
    if (!conn) return null;

    const defaultSchema = conn.engine === 'mssql' ? 'dbo' : 'public';
    const database =
      opts?.database ??
      (activeTab && activeTab.connectionId === conn.id ? activeTab.database : undefined) ??
      conn.database;
    const schema =
      opts?.schema ??
      (activeTab && activeTab.connectionId === conn.id && activeTab.database === database
        ? activeTab.schema
        : undefined) ??
      defaultSchema;

    const res = openOrFocusErdTab(
      state.erdTabs,
      {
        connectionId: conn.id,
        database,
        schema,
        isBlank: true,
        connInfo: formatConnectionDisplay(conn),
      },
      makeId,
    );
    set({
      erdTabs: res.tabs,
      activeErdTabId: res.activeTabId,
      activeConnectionId: conn.id,
      activeTab: 'erd',
    });
    return res.tabId;
  },

  setActiveErdTabId: (tabId) => set({ activeErdTabId: tabId }),

  updateErdTab: (tabId, patch) => {
    set((state) => ({
      erdTabs: state.erdTabs.map((t) => (t.id === tabId ? { ...t, ...patch } : t)),
    }));
  },

  closeErdTab: (tabId) => {
    set((state) => {
      const res = closeTabById(state.erdTabs, state.activeErdTabId, tabId);
      return { erdTabs: res.tabs, activeErdTabId: res.activeTabId };
    });
  },

  closeOtherErdTabs: (tabId) => {
    set((state) => {
      const res = closeOtherTabs(state.erdTabs, state.activeErdTabId, tabId);
      return { erdTabs: res.tabs, activeErdTabId: res.activeTabId };
    });
  },

  closeAllErdTabs: () => {
    const res = closeAllTabs<ErdTab>();
    set({ erdTabs: res.tabs, activeErdTabId: res.activeTabId });
  },

  notifySchemaChanged: (change) => {
    set((state) => {
      const nextRev = state.schemaRevision + 1;
      const nextEvent: SchemaChangeEvent = {
        ...change,
        schemas: change.schemas ?? [],
        revision: nextRev,
        timestamp: Date.now(),
      };
      const nextDataTabs = state.dataTabs.map((tab) => {
        if (tab.disconnected || !doesSchemaChangeAffectTable(nextEvent, tab)) {
          return tab;
        }
        if (tab.isDirty) {
          return {
            ...tab,
            schemaOutdated: true,
            lastSeenSchemaRevision: nextRev,
          };
        }
        return {
          ...tab,
          pendingReload: true,
          lastSeenSchemaRevision: nextRev,
        };
      });
      return {
        metadataRefreshToken: state.metadataRefreshToken + 1,
        schemaRevision: nextRev,
        lastSchemaChange: nextEvent,
        dataTabs: nextDataTabs,
      };
    });
  },

  openDataTransferModal: (params) => {
    set((state) => ({
      dataTransferModal: {
        isOpen: true,
        initialTab: params?.initialTab ?? 'export',
        connectionId:
          params?.connectionId ?? state.activeConnectionId ?? state.connections[0]?.id,
        database: params?.database,
        schema: params?.schema,
        table: params?.table,
        exportSourceKind: params?.exportSourceKind,
        sqlQuery: params?.sqlQuery,
        queryName: params?.queryName,
        importTargetMode: params?.importTargetMode,
        refreshToken: Date.now() + Math.random(),
      },
    }));
  },

  closeDataTransferModal: () => {
    set((state) => ({
      dataTransferModal: {
        ...state.dataTransferModal,
        isOpen: false,
      },
    }));
  },

  openAdmin: (target) => {
    const caps = get().capabilitiesByConn[target.connectionId];
    if (!canAccessAdminPanel(caps)) {
      set({ activeConnectionId: target.connectionId, activeTab: 'sql' });
      return;
    }
    set({
      adminTarget: {
        ...target,
        refreshToken: Date.now(),
      },
      activeConnectionId: target.connectionId,
      activeTab: 'admin',
    });
  },

  notifyDatabasesChanged: (connId) => {
    set((state) => ({
      databasesRefreshToken: state.databasesRefreshToken + 1,
      databasesRefreshConnId: connId,
    }));
    void get().refreshDatabases(connId);
    void get().refreshCapabilities(connId);
  },

  refreshDatabases: async (connId) => {
    if (!connId) return null;
    try {
      const res = await apiClient.listDatabases(connId);
      get().setDatabasesCache(connId, res.databases);
      return res.databases;
    } catch {
      return null;
    }
  },

  refreshCapabilities: async (connId) => {
    return get().loadCapabilities(connId);
  },

  loadCapabilities: async (connId) => {
    try {
      const caps = await apiClient.getCapabilities(connId);
      set((state) => {
        const nextCaps = { ...state.capabilitiesByConn, [connId]: caps };
        const isForActive =
          state.activeConnectionId === connId ||
          (!state.activeConnectionId && state.connections[0]?.id === connId);
        const nextTab =
          isForActive && state.activeTab === 'admin' && !canAccessAdminPanel(caps)
            ? 'sql'
            : state.activeTab;
        return {
          capabilitiesByConn: nextCaps,
          activeTab: nextTab,
        };
      });
      return caps;
    } catch {
      return null;
    }
  },

  setDatabasesCache: (connId, databases) => {
    set((state) => {
      const prev = state.metadata[connId] ?? emptyMetaCache();
      return {
        databasesByConnection: {
          ...state.databasesByConnection,
          [connId]: databases,
        },
        metadata: {
          ...state.metadata,
          [connId]: { ...prev, databases },
        },
      };
    });
  },

  setSchemasCache: (connId, database, schemas) => {
    set((state) => {
      const prev = state.metadata[connId] ?? emptyMetaCache();
      return {
        metadata: {
          ...state.metadata,
          [connId]: {
            ...prev,
            schemasByDb: { ...prev.schemasByDb, [database]: schemas },
          },
        },
      };
    });
  },

  setTablesCache: (connId, database, schema, tables) => {
    set((state) => {
      const prev = state.metadata[connId] ?? emptyMetaCache();
      const key = dbSchemaKey(database, schema);
      return {
        metadata: {
          ...state.metadata,
          [connId]: {
            ...prev,
            tablesByDbSchema: { ...prev.tablesByDbSchema, [key]: tables },
          },
        },
      };
    });
  },

  setViewsCache: (connId, database, schema, views) => {
    set((state) => {
      const prev = state.metadata[connId] ?? emptyMetaCache();
      const key = dbSchemaKey(database, schema);
      return {
        metadata: {
          ...state.metadata,
          [connId]: {
            ...prev,
            viewsByDbSchema: { ...prev.viewsByDbSchema, [key]: views },
          },
        },
      };
    });
  },

  setRoutinesCache: (connId, database, schema, routines) => {
    set((state) => {
      const prev = state.metadata[connId] ?? emptyMetaCache();
      const key = dbSchemaKey(database, schema);
      return {
        metadata: {
          ...state.metadata,
          [connId]: {
            ...prev,
            routinesByDbSchema: { ...prev.routinesByDbSchema, [key]: routines },
          },
        },
      };
    });
  },

  setTableDetailCache: (connId, database, schema, table, def) => {
    set((state) => {
      const prev = state.metadata[connId] ?? emptyMetaCache();
      const key = tableDetailKey(database, schema, table);
      return {
        metadata: {
          ...state.metadata,
          [connId]: {
            ...prev,
            tableDetailsByKey: { ...prev.tableDetailsByKey, [key]: def },
          },
        },
      };
    });
  },

  updateConnectionMetadata: (connId, updater) => {
    set((state) => {
      const prev = state.metadata[connId] ?? emptyMetaCache();
      const next = updater(prev);
      return {
        databasesByConnection: next.databases
          ? {
              ...state.databasesByConnection,
              [connId]: next.databases,
            }
          : state.databasesByConnection,
        metadata: {
          ...state.metadata,
          [connId]: next,
        },
      };
    });
  },

  clearConnectionMetadata: (connId) => {
    set((state) => {
      const next = { ...state.metadata };
      delete next[connId];
      const nextDbs = { ...state.databasesByConnection };
      delete nextDbs[connId];
      return { metadata: next, databasesByConnection: nextDbs };
    });
  },
}));
