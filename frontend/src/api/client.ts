import type {
  ActivitySession,
  AdminActionResponse,
  ApiErrorDetails,
  ApiErrorPayload,
  BulkCreateRolesRequest,
  BulkCreateRolesResponse,
  ChangeOwnPasswordRequest,
  ChangeOwnPasswordResponse,
  ConnectionCapabilities,
  ConnectionRequest,
  ConnectionSummary,
  CreateConnectionResponse,
  CreateDatabaseRequest,
  CreateRoleRequest,
  DatabaseInfo,
  DdlApplyResult,
  DdlChangeRequest,
  DdlPreviewResult,
  DropDatabaseRequest,
  DropRoleRequest,
  ErdSchemaResponse,
  ExecuteImportRequest,
  ExplainResult,
  ExportRequest,
  ExportCredentialsXlsxRequest,
  HealthResponse,
  ImportFormat,
  ImportPreviewResult,
  ImportStreamEvent,
  ObjectKind,
  PermissionEntry,
  PermissionRequest,
  PresetDeleteResponse,
  PresetImportMode,
  PresetImportResponse,
  PresetMutationResponse,
  PresetServerInput,
  PresetsResponse,
  QueryResult,
  ResetPasswordRequest,
  ResetPasswordResponse,
  RoleInfo,
  RoutineInfo,
  RuntimeMode,
  SchemaInfo,
  ScriptKind,
  ScriptStreamEvent,
  ServerInfo,
  SessionInfo,
  SqlPreviewResponse,
  StudentSetupApplyResponse,
  StudentSetupPreviewResponse,
  StudentSetupRequest,
  TableDataQueryPayload,
  TableDataResponse,
  TableDefinition,
  TableInfo,
  TableMutationPayload,
  TableMutationPreview,
  TableMutationResult,
  TextEncoding,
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

async function rawFetch(path: string, init: RequestInit = {}, skipJsonContentType = false): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.body && !skipJsonContentType && !headers.has('Content-Type')) {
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

  return response;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await rawFetch(path, init, false);
  return (await response.json()) as T;
}

function parseFilenameFromDisposition(disposition: string | null, fallback: string): string {
  if (!disposition) return fallback;
  const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      return utf8Match[1];
    }
  }
  const plainMatch = /filename="?([^";]+)"?/i.exec(disposition);
  if (plainMatch?.[1]) {
    return plainMatch[1];
  }
  return fallback;
}

async function requestNdjsonStream<E>(
  path: string,
  init: RequestInit,
  skipJsonContentType: boolean,
  onEvent: (evt: E) => void,
): Promise<void> {
  const response = await rawFetch(path, init, skipJsonContentType);
  if (!response.body) {
    const text = await response.text();
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (trimmed) onEvent(JSON.parse(trimmed) as E);
    }
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newlineIdx = buffer.indexOf('\n');
    while (newlineIdx !== -1) {
      const line = buffer.slice(0, newlineIdx).trim();
      buffer = buffer.slice(newlineIdx + 1);
      if (line) {
        onEvent(JSON.parse(line) as E);
      }
      newlineIdx = buffer.indexOf('\n');
    }
  }

  const tail = (buffer + decoder.decode()).trim();
  if (tail) {
    onEvent(JSON.parse(tail) as E);
  }
}

