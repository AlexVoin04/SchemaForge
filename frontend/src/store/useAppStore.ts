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
  TableRef,
  TableSpec,
  ViewInfo,
  WorkspaceTab,
} from '../types/api';
import { ensureUniquePresetId, mergeBrowserPresets } from '../utils/presetsTransfer';
import {
  clearUserPresetsOnEndSession,
  hasPersistedUserPresets,
  loadUserPresets,
  migrateUserPresetsStorage,
  saveUserPresets,
} from '../utils/userPresetsStorage';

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
  database: string;
  sql: string;
  fileName?: string;
  savedContent?: string;
  isDirty?: boolean;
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

export interface DataGridTarget {
  connectionId: string;
  database: string;
  schema: string;
  table: string;
  refreshToken: number;
}

export interface TableDesignerTarget {
  connectionId: string;
  database: string;
  schema: string;
  table?: string;
  isNew: boolean;
  refreshToken: number;
}

export interface ErdTarget {
  connectionId: string;
  database: string;
  schema: string;
  focusTable?: string;
  refreshToken: number;
}

export interface TransferTarget {
  connectionId: string;
  database: string;
  subTab: 'export' | 'import' | 'script';
  sourceKind?: 'table' | 'schema' | 'query';
  schema?: string;
  table?: string;
  sql?: string;
  queryName?: string;
  refreshToken: number;
}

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

export interface ErdSavedCanvasState {
  database: string;
  schema: string;
  loadedTables: string[]; // `${schema}.${name}` keys
  originalSpecs: Record<string, TableSpec>;
  workingSpecs: Record<string, TableSpec>;
  droppedTables: TableRef[];
  nodePositions: Record<string, { x: number; y: number }>;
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
  return {
    id: makeId(),
    title: opts?.title ?? opts?.fileName ?? `SQL #${num}`,
    connectionId: conn.id,
    database: opts?.database ?? conn.database,
    sql: initialSql,
    fileName: opts?.fileName,
    savedContent: baseline,
    isDirty: initialSql !== baseline,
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

  // Stage 2: Data Grid
  dataGridTarget: DataGridTarget | null;

  // Stage 3: Table Designer & ERD
  designerTarget: TableDesignerTarget | null;
  erdTarget: ErdTarget | null;
  metadataRefreshToken: number;
  schemaRevision: number;
  lastSchemaChange: SchemaChangeEvent | null;
  erdWorkspaceByConn: Record<string, ErdSavedCanvasState>;

  // Stage 4: Data Transfer & Administration
  transferTarget: TransferTarget | null;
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
  setActiveSqlTabId: (tabId: string) => void;
  updateSqlTab: (tabId: string, patch: Partial<SqlTab>) => void;
  renameSqlTab: (tabId: string, title: string) => void;
  addQueryHistory: (item: Omit<QueryHistoryItem, 'id' | 'timestamp'>) => void;
  clearQueryHistory: () => void;

  // Data Grid actions
  openTableInDataGrid: (target: {
    connectionId: string;
    database: string;
    schema: string;
    table: string;
  }) => void;

  // Stage 3: Table Designer & ERD actions
  openTableDesigner: (target: {
    connectionId: string;
    database: string;
    schema: string;
    table?: string;
    isNew: boolean;
  }) => void;
  openErdDiagram: (target: {
    connectionId: string;
    database: string;
    schema: string;
    focusTable?: string;
  }) => void;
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
  setErdWorkspaceState: (connId: string, state: ErdSavedCanvasState) => void;

  // Stage 4: Data Transfer & Administration actions
  openTransfer: (target: Omit<TransferTarget, 'refreshToken'>) => void;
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
  dataGridTarget: null,
  designerTarget: null,
  erdTarget: null,
  metadataRefreshToken: 0,
  schemaRevision: 0,
  lastSchemaChange: null,
  erdWorkspaceByConn: {},
  transferTarget: null,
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
      const remainingTabs = state.sqlTabs.filter((t) => t.connectionId !== id);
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
      const nextGridTarget =
        state.dataGridTarget?.connectionId === id ? null : state.dataGridTarget;
      const nextDesignerTarget =
        state.designerTarget?.connectionId === id ? null : state.designerTarget;
      const nextErdTarget =
        state.erdTarget?.connectionId === id ? null : state.erdTarget;
      const nextTransferTarget =
        state.transferTarget?.connectionId === id ? null : state.transferTarget;
      const nextAdminTarget =
        state.adminTarget?.connectionId === id ? null : state.adminTarget;
      const nextErdWorkspaces = { ...state.erdWorkspaceByConn };
      delete nextErdWorkspaces[id];
      return {
        connections: remaining,
        activeConnectionId: nextActive,
        activeTab: nextActiveTab,
        session,
        capabilitiesByConn: nextCaps,
        databasesByConnection: nextDbsByConn,
        sqlTabs: remainingTabs,
        activeSqlTabId:
          state.activeSqlTabId && remainingTabs.some((t) => t.id === state.activeSqlTabId)
            ? state.activeSqlTabId
            : (remainingTabs[0]?.id ?? null),
        metadata: nextMetadata,
        dataGridTarget: nextGridTarget,
        designerTarget: nextDesignerTarget,
        erdTarget: nextErdTarget,
        transferTarget: nextTransferTarget,
        adminTarget: nextAdminTarget,
        erdWorkspaceByConn: nextErdWorkspaces,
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
        dataGridTarget: null,
        designerTarget: null,
        erdTarget: null,
        transferTarget: null,
        adminTarget: null,
        databasesRefreshToken: 0,
        databasesRefreshConnId: null,
        capabilitiesByConn: {},
        databasesByConnection: {},
        metadataRefreshToken: 0,
        schemaRevision: 0,
        lastSchemaChange: null,
        erdWorkspaceByConn: {},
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
    set({
      dataGridTarget: {
        ...target,
        refreshToken: Date.now(),
      },
      activeConnectionId: target.connectionId,
      activeTab: 'data',
    });
  },

  openTableDesigner: (target) => {
    set({
      designerTarget: {
        ...target,
        refreshToken: Date.now(),
      },
      activeConnectionId: target.connectionId,
      activeTab: 'designer',
    });
  },

  openErdDiagram: (target) => {
    set({
      erdTarget: {
        ...target,
        refreshToken: Date.now(),
      },
      activeConnectionId: target.connectionId,
      activeTab: 'erd',
    });
  },

  notifySchemaChanged: (change) => {
    set((state) => {
      const nextRev = state.schemaRevision + 1;
      return {
        metadataRefreshToken: state.metadataRefreshToken + 1,
        schemaRevision: nextRev,
        lastSchemaChange: {
          ...change,
          schemas: change.schemas ?? [],
          revision: nextRev,
          timestamp: Date.now(),
        },
      };
    });
  },

  setErdWorkspaceState: (connId, workspace) => {
    set((state) => ({
      erdWorkspaceByConn: {
        ...state.erdWorkspaceByConn,
        [connId]: workspace,
      },
    }));
  },

  openTransfer: (target) => {
    set({
      transferTarget: {
        ...target,
        refreshToken: Date.now(),
      },
      activeConnectionId: target.connectionId,
      activeTab: 'transfer',
    });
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
