import type {
  ApiErrorDetails,
  ApiErrorPayload,
  ConnectionRequest,
  ConnectionSummary,
  CreateConnectionResponse,
  DatabaseInfo,
  DdlApplyResult,
  DdlChangeRequest,
  DdlPreviewResult,
  ErdSchemaResponse,
  ExplainResult,
  HealthResponse,
  ObjectKind,
  PresetsResponse,
  QueryResult,
  RoutineInfo,
  RuntimeMode,
  SchemaInfo,
  ScriptKind,
  ServerInfo,
  SessionInfo,
  TableDataQueryPayload,
  TableDataResponse,
  TableDefinition,
  TableInfo,
  TableMutationPayload,
  TableMutationPreview,
  TableMutationResult,
  ViewInfo,
} from '../types/api';

interface DesktopConfig {
  apiBaseUrl: string;
  desktopToken: string;
}

let apiBaseUrl = '';
let desktopToken: string | null = null;
let sessionToken: string | null = null;
let runtimeMode: RuntimeMode = 'web';

export class ApiError extends Error {
  code: string;
  status: number;
  detail?: string;
  hint?: string;
  dbCode?: string;
  position?: number;
  line?: number;
  column?: number;

  constructor(status: number, code: string, message: string, details?: ApiErrorDetails) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.detail = details?.detail;
    this.hint = details?.hint;
    this.dbCode = details?.dbCode;
    this.position = details?.position;
    this.line = details?.line;
    this.column = details?.column;
  }
}

export function getRuntimeMode(): RuntimeMode {
  return runtimeMode;
}

export function setSessionToken(token: string | null): void {
  sessionToken = token;
}

export function clearSessionToken(): void {
  sessionToken = null;
}

/**
 * Detects whether the UI is running inside Tauri v2 Desktop or a standard browser.
 * In Desktop mode, fetches the ephemeral local Axum URL and launch token via IPC.
 */
export async function bootstrapRuntime(): Promise<RuntimeMode> {
  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
    const { invoke } = await import('@tauri-apps/api/core');
    const cfg = await invoke<DesktopConfig>('get_desktop_config');
    apiBaseUrl = cfg.apiBaseUrl.replace(/\/$/, '');
    desktopToken = cfg.desktopToken;
    runtimeMode = 'desktop';
    return 'desktop';
  }

  apiBaseUrl = '';
  desktopToken = null;
  runtimeMode = 'web';
  return 'web';
}