export const apiClient = {
  fetchHealth: () => request<HealthResponse>('/api/health'),
  fetchPresets: () => request<PresetsResponse>('/api/presets'),
  createPresetServer: (payload: PresetServerInput) =>
    request<PresetMutationResponse>('/api/presets/servers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updatePresetServer: (id: string, payload: PresetServerInput) =>
    request<PresetMutationResponse>(`/api/presets/servers/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  deletePresetServer: (id: string) =>
    request<PresetDeleteResponse>(`/api/presets/servers/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  importPresetServers: (payload: { mode: PresetImportMode; servers: PresetServerInput[] }) =>
    request<PresetImportResponse>('/api/presets/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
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

  // --- Metadata Introspection & Capabilities ---
  getCapabilities: (id: string) =>
    request<ConnectionCapabilities>(
      `/api/connections/${encodeURIComponent(id)}/capabilities`,
    ),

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

  // --- Stage 4: Streaming Export, Import Wizard & .sql Script Runner ---
  exportData: async (
    id: string,
    payload: ExportRequest,
  ): Promise<{ blob: Blob; filename: string }> => {
    const response = await rawFetch(
      `/api/connections/${encodeURIComponent(id)}/export`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      false,
    );
    const ext =
      payload.format === 'json' && payload.jsonMode === 'ndjson' ? 'ndjson' : payload.format;
    const filename = parseFilenameFromDisposition(
      response.headers.get('Content-Disposition'),
      `export.${ext}`,
    );
    const blob = await response.blob();
    return { blob, filename };
  },

  importPreview: async (
    id: string,
    file: File,
    opts: {
      format?: ImportFormat;
      encoding?: TextEncoding;
      delimiter?: string;
      hasHeader?: boolean;
      sheetName?: string;
    } = {},
  ): Promise<ImportPreviewResult> => {
    const form = new FormData();
    form.append('file', file);
    if (opts.format) form.append('format', opts.format);
    if (opts.encoding) form.append('encoding', opts.encoding);
    if (opts.delimiter) form.append('delimiter', opts.delimiter);
    if (opts.hasHeader !== undefined) form.append('hasHeader', String(opts.hasHeader));
    if (opts.sheetName) form.append('sheetName', opts.sheetName);

    const response = await rawFetch(
      `/api/connections/${encodeURIComponent(id)}/import/preview`,
      {
        method: 'POST',
        body: form,
      },
      true,
    );
    return (await response.json()) as ImportPreviewResult;
  },

  importRepreview: (
    id: string,
    payload: {
      uploadId: string;
      format?: ImportFormat;
      encoding?: TextEncoding;
      delimiter?: string;
      hasHeader?: boolean;
      sheetName?: string;
    },
  ) =>
    request<ImportPreviewResult>(
      `/api/connections/${encodeURIComponent(id)}/import/repreview`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  importExecute: (
    id: string,
    payload: ExecuteImportRequest,
    onEvent: (evt: ImportStreamEvent) => void,
  ) =>
    requestNdjsonStream<ImportStreamEvent>(
      `/api/connections/${encodeURIComponent(id)}/import/execute`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      false,
      onEvent,
    ),

  executeSqlScript: (
    id: string,
    file: File,
    opts: { database?: string; encoding?: TextEncoding; stopOnError?: boolean },
    onEvent: (evt: ScriptStreamEvent) => void,
  ) => {
    const form = new FormData();
    form.append('file', file);
    if (opts.database) form.append('database', opts.database);
    if (opts.encoding) form.append('encoding', opts.encoding);
    if (opts.stopOnError !== undefined) form.append('stopOnError', String(opts.stopOnError));

    return requestNdjsonStream<ScriptStreamEvent>(
      `/api/connections/${encodeURIComponent(id)}/scripts/execute`,
      {
        method: 'POST',
        body: form,
      },
      true,
      onEvent,
    );
  },

  // --- Stage 4: Administration ---
  previewCreateDatabase: (id: string, payload: CreateDatabaseRequest) =>
    request<SqlPreviewResponse>(
      `/api/connections/${encodeURIComponent(id)}/admin/databases/preview`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),

  createDatabase: (id: string, payload: CreateDatabaseRequest) =>
    request<AdminActionResponse>(`/api/connections/${encodeURIComponent(id)}/admin/databases`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  previewDropDatabase: (id: string, payload: DropDatabaseRequest) =>
    request<SqlPreviewResponse>(
      `/api/connections/${encodeURIComponent(id)}/admin/databases/drop/preview`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),

  dropDatabase: (id: string, payload: DropDatabaseRequest) =>
    request<AdminActionResponse>(
      `/api/connections/${encodeURIComponent(id)}/admin/databases/drop`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),

  listRoles: (id: string, database?: string) =>
    request<{ roles: RoleInfo[] }>(
      `/api/connections/${encodeURIComponent(id)}/admin/roles${dbQuery(database)}`,
    ),

  previewCreateRole: (id: string, payload: CreateRoleRequest) =>
    request<SqlPreviewResponse>(
      `/api/connections/${encodeURIComponent(id)}/admin/roles/preview`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),

  createRole: (id: string, payload: CreateRoleRequest) =>
    request<AdminActionResponse>(`/api/connections/${encodeURIComponent(id)}/admin/roles`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  previewDropRole: (id: string, payload: DropRoleRequest) =>
    request<SqlPreviewResponse>(
      `/api/connections/${encodeURIComponent(id)}/admin/roles/drop/preview`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),

  dropRole: (id: string, payload: DropRoleRequest) =>
    request<AdminActionResponse>(`/api/connections/${encodeURIComponent(id)}/admin/roles/drop`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  previewStudentSetup: (id: string, payload: StudentSetupRequest) =>
    request<StudentSetupPreviewResponse>(
      `/api/connections/${encodeURIComponent(id)}/admin/student-setup/preview`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),

  applyStudentSetup: (id: string, payload: StudentSetupRequest) =>
    request<StudentSetupApplyResponse>(
      `/api/connections/${encodeURIComponent(id)}/admin/student-setup/apply`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),

  listPermissions: (
    id: string,
    opts?: { database?: string; schema?: string; table?: string },
  ) => {
    const params = new URLSearchParams();
    if (opts?.database) params.set('database', opts.database);
    if (opts?.schema) params.set('schema', opts.schema);
    if (opts?.table) params.set('table', opts.table);
    const qs = params.toString();
    return request<{ permissions: PermissionEntry[] }>(
      `/api/connections/${encodeURIComponent(id)}/admin/permissions${qs ? `?${qs}` : ''}`,
    );
  },

  previewPermission: (id: string, payload: PermissionRequest) =>
    request<SqlPreviewResponse>(
      `/api/connections/${encodeURIComponent(id)}/admin/permissions/preview`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),

  applyPermission: (id: string, payload: PermissionRequest) =>
    request<AdminActionResponse>(
      `/api/connections/${encodeURIComponent(id)}/admin/permissions`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),

  listActivity: (id: string) =>
    request<{ sessions: ActivitySession[] }>(
      `/api/connections/${encodeURIComponent(id)}/admin/activity`,
    ),

  cancelBackendSession: (id: string, pid: number) =>
    request<{ ok: boolean; pid: number }>(
      `/api/connections/${encodeURIComponent(id)}/admin/activity/${pid}/cancel`,
      { method: 'POST' },
    ),

  terminateBackendSession: (id: string, pid: number) =>
    request<{ ok: boolean; pid: number }>(
      `/api/connections/${encodeURIComponent(id)}/admin/activity/${pid}/terminate`,
      { method: 'POST' },
    ),

  bulkCreateRoles: (id: string, payload: BulkCreateRolesRequest) =>
    request<BulkCreateRolesResponse>(
      `/api/connections/${encodeURIComponent(id)}/admin/roles/bulk-create`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),

  resetPasswords: (id: string, payload: ResetPasswordRequest) =>
    request<ResetPasswordResponse>(
      `/api/connections/${encodeURIComponent(id)}/admin/roles/reset-password`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),

  changeOwnPassword: (id: string, payload: ChangeOwnPasswordRequest) =>
    request<ChangeOwnPasswordResponse>(
      `/api/connections/${encodeURIComponent(id)}/change-password`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),

  exportCredentialsXlsx: async (
    payload: ExportCredentialsXlsxRequest,
  ): Promise<{ blob: Blob; filename: string }> => {
    const response = await rawFetch(
      '/api/admin/credentials/export-xlsx',
      { method: 'POST', body: JSON.stringify(payload) },
      false,
    );
    const filename = parseFilenameFromDisposition(
      response.headers.get('Content-Disposition'),
      'credentials.xlsx',
    );
    const blob = await response.blob();
    return { blob, filename };
  },
};
