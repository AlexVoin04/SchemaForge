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

export type MessageLevel = 'info' | 'warning' | 'error';

export interface QueryMessage {
  level: MessageLevel;
  text: string;
  batchIndex?: number | null;
  executionTimeMs?: number | null;
}

export interface ResultSet {
  columns: ColumnMeta[];
  rows: CellValue[][];
  rowCount: number;
  rowsAffected?: number | null;
  truncated: boolean;
  batchIndex: number;
}

export interface QueryResult {
  queryId: string;
  resultSets: ResultSet[];
  messages: QueryMessage[];
  totalRowsAffected: number;
  executionTimeMs: number;
}

// --- Stage 2: Metadata ---

export interface DatabaseInfo {
  name: string;
  isSystem: boolean;
}

export interface SchemaInfo {
  name: string;
  isSystem: boolean;
}

export interface TableInfo {
  schema: string;
  name: string;
  tableType: string;
  estimatedRows?: number | null;
}

export interface ColumnInfo {
  name: string;
  dataType: string;
  isNullable: boolean;
  defaultValue?: string | null;
  isPrimaryKey: boolean;
  isIdentity: boolean;
  maxLength?: number | null;
  numericPrecision?: number | null;
  numericScale?: number | null;
  ordinalPosition: number;
}

export interface ForeignKeyInfo {
  name: string;
  sourceSchema: string;
  sourceTable: string;
  sourceColumn: string;
  targetSchema: string;
  targetTable: string;
  targetColumn: string;
  onDelete?: string | null;
  onUpdate?: string | null;
}

export interface IndexInfo {
  name: string;
  isUnique: boolean;
  isPrimary: boolean;
  indexType?: string | null;
  columns: string[];
}

export interface ConstraintInfo {
  name: string;
  constraintType: string;
  definition?: string | null;
  columns: string[];
}

export interface TriggerInfo {
  name: string;
  timing: string;
  events: string[];
  isEnabled: boolean;
  definition?: string | null;
}

export interface TableDefinition {
  schema: string;
  name: string;
  columns: ColumnInfo[];
  primaryKey: string[];
  foreignKeys: ForeignKeyInfo[];
  indexes: IndexInfo[];
  constraints: ConstraintInfo[];
  triggers: TriggerInfo[];
}

export interface ViewInfo {
  schema: string;
  name: string;
  definition?: string | null;
}

export interface RoutineInfo {
  schema: string;
  name: string;
  routineType: string;
  returnType?: string | null;
  arguments?: string | null;
  definition?: string | null;
}

export type ObjectKind = 'table' | 'view' | 'function' | 'procedure';
export type ScriptKind = 'create' | 'select' | 'insert' | 'update' | 'delete' | 'truncate' | 'drop';

// --- Stage 2: Execution Plan ---

export interface ExplainNode {
  nodeType: string;
  relationName?: string;
  indexName?: string;
  startupCost?: number;
  totalCost?: number;
  planRows?: number;
  actualRows?: number;
  actualTimeMs?: number;
  filter?: string;
  extra?: string;
  children: ExplainNode[];
}

export interface ExplainResult {
  engine: DbEngine;
  format: string;
  rawPlan: string;
  nodes: ExplainNode[];
  planningTimeMs?: number;
  executionTimeMs?: number;
}

// --- Stage 2: Editable Data Grid ---

export type SortDirection = 'asc' | 'desc';

export interface SortSpec {
  column: string;
  direction: SortDirection;
}

export type FilterOperator =
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'contains'
  | 'startsWith'
  | 'endsWith'
  | 'isNull'
  | 'isNotNull';

export interface FilterSpec {
  column: string;
  operator: FilterOperator;
  value?: string;
}

export interface TableDataQueryPayload {
  database?: string;
  page?: number;
  pageSize?: number;
  sort?: SortSpec[];
  filters?: FilterSpec[];
}

export interface TableDataResponse {
  schema: string;
  table: string;
  columns: ColumnInfo[];
  primaryKey: string[];
  rows: CellValue[][];
  totalRows: number;
  page: number;
  pageSize: number;
  executionTimeMs: number;
}

export interface RowInsert {
  values: Record<string, CellValue>;
}

export interface RowUpdate {
  primaryKey: Record<string, CellValue>;
  changes: Record<string, CellValue>;
}

export interface RowDelete {
  primaryKey: Record<string, CellValue>;
}

export interface TableMutationPayload {
  database?: string;
  inserts: RowInsert[];
  updates: RowUpdate[];
  deletes: RowDelete[];
}

export interface TableMutationPreview {
  statements: string[];
  sql: string;
  insertCount: number;
  updateCount: number;
  deleteCount: number;
}

export interface TableMutationResult {
  applied: boolean;
  inserted: number;
  updated: number;
  deleted: number;
  executionTimeMs: number;
  sql: string;
}

export interface ApiErrorDetails {
  dbCode?: string;
  detail?: string;
  hint?: string;
  position?: number;
  line?: number;
  column?: number;
}

export interface ApiErrorPayload {
  error: {
    code: string;
    message: string;
    details?: ApiErrorDetails;
  };
}
