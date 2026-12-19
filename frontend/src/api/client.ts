import type {
  ApiErrorPayload,
  ConnectionRequest,
  ConnectionSummary,
  CreateConnectionResponse,
  HealthResponse,
  PresetsResponse,
  QueryResult,
  RuntimeMode,
  ServerInfo,
  SessionInfo,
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

  constructor(status: number, code: string, message: string, detail?: string, hint?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.hint = hint;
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
        payload.error.details?.detail,
        payload.error.details?.hint,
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
  executeQuery: (id: string, sql: string, maxRows = 500) =>
    request<QueryResult>(`/api/connections/${encodeURIComponent(id)}/query`, {
      method: 'POST',
      body: JSON.stringify({ sql, maxRows }),
    }),
  cancelQuery: (id: string, queryId: string) =>
    request<{ cancelled: boolean }>(`/api/connections/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ queryId }),
    }),
};
