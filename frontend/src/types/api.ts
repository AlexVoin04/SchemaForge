export type DbEngine = 'postgres' | 'mssql';

export type SslMode = 'disable' | 'prefer' | 'require' | 'verify-ca' | 'verify-full';

export type MssqlAuthMode = 'sqlLogin' | 'windowsIntegrated' | 'windowsCredentials';

export type RuntimeMode = 'web' | 'desktop';

export type WorkspaceTab = 'sql' | 'data' | 'designer' | 'erd' | 'transfer';

export interface PresetServer {
  id: string;
  name: string;
  engine: DbEngine;
  host: string;
  port: number;
  defaultDatabase?: string;
  trustServerCertificate: boolean;
  sslMode: SslMode;
  mssqlAuth: MssqlAuthMode;
}

export interface PresetsResponse {
  lockCustomHosts: boolean;
  servers: PresetServer[];
  allowlistActive: boolean;
}

export interface HealthResponse {
  status: string;
  version: string;
  mode: RuntimeMode;
}

export interface SessionInfo {
  active: boolean;
  connectionCount: number;
  ttlSeconds: number;
  createdAt?: string;
}

export interface ConnectionRequest {
  name?: string;
  presetId?: string;
  engine?: DbEngine;
  host?: string;
  port?: number;
  database: string;
  username: string;
  password?: string;
  sslMode?: SslMode;
  trustServerCertificate?: boolean;
  mssqlAuth?: MssqlAuthMode;
}

export interface ServerInfo {
  engine: DbEngine;
  version: string;
  database: string;
  currentUser: string;
  latencyMs: number;
}

export interface ConnectionSummary {
  id: string;
  name: string;
  presetId?: string;
  engine: DbEngine;
  host: string;
  port: number;
  database: string;
  username: string;
  serverVersion: string;
  connectedAt: string;
}

export interface CreateConnectionResponse {
  connection: ConnectionSummary;
  serverInfo: ServerInfo;
  sessionToken?: string;
}

export interface ColumnMeta {
  name: string;
  dataType: string;
}

export type CellValue =
  | { type: 'null' }
  | { type: 'bool'; value: boolean }
  | { type: 'int'; value: number }
  | { type: 'bigInt'; value: string }
  | { type: 'float'; value: number }
  | { type: 'decimal'; value: string }
  | { type: 'text'; value: string }
  | { type: 'bytes'; value: string }
  | { type: 'uuid'; value: string }
  | { type: 'date'; value: string }
  | { type: 'time'; value: string }
  | { type: 'timestamp'; value: string }
  | { type: 'json'; value: unknown };

export interface QueryResult {
  queryId: string;
  columns: ColumnMeta[];
  rows: CellValue[][];
  rowCount: number;
  rowsAffected?: number | null;
  truncated: boolean;
  executionTimeMs: number;
}

export interface ApiErrorDetails {
  dbCode?: string;
  detail?: string;
  hint?: string;
}

export interface ApiErrorPayload {
  error: {
    code: string;
    message: string;
    details?: ApiErrorDetails;
  };
}