function dbQuery(database?: string): string {
  return database ? `?database=${encodeURIComponent(database)}` : '';
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (desktopToken) {
    headers.set('X-SchemaForge-Token', desktopToken);
  }
  if (sessionToken) {
    headers.set('Authorization', `Bearer ${sessionToken}`);
  }

  let response: Response;
  try {
    response = await fetch(`${apiBaseUrl}${path}`, {
      ...init,
      headers,
      credentials: runtimeMode === 'web' ? 'include' : 'omit',
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Network error while reaching SchemaForge server');
  }

  if (!response.ok) {
    let payload: ApiErrorPayload | null = null;
    try {
      payload = (await response.json()) as ApiErrorPayload;
    } catch {
      payload = null;
    }

    if (payload?.error) {
      throw new ApiError(
        response.status,
        payload.error.code,
        payload.error.message,
        payload.error.details,
      );
    }

    throw new ApiError(response.status, 'HTTP_ERROR', `HTTP ${response.status}`);
  }

  return (await response.json()) as T;
}

export const apiClient = {
  fetchHealth: () => request<HealthResponse>('/api/health'),
  fetchPresets: () => request<PresetsResponse>('/api/presets'),
  fetchSession: () => request<SessionInfo>('/api/session'),
  logoutSession: () =>
    request<{ ok: boolean; closedConnections: number }>('/api/session/logout', {
      method: 'POST',
    }),
  testConnection: (payload: ConnectionRequest) =>
    request<ServerInfo>('/api/connections/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  createConnection: (payload: ConnectionRequest) =>
    request<CreateConnectionResponse>('/api/connections', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  listConnections: () =>
    request<{ connections: ConnectionSummary[] }>('/api/connections'),
  deleteConnection: (id: string) =>
    request<{ ok: boolean }>(`/api/connections/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // --- SQL Execution, Cancel, Explain ---
  executeQuery: (
    id: string,
    payload: {
      sql: string;
      database?: string;
      queryId?: string;
      maxRows?: number;
      timeoutMs?: number;
    },
  ) =>
    request<QueryResult>(`/api/connections/${encodeURIComponent(id)}/query`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  cancelQuery: (queryId: string, connectionId?: string) =>
    request<{ cancelled: boolean }>('/api/query/cancel', {
      method: 'POST',
      body: JSON.stringify({ queryId, connectionId }),
    }),

  explainQuery: (
    id: string,
    payload: { sql: string; database?: string; analyze?: boolean },
  ) =>
    request<ExplainResult>(`/api/connections/${encodeURIComponent(id)}/explain`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // --- Metadata Introspection ---
  listDatabases: (id: string) =>
    request<{ databases: DatabaseInfo[] }>(
      `/api/connections/${encodeURIComponent(id)}/databases`,
    ),

  listSchemas: (id: string, database?: string) =>
    request<{ schemas: SchemaInfo[] }>(
      `/api/connections/${encodeURIComponent(id)}/schemas${dbQuery(database)}`,
    ),

  listTables: (id: string, schema: string, database?: string) =>
    request<{ tables: TableInfo[] }>(
      `/api/connections/${encodeURIComponent(id)}/schemas/${encodeURIComponent(schema)}/tables${dbQuery(database)}`,
    ),

  getTableDetails: (id: string, schema: string, table: string, database?: string) =>
    request<TableDefinition>(
      `/api/connections/${encodeURIComponent(id)}/schemas/${encodeURIComponent(schema)}/tables/${encodeURIComponent(table)}${dbQuery(database)}`,
    ),

  listViews: (id: string, schema: string, database?: string) =>
    request<{ views: ViewInfo[] }>(
      `/api/connections/${encodeURIComponent(id)}/schemas/${encodeURIComponent(schema)}/views${dbQuery(database)}`,
    ),

  listRoutines: (id: string, schema: string, database?: string) =>
    request<{ routines: RoutineInfo[] }>(
      `/api/connections/${encodeURIComponent(id)}/schemas/${encodeURIComponent(schema)}/routines${dbQuery(database)}`,
    ),

  generateScript: (
    id: string,
    payload: {
      database?: string;
      objectKind: ObjectKind;
      schema: string;
      name: string;
      scriptKind: ScriptKind;
    },
  ) =>
    request<{ sql: string }>(`/api/connections/${encodeURIComponent(id)}/scripts/generate`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // --- Editable Data Grid ---
  queryTableRows: (
    id: string,
    schema: string,
    table: string,
    payload: TableDataQueryPayload,
  ) =>
    request<TableDataResponse>(
      `/api/connections/${encodeURIComponent(id)}/schemas/${encodeURIComponent(schema)}/tables/${encodeURIComponent(table)}/rows/query`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  previewTableMutations: (
    id: string,
    schema: string,
    table: string,
    payload: TableMutationPayload,
  ) =>
    request<TableMutationPreview>(
      `/api/connections/${encodeURIComponent(id)}/schemas/${encodeURIComponent(schema)}/tables/${encodeURIComponent(table)}/rows/preview`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  applyTableMutations: (
    id: string,
    schema: string,
    table: string,
    payload: TableMutationPayload,
  ) =>
    request<TableMutationResult>(
      `/api/connections/${encodeURIComponent(id)}/schemas/${encodeURIComponent(schema)}/tables/${encodeURIComponent(table)}/rows/apply`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  // --- Stage 3: DDL Diff Engine & ERD ---
  previewDdl: (payload: DdlChangeRequest) =>
    request<DdlPreviewResult>('/api/ddl/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  applyDdl: (payload: DdlChangeRequest) =>
    request<DdlApplyResult>('/api/ddl/apply', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  fetchSchemaErd: (id: string, schema: string, database?: string) =>
    request<ErdSchemaResponse>(
      `/api/connections/${encodeURIComponent(id)}/schemas/${encodeURIComponent(schema)}/erd${dbQuery(database)}`,
    ),
};
