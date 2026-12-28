use std::collections::BTreeMap;
use std::fmt;

use serde::{Deserialize, Deserializer, Serialize};
use zeroize::{Zeroize, ZeroizeOnDrop};

/// Wrapper for secrets (e.g. DB passwords) that zeroizes memory on drop,
/// redacts itself in `Debug`, and deliberately does NOT implement `Serialize`.
#[derive(Clone, Default, Zeroize, ZeroizeOnDrop)]
pub struct SecretString(String);

impl SecretString {
    pub fn new(value: impl Into<String>) -> Self {
        Self(value.into())
    }

    pub fn expose_secret(&self) -> &str {
        &self.0
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

impl fmt::Debug for SecretString {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("[REDACTED]")
    }
}

impl<'de> Deserialize<'de> for SecretString {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        let s = String::deserialize(deserializer)?;
        Ok(Self(s))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DbEngine {
    Postgres,
    Mssql,
}

impl DbEngine {
    pub fn default_port(self) -> u16 {
        match self {
            DbEngine::Postgres => 5432,
            DbEngine::Mssql => 1433,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            DbEngine::Postgres => "postgres",
            DbEngine::Mssql => "mssql",
        }
    }
}

impl fmt::Display for DbEngine {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum PgAutoRevokePolicy {
    #[default]
    All,
    NonSuperuser,
    Off,
}

impl PgAutoRevokePolicy {
    /// Parses `PG_AUTO_REVOKE_PUBLIC_CONNECT` strictly; returns `None` for unrecognized values.
    pub fn try_parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "" | "all" | "true" | "1" => Some(Self::All),
            "non_superuser" => Some(Self::NonSuperuser),
            "off" | "false" | "0" => Some(Self::Off),
            _ => None,
        }
    }

    /// Parses `PG_AUTO_REVOKE_PUBLIC_CONNECT`, falling back safely to `All` on invalid values.
    pub fn parse(raw: &str) -> Self {
        Self::try_parse(raw).unwrap_or(Self::All)
    }

    /// Reads `PG_AUTO_REVOKE_PUBLIC_CONNECT` from process environment (defaults to `All`).
    pub fn from_env() -> Self {
        match std::env::var("PG_AUTO_REVOKE_PUBLIC_CONNECT") {
            Ok(raw) => Self::parse(&raw),
            Err(_) => Self::All,
        }
    }

