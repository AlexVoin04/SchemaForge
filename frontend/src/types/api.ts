export type DbEngine = 'postgres' | 'mssql';

export type SslMode = 'disable' | 'prefer' | 'require' | 'verify-ca' | 'verify-full';

export type MssqlAuthMode = 'sqlLogin' | 'windowsIntegrated' | 'windowsCredentials';

export type RuntimeMode = 'web' | 'desktop';

export type WorkspaceTab = 'sql' | 'data' | 'designer' | 'erd' | 'transfer' | 'admin';

export type PresetSource = 'system' | 'user';

export interface PresetServer {
  id: string;
  name: string;
  engine: DbEngine;
  host: string;
  port: number;
  defaultDatabase?: string;
  defaultUsername?: string;
  trustServerCertificate: boolean;
  sslMode: SslMode;
  mssqlAuth: MssqlAuthMode;
  editable?: boolean;
  source?: PresetSource;
  /** True only for browser-stored user presets in Web/Docker mode */
  isBrowserLocal?: boolean;
}

export interface PresetsResponse {
  lockCustomHosts: boolean;
  servers: PresetServer[];
  allowlistActive: boolean;
  canManageServerPresets: boolean;
  presetsFilePath?: string;
}

export interface PresetServerInput {
  id?: string;
  name: string;
  engine: DbEngine;
  host: string;
  port: number;
  defaultDatabase?: string;
  defaultUsername?: string;
  trustServerCertificate: boolean;
  sslMode: SslMode;
  mssqlAuth: MssqlAuthMode;
}

export type PresetImportMode = 'merge' | 'replace';

export interface PresetMutationResponse {
  server: PresetServer;
  presets: PresetsResponse;
}

export interface PresetDeleteResponse {
  deletedId: string;
  presets: PresetsResponse;
}

