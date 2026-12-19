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
  comment?: string | null;
  defaultConstraintName?: string | null;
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
  comment?: string | null;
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

// --- Stage 3: DDL Diff Engine & ERD ---

export type IdentityStrategy = 'always' | 'byDefault' | 'serial' | 'identity';

export type ForeignKeyAction =
  | 'NO ACTION'
  | 'CASCADE'
  | 'SET NULL'
  | 'RESTRICT'
  | 'SET DEFAULT';

export interface ColumnSpec {
  name: string;
  originalName?: string | null;
  dataType: string;
  isNullable: boolean;
  defaultValue?: string | null;
  isPrimaryKey: boolean;
  isIdentity: boolean;
  identityStrategy?: IdentityStrategy | null;
  isUnique: boolean;
  comment?: string | null;
  ordinalPosition: number;
}

export interface ForeignKeySpec {
  name: string;
  sourceColumns: string[];
  targetSchema: string;
  targetTable: string;
  targetColumns: string[];
  onDelete: ForeignKeyAction;
  onUpdate: ForeignKeyAction;
}

export interface IndexSpec {
  name: string;
  columns: string[];
  isUnique: boolean;
  indexType?: string | null;
}

export interface CheckConstraintSpec {
  name: string;
  expression: string;
}

export interface UniqueConstraintSpec {
  name: string;
  columns: string[];
}

export interface TableSpec {
  schema: string;
  name: string;
  originalSchema?: string | null;
  originalName?: string | null;
  columns: ColumnSpec[];
  primaryKey: string[];
  primaryKeyName?: string | null;
  foreignKeys: ForeignKeySpec[];
  indexes: IndexSpec[];
  checkConstraints: CheckConstraintSpec[];
  uniqueConstraints: UniqueConstraintSpec[];
  comment?: string | null;
}

export interface TableRef {
  schema: string;
  name: string;
}

export type DdlWarningSeverity = 'info' | 'warning' | 'destructive';

export interface DdlWarning {
  severity: DdlWarningSeverity;
  code: string;
  message: string;
  object?: string | null;
}

export interface DdlDiffSummary {
  tablesCreated: number;
  tablesAltered: number;
  tablesDropped: number;
  columnsAdded: number;
  columnsAltered: number;
  columnsDropped: number;
  foreignKeysAdded: number;
  foreignKeysDropped: number;
  indexesAdded: number;
  indexesDropped: number;
  constraintsAdded: number;
  constraintsDropped: number;
}

export interface DdlChangeRequest {
  connectionId?: string;
  database?: string;
  table?: TableSpec;
  tables?: TableSpec[];
  droppedTables?: TableRef[];
  isNewTable?: boolean;
  fullCreateScript?: boolean;
}

export interface DdlPreviewResult {
  engine: DbEngine;
  statements: string[];
  sql: string;
  warnings: DdlWarning[];
  hasChanges: boolean;
  hasDestructiveChanges: boolean;
  summary: DdlDiffSummary;
}

export interface DdlApplyResult {
  applied: boolean;
  statementsExecuted: number;
  executionTimeMs: number;
  sql: string;
  warnings: DdlWarning[];
  updatedTables: TableDefinition[];
  droppedTables: TableRef[];
}

export interface ErdSchemaResponse {
  schema: string;
  tables: TableDefinition[];
}