    /// Returns whether `REVOKE CONNECT ON DATABASE ... FROM PUBLIC` should run
    /// for a connection with the given PostgreSQL superuser status.
    pub fn should_revoke(self, is_superuser: bool) -> bool {
        match self {
            Self::All => true,
            Self::NonSuperuser => !is_superuser,
            Self::Off => false,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::All => "all",
            Self::NonSuperuser => "non_superuser",
            Self::Off => "off",
        }
    }
}

impl fmt::Display for PgAutoRevokePolicy {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum SslMode {
    Disable,
    #[default]
    Prefer,
    Require,
    VerifyCa,
    VerifyFull,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum MssqlAuthMode {
    #[default]
    SqlLogin,
    WindowsIntegrated,
    WindowsCredentials,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionConfig {
    pub engine: DbEngine,
    pub host: String,
    pub port: u16,
    #[serde(default)]
    pub database: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: Option<SecretString>,
    #[serde(default)]
    pub ssl_mode: SslMode,
    #[serde(default)]
    pub trust_server_certificate: bool,
    #[serde(default)]
    pub mssql_auth: MssqlAuthMode,
    #[serde(default = "default_connect_timeout_secs")]
    pub connect_timeout_secs: u64,
    #[serde(default = "default_application_name")]
    pub application_name: String,
}

fn default_connect_timeout_secs() -> u64 {
    15
}

fn default_application_name() -> String {
    "SchemaForge".to_string()
}

impl fmt::Debug for ConnectionConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ConnectionConfig")
            .field("engine", &self.engine)
            .field("host", &self.host)
            .field("port", &self.port)
            .field("database", &self.database)
            .field("username", &self.username)
            .field("password", &self.password.as_ref().map(|_| "[REDACTED]"))
            .field("ssl_mode", &self.ssl_mode)
            .field("trust_server_certificate", &self.trust_server_certificate)
            .field("mssql_auth", &self.mssql_auth)
            .field("connect_timeout_secs", &self.connect_timeout_secs)
            .field("application_name", &self.application_name)
            .finish()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerInfo {
    pub engine: DbEngine,
    pub version: String,
    pub database: String,
    pub current_user: String,
    pub latency_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ColumnMeta {
    pub name: String,
    pub data_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", content = "value", rename_all = "camelCase")]
pub enum CellValue {
    Null,
    Bool(bool),
    Int(i64),
    BigInt(String),
    Float(f64),
    Decimal(String),
    Text(String),
    Bytes(String),
    Uuid(String),
    Date(String),
    Time(String),
    Timestamp(String),
    Json(serde_json::Value),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryOptions {
    #[serde(default)]
    pub query_id: Option<String>,
    #[serde(default)]
    pub database: Option<String>,
    #[serde(default = "default_max_rows")]
    pub max_rows: usize,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
}

fn default_max_rows() -> usize {
    1000
}

impl Default for QueryOptions {
    fn default() -> Self {
        Self {
            query_id: None,
            database: None,
            max_rows: default_max_rows(),
            timeout_ms: Some(30_000),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MessageLevel {
    Info,
    Warning,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryMessage {
    pub level: MessageLevel,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub batch_index: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub execution_time_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResultSet {
    pub columns: Vec<ColumnMeta>,
    pub rows: Vec<Vec<CellValue>>,
    pub row_count: usize,
    pub rows_affected: Option<u64>,
    pub truncated: bool,
    pub batch_index: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryResult {
    pub query_id: String,
    pub result_sets: Vec<ResultSet>,
    pub messages: Vec<QueryMessage>,
    pub total_rows_affected: u64,
    pub execution_time_ms: u64,
}

// --- Stage 2 metadata models ---

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionCapabilities {
    pub engine: DbEngine,
    pub current_user: String,
    pub is_admin: bool,
    pub can_create_db: bool,
    pub can_drop_any_db: bool,
    pub can_manage_roles: bool,
    pub can_view_activity: bool,
    #[serde(default)]
    pub owned_databases: Vec<String>,
    #[serde(default)]
    pub accessible_databases: Vec<String>,
}

impl ConnectionCapabilities {
    /// Whether the Administration workspace tab should be visible.
    /// Deliberately excludes `can_create_db` so students manage their own DBs from Object Explorer.
    pub fn can_access_admin_panel(&self) -> bool {
        self.is_admin || self.can_manage_roles || self.can_view_activity
    }

    /// Whether the "Databases" subtab inside Administration is visible.
    pub fn can_view_admin_databases(&self) -> bool {
        self.is_admin || self.can_create_db || self.can_drop_any_db
    }

    /// Whether the "Roles & Permissions" subtab inside Administration is visible.
    pub fn can_view_admin_roles(&self) -> bool {
        self.is_admin || self.can_manage_roles
    }

    /// Whether the "Activity Monitor" subtab inside Administration is visible.
    pub fn can_view_admin_activity(&self) -> bool {
        self.is_admin || self.can_view_activity
    }

    /// Whether the user can drop the given database.
    pub fn can_drop_database(&self, db_name: &str, is_system: bool) -> bool {
        if is_system {
            return false;
        }
        self.is_admin
            || self.can_drop_any_db
            || self
                .owned_databases
                .iter()
                .any(|d| d.eq_ignore_ascii_case(db_name))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseInfo {
    pub name: String,
    pub is_system: bool,
    #[serde(default = "default_true")]
    pub has_access: bool,
    #[serde(default)]
    pub is_owner: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub public_connect_allowed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub only_public_connect: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SchemaInfo {
    pub name: String,
    pub is_system: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub can_create: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableInfo {
    pub schema: String,
    pub name: String,
    pub table_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub estimated_rows: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnInfo {
    pub name: String,
    pub data_type: String,
    pub is_nullable: bool,
    pub default_value: Option<String>,
    pub is_primary_key: bool,
    pub is_identity: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity_generation: Option<String>,
    pub max_length: Option<i64>,
    pub numeric_precision: Option<i32>,
    pub numeric_scale: Option<i32>,
    pub ordinal_position: i32,
    #[serde(default)]
    pub comment: Option<String>,
    #[serde(default)]
    pub default_constraint_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForeignKeyInfo {
    pub name: String,
    pub source_schema: String,
    pub source_table: String,
    pub source_column: String,
    pub target_schema: String,
    pub target_table: String,
    pub target_column: String,
    pub on_delete: Option<String>,
    pub on_update: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexInfo {
    pub name: String,
    pub is_unique: bool,
    pub is_primary: bool,
    pub index_type: Option<String>,
    pub columns: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConstraintInfo {
    pub name: String,
    pub constraint_type: String,
    pub definition: Option<String>,
    pub columns: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TriggerInfo {
    pub name: String,
    pub timing: String,
    pub events: Vec<String>,
    pub is_enabled: bool,
    pub definition: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableDefinition {
    pub schema: String,
    pub name: String,
    pub columns: Vec<ColumnInfo>,
    pub primary_key: Vec<String>,
    pub foreign_keys: Vec<ForeignKeyInfo>,
    pub indexes: Vec<IndexInfo>,
    pub constraints: Vec<ConstraintInfo>,
    pub triggers: Vec<TriggerInfo>,
    #[serde(default)]
    pub comment: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewInfo {
    pub schema: String,
    pub name: String,
    pub definition: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineInfo {
    pub schema: String,
    pub name: String,
    pub routine_type: String,
    pub return_type: Option<String>,
    pub arguments: Option<String>,
    pub definition: Option<String>,
}

// --- Script generation models ---

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ObjectKind {
    Table,
    View,
    Function,
    Procedure,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ScriptKind {
    Create,
    Select,
    Insert,
    Update,
    Delete,
    Truncate,
    Drop,
}

// --- Execution plan (EXPLAIN) models ---

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExplainOptions {
    #[serde(default)]
    pub database: Option<String>,
    #[serde(default)]
    pub analyze: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExplainNode {
    pub node_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relation_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub startup_cost: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_cost: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plan_rows: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actual_rows: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actual_time_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub filter: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extra: Option<String>,
    pub children: Vec<ExplainNode>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExplainResult {
    pub engine: DbEngine,
    pub format: String,
    pub raw_plan: String,
    pub nodes: Vec<ExplainNode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub planning_time_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub execution_time_ms: Option<f64>,
}

// --- Editable Data Grid models ---

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SortDirection {
    Asc,
    Desc,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SortSpec {
    pub column: String,
    pub direction: SortDirection,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FilterOperator {
    Eq,
    Neq,
    Gt,
    Gte,
    Lt,
    Lte,
    Contains,
    StartsWith,
    EndsWith,
    IsNull,
    IsNotNull,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilterSpec {
    pub column: String,
    pub operator: FilterOperator,
    #[serde(default)]
    pub value: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableDataRequest {
    #[serde(default)]
    pub database: Option<String>,
    pub schema: String,
    pub table: String,
    #[serde(default = "default_page")]
    pub page: usize,
    #[serde(default = "default_page_size")]
    pub page_size: usize,
    #[serde(default)]
    pub sort: Vec<SortSpec>,
    #[serde(default)]
    pub filters: Vec<FilterSpec>,
}

fn default_page() -> usize {
    1
}

fn default_page_size() -> usize {
    100
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableDataResponse {
    pub schema: String,
    pub table: String,
    pub columns: Vec<ColumnInfo>,
    pub primary_key: Vec<String>,
    pub rows: Vec<Vec<CellValue>>,
    pub total_rows: u64,
    pub page: usize,
    pub page_size: usize,
    pub execution_time_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RowInsert {
    pub values: BTreeMap<String, CellValue>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RowUpdate {
    pub primary_key: BTreeMap<String, CellValue>,
    pub changes: BTreeMap<String, CellValue>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RowDelete {
    pub primary_key: BTreeMap<String, CellValue>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableMutationRequest {
    #[serde(default)]
    pub database: Option<String>,
    pub schema: String,
    pub table: String,
    #[serde(default)]
    pub inserts: Vec<RowInsert>,
    #[serde(default)]
    pub updates: Vec<RowUpdate>,
    #[serde(default)]
    pub deletes: Vec<RowDelete>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableMutationPreview {
    pub statements: Vec<String>,
    pub sql: String,
    pub insert_count: usize,
    pub update_count: usize,
    pub delete_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableMutationResult {
    pub applied: bool,
    pub inserted: u64,
    pub updated: u64,
    pub deleted: u64,
    pub execution_time_ms: u64,
    pub sql: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pg_auto_revoke_policy_parses_all_modes_and_falls_back_safely() {
        assert_eq!(PgAutoRevokePolicy::default(), PgAutoRevokePolicy::All);

        for raw in ["", "all", "ALL", " All ", "true", "TRUE", "1"] {
            assert_eq!(PgAutoRevokePolicy::try_parse(raw), Some(PgAutoRevokePolicy::All));
            assert_eq!(PgAutoRevokePolicy::parse(raw), PgAutoRevokePolicy::All);
        }

        for raw in ["non_superuser", "NON_SUPERUSER", " Non_Superuser "] {
            assert_eq!(
                PgAutoRevokePolicy::try_parse(raw),
                Some(PgAutoRevokePolicy::NonSuperuser)
            );
            assert_eq!(
                PgAutoRevokePolicy::parse(raw),
                PgAutoRevokePolicy::NonSuperuser
            );
        }

        for raw in ["off", "OFF", " false ", "FALSE", "0"] {
            assert_eq!(PgAutoRevokePolicy::try_parse(raw), Some(PgAutoRevokePolicy::Off));
            assert_eq!(PgAutoRevokePolicy::parse(raw), PgAutoRevokePolicy::Off);
        }

        // Invalid values return None from try_parse and fall back safely to All in parse()
        for invalid in ["invalid", "disabled", "yes", "2", "superuser"] {
            assert_eq!(PgAutoRevokePolicy::try_parse(invalid), None);
            assert_eq!(PgAutoRevokePolicy::parse(invalid), PgAutoRevokePolicy::All);
        }

        // Decision matrix
        assert!(PgAutoRevokePolicy::All.should_revoke(true));
        assert!(PgAutoRevokePolicy::All.should_revoke(false));
        assert!(!PgAutoRevokePolicy::NonSuperuser.should_revoke(true));
        assert!(PgAutoRevokePolicy::NonSuperuser.should_revoke(false));
        assert!(!PgAutoRevokePolicy::Off.should_revoke(true));
        assert!(!PgAutoRevokePolicy::Off.should_revoke(false));
    }
}