export interface PresetImportResponse {
  added: number;
  updated: number;
  skipped: number;
  servers: PresetServer[];
  presets: PresetsResponse;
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

export interface ConnectionCapabilities {
  engine: DbEngine;
  currentUser: string;
  isAdmin: boolean;
  canCreateDb: boolean;
  canDropAnyDb: boolean;
  canManageRoles: boolean;
  canViewActivity: boolean;
  ownedDatabases: string[];
  accessibleDatabases: string[];
}

export interface DatabaseInfo {
  name: string;
  isSystem: boolean;
  hasAccess: boolean;
  isOwner: boolean;
  ownerName?: string;
  publicConnectAllowed?: boolean;
  onlyPublicConnect?: boolean;
}

export interface SchemaInfo {
  name: string;
  isSystem: boolean;
  canCreate?: boolean;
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
  identityGeneration?: IdentityStrategy | null;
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

// --- Stage 4: Streaming Export, Import Wizard & .sql Script Runner ---

export type ExportFormat = 'sql' | 'csv' | 'json' | 'xlsx';
export type SqlExportMode = 'ddlOnly' | 'dataOnly' | 'ddlAndData';
export type JsonExportMode = 'array' | 'ndjson';

export type ExportSource =
  | { kind: 'table'; schema: string; table: string }
  | { kind: 'schema'; schema: string; tables?: string[] }
  | { kind: 'query'; sql: string; name?: string };

export interface ExportRequest {
  database?: string;
  source: ExportSource;
  format: ExportFormat;
  sqlMode?: SqlExportMode;
  csvDelimiter?: string;
  csvIncludeHeaders?: boolean;
  csvUtf8Bom?: boolean;
  jsonMode?: JsonExportMode;
}

export type ImportFormat = 'csv' | 'json' | 'xlsx';
export type TextEncoding = 'auto' | 'utf-8' | 'windows-1251';

export interface ImportParseOptions {
  format: ImportFormat;
  encoding: TextEncoding;
  delimiter?: string;
  hasHeader: boolean;
  sheetName?: string;
}

export interface InferredColumn {
  index: number;
  name: string;
  inferredTypePg: string;
  inferredTypeMssql: string;
  isNullable: boolean;
  sampleValues: string[];
}

export interface ImportPreviewResult {
  uploadId: string;
  fileName: string;
  fileSize: number;
  format: ImportFormat;
  detectedEncoding: string;
  detectedDelimiter?: string;
  hasHeader: boolean;
  sheetNames: string[];
  selectedSheet?: string;
  columns: InferredColumn[];
  previewRows: (string | null)[][];
  totalRows: number;
}

export type ImportMode = 'existing' | 'new';

export interface ImportColumnMapping {
  sourceIndex: number;
  targetColumn: string;
}

export interface NewTableColumnDef {
  sourceIndex: number;
  name: string;
  dataType: string;
  isNullable: boolean;
  isPrimaryKey: boolean;
}

export interface ExecuteImportRequest {
  uploadId: string;
  database?: string;
  mode: ImportMode;
  schema: string;
  table: string;
  parseOptions: ImportParseOptions;
  mapping: ImportColumnMapping[];
  newColumns: NewTableColumnDef[];
}

export type ImportStreamEvent =
  | { type: 'started'; totalRows: number; tableCreated: boolean }
  | {
      type: 'progress';
      processedRows: number;
      insertedRows: number;
      totalRows: number;
      percent: number;
    }
  | { type: 'completed'; insertedRows: number; executionTimeMs: number; tableCreated: boolean }
  | { type: 'error'; rowNumber: number; column?: string; message: string; rolledBack: boolean };

export type ScriptStreamEvent =
  | { type: 'started'; fileName: string; detectedEncoding: string; totalBatches: number }
  | {
      type: 'batchStart';
      batchIndex: number;
      totalBatches: number;
      startLine: number;
      preview: string;
    }
  | {
      type: 'batchDone';
      batchIndex: number;
      startLine: number;
      rowsAffected: number;
      resultRows: number;
      executionTimeMs: number;
      messages?: QueryMessage[];
    }
  | {
      type: 'batchError';
      batchIndex: number;
      startLine: number;
      line?: number;
      column?: number;
      code?: string;
      message: string;
    }
  | {
      type: 'completed';
      totalBatches: number;
      succeededBatches: number;
      failedBatches: number;
      totalRowsAffected: number;
      executionTimeMs: number;
    };

// --- Stage 4: Administration ---

export interface CreateDatabaseRequest {
  name: string;
  encoding?: string;
  collation?: string;
  owner?: string;
  restrictPublicConnect?: boolean;
}

export interface DropDatabaseRequest {
  name: string;
  confirmName: string;
  forceDisconnect: boolean;
}

export interface RoleInfo {
  name: string;
  isLogin: boolean;
  isSuperuser: boolean;
  canCreateDb: boolean;
  isDbCreator?: boolean;
  canCreateRole: boolean;
  isDisabled: boolean;
  roleType: string;
  memberOf: string[];
  defaultDatabase?: string;
  isSystem?: boolean;
  isDeletable?: boolean;
}

export interface CreateRoleRequest {
  name: string;
  password?: string;
  canLogin: boolean;
  isSuperuser: boolean;
  canCreateDb: boolean;
  isDbCreator?: boolean;
  denyViewAnyDb?: boolean;
  addToRole?: string;
  canCreateRole: boolean;
  database?: string;
}

export interface StudentSetupRequest {
  roleName?: string;
  targetLogins: string[];
  removeDbCreator: boolean;
  grantCreateAnyDb: boolean;
  denyViewAnyDb: boolean;
  revokePublicConnectDatabases?: string[];
}

export interface StudentSetupSkippedLogin {
  name: string;
  reason: string;
}

export interface StudentSetupPreviewResponse {
  engine: DbEngine;
  roleName: string;
  sql: string;
  statements: string[];
  affectedLogins: string[];
  dbcreatorRemovals: string[];
  skippedLogins: StudentSetupSkippedLogin[];
  revokedDatabases: string[];
  affectedLoginsCount?: number;
  skippedLoginsCount?: number;
  revokedDatabasesCount?: number;
  totalStatementsCount?: number;
}

export interface StudentSetupStepResult {
  sql: string;
  ok: boolean;
  error?: string;
}

export interface StudentSetupApplyResponse {
  ok: boolean;
  roleName: string;
  affectedLogins: string[];
  skippedLogins: StudentSetupSkippedLogin[];
  revokedDatabases?: string[];
  revokedDatabasesCount?: number;
  succeededSteps: number;
  failedSteps: number;
  steps: StudentSetupStepResult[];
  sql: string;
}

export interface DropRoleRequest {
  name: string;
  database?: string;
  isLogin: boolean;
}

export type PermissionAction = 'grant' | 'revoke';
export type PermissionTargetKind = 'schema' | 'table';

export interface PermissionRequest {
  database?: string;
  action: PermissionAction;
  targetKind: PermissionTargetKind;
  schema: string;
  table?: string;
  grantee: string;
  privileges: string[];
  withGrantOption: boolean;
}

export interface PermissionEntry {
  grantee: string;
  objectType: string;
  schema: string;
  objectName?: string;
  privilege: string;
  isGrantable: boolean;
}

export interface ActivitySession {
  pid: number;
  username: string;
  database: string;
  applicationName: string;
  clientAddr: string;
  state: string;
  waitEvent?: string;
  queryStart?: string;
  durationMs?: number;
  query: string;
  isCurrent: boolean;
}

export interface SqlPreviewResponse {
  sql: string;
  statements: string[];
}

export interface AdminActionResponse {
  ok: boolean;
  sql: string;
}

// --- Bulk Group Accounts, Password Reset & Self-Service Password Change ---

export type PasswordMode = 'random' | 'fixed';
export type ConflictPolicy = 'skip' | 'stop';

export interface BulkCreateRolesRequest {
  groupName: string;
  count: number;
  startNumber: number;
  padWidth: number | null;
  separator: string;
  passwordMode: PasswordMode;
  fixedPassword?: string;
  passwordLength?: number;
  onConflict: ConflictPolicy;
  assignStudentRole: boolean;
  grantCreateAnyDb: boolean;
  denyViewAnyDb: boolean;
  checkPolicy: boolean;
  mustChangeOnFirstLogin: boolean;
  canCreateDb: boolean;
  connectionLimit?: number | null;
  database?: string;
}

export type BulkCreateItemStatus = 'created' | 'skipped' | 'error';

export interface BulkCreateRoleResultItem {
  index: number;
  number: number;
  login: string;
  status: BulkCreateItemStatus;
  password?: string;
  error?: string;
}

export interface ServerMetadata {
  engine: DbEngine;
  host: string;
  port: number;
  serverName: string;
}

export interface BulkCreateRolesResponse {
  groupName: string;
  server: ServerMetadata;
  createdCount: number;
  skippedCount: number;
  errorCount: number;
  results: BulkCreateRoleResultItem[];
  sqlPreview: string;
}

export interface ResetPasswordRequest {
  logins: string[];
  newPassword: string;
  mustChangeOnFirstLogin: boolean;
  unlock: boolean;
  confirmPrivileged?: boolean;
}

export interface ResetPasswordItemResult {
  login: string;
  status: 'ok' | 'error';
  error?: string;
}

export interface ResetPasswordResponse {
  ok: boolean;
  succeededCount: number;
  failedCount: number;
  results: ResetPasswordItemResult[];
  note?: string;
  sqlPreview: string;
}

export interface ChangeOwnPasswordRequest {
  oldPassword: string;
  newPassword: string;
}

export interface ChangeOwnPasswordResponse {
  ok: boolean;
  message: string;
  sqlPreview: string;
}

export interface CredentialExportEntry {
  groupName: string;
  number?: number;
  login: string;
  password: string;
  note?: string;
}

export interface ExportCredentialsXlsxRequest {
  serverName: string;
  host: string;
  port: number;
  engine: DbEngine;
  entries: CredentialExportEntry[];
}
