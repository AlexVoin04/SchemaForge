use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;

use crate::admin::{
    ActivitySession, CreateDatabaseRequest, CreateRoleRequest, DropDatabaseRequest,
    DropRoleRequest, PermissionEntry, PermissionRequest, RoleInfo, StudentSetupStepResult,
};
use crate::error::DbError;
use crate::models::{
    CellValue, ColumnInfo, ColumnMeta, ConnectionCapabilities, DatabaseInfo, DbEngine,
    ExplainOptions, ExplainResult, QueryOptions, QueryResult, RoutineInfo, SchemaInfo,
    SecretString, ServerInfo, TableDataRequest, TableDataResponse, TableDefinition, TableInfo,
    TableMutationPreview, TableMutationRequest, TableMutationResult, ViewInfo,
};

#[derive(Debug, Clone)]
pub enum RowStreamEvent {
    Columns(Vec<ColumnMeta>),
    Rows(Vec<Vec<CellValue>>),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkInsertProgress {
    pub processed_rows: usize,
    pub inserted_rows: usize,
    pub total_rows: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkInsertError {
    pub row_number: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub column: Option<String>,
    pub message: String,
    pub rolled_back: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkInsertOutcome {
    pub inserted_rows: usize,
    pub execution_time_ms: u64,
}

#[async_trait]
pub trait DatabaseDriver: Send + Sync {
    fn engine(&self) -> DbEngine;

    async fn test_connection(&self) -> Result<ServerInfo, DbError>;

    async fn execute_query(&self, sql: &str, options: QueryOptions) -> Result<QueryResult, DbError>;

    async fn cancel_query(&self, query_id: &str) -> Result<bool, DbError>;

    async fn close(&self) -> Result<(), DbError>;

    // --- Stage 2: Metadata Introspection (lazy by levels) ---

    async fn get_capabilities(&self) -> Result<ConnectionCapabilities, DbError> {
        Err(DbError::Unsupported(format!(
            "get_capabilities is not implemented for {}",
            self.engine()
        )))
    }

    async fn list_databases(&self) -> Result<Vec<DatabaseInfo>, DbError> {
        Err(DbError::Unsupported(format!(
            "list_databases is not implemented for {}",
            self.engine()
        )))
    }

    async fn list_schemas(&self, _database: Option<&str>) -> Result<Vec<SchemaInfo>, DbError> {
        Err(DbError::Unsupported(format!(
            "list_schemas is not implemented for {}",
            self.engine()
        )))
    }

    async fn list_tables(
        &self,
        _database: Option<&str>,
        _schema: &str,
    ) -> Result<Vec<TableInfo>, DbError> {
        Err(DbError::Unsupported(format!(
            "list_tables is not implemented for {}",
            self.engine()
        )))
    }

    async fn get_table_details(
        &self,
        _database: Option<&str>,
        _schema: &str,
        _table: &str,
    ) -> Result<TableDefinition, DbError> {
        Err(DbError::Unsupported(format!(
            "get_table_details is not implemented for {}",
            self.engine()
        )))
    }

    async fn list_views(
        &self,
        _database: Option<&str>,
        _schema: &str,
    ) -> Result<Vec<ViewInfo>, DbError> {
        Err(DbError::Unsupported(format!(
            "list_views is not implemented for {}",
            self.engine()
        )))
    }

    async fn list_routines(
        &self,
        _database: Option<&str>,
        _schema: &str,
    ) -> Result<Vec<RoutineInfo>, DbError> {
        Err(DbError::Unsupported(format!(
            "list_routines is not implemented for {}",
            self.engine()
        )))
    }

    // --- Stage 2: Execution Plan ---

    async fn explain_query(
        &self,
        _sql: &str,
        _options: ExplainOptions,
    ) -> Result<ExplainResult, DbError> {
        Err(DbError::Unsupported(format!(
            "explain_query is not implemented for {}",
            self.engine()
        )))
    }

    // --- Stage 2: Editable Data Grid ---

    async fn fetch_table_data(
        &self,
        _req: &TableDataRequest,
    ) -> Result<TableDataResponse, DbError> {
        Err(DbError::Unsupported(format!(
            "fetch_table_data is not implemented for {}",
            self.engine()
        )))
    }

    async fn preview_table_mutations(
        &self,
        _req: &TableMutationRequest,
    ) -> Result<TableMutationPreview, DbError> {
        Err(DbError::Unsupported(format!(
            "preview_table_mutations is not implemented for {}",
            self.engine()
        )))
    }

    async fn apply_table_mutations(
        &self,
        _req: &TableMutationRequest,
    ) -> Result<TableMutationResult, DbError> {
        Err(DbError::Unsupported(format!(
            "apply_table_mutations is not implemented for {}",
            self.engine()
        )))
    }

    // --- Stage 3: Transactional DDL execution ---

    async fn execute_ddl_transaction(
        &self,
        _database: Option<&str>,
        _statements: &[String],
    ) -> Result<u64, DbError> {
        Err(DbError::Unsupported(format!(
            "execute_ddl_transaction is not implemented for {}",
            self.engine()
        )))
    }

    // --- Stage 4: Streaming Export & Transactional Bulk Import ---

    /// Streams rows incrementally from `sql` into `tx` in bounded chunks without
    /// buffering the entire result set in memory.
    async fn stream_query_rows(
        &self,
        _sql: &str,
        _database: Option<&str>,
        _tx: mpsc::Sender<Result<RowStreamEvent, DbError>>,
    ) -> Result<(), DbError> {
        Err(DbError::Unsupported(format!(
            "stream_query_rows is not implemented for {}",
            self.engine()
        )))
    }

    /// Executes optional `pre_create_statements` and inserts `rows` in batches inside a single
    /// transaction. On row error, rolls back the entire transaction and reports exact 1-based row number.
    #[allow(clippy::too_many_arguments)]
    async fn bulk_insert_rows(
        &self,
        _database: Option<&str>,
        _schema: &str,
        _table: &str,
        _columns: &[ColumnInfo],
        _rows: &[Vec<CellValue>],
        _pre_create_statements: &[String],
        _progress_tx: Option<mpsc::Sender<BulkInsertProgress>>,
    ) -> Result<Result<BulkInsertOutcome, BulkInsertError>, DbError> {
        Err(DbError::Unsupported(format!(
            "bulk_insert_rows is not implemented for {}",
            self.engine()
        )))
    }

    // --- Stage 4: Administration (Databases, Roles/Permissions, Activity Monitor) ---

    async fn create_database(&self, _req: &CreateDatabaseRequest) -> Result<String, DbError> {
        Err(DbError::Unsupported(format!(
            "create_database is not implemented for {}",
            self.engine()
        )))
    }

    async fn drop_database(&self, _req: &DropDatabaseRequest) -> Result<String, DbError> {
        Err(DbError::Unsupported(format!(
            "drop_database is not implemented for {}",
            self.engine()
        )))
    }

    async fn list_roles(&self, _database: Option<&str>) -> Result<Vec<RoleInfo>, DbError> {
        Err(DbError::Unsupported(format!(
            "list_roles is not implemented for {}",
            self.engine()
        )))
    }

    async fn create_role(&self, _req: &CreateRoleRequest) -> Result<String, DbError> {
        Err(DbError::Unsupported(format!(
            "create_role is not implemented for {}",
            self.engine()
        )))
    }

    async fn drop_role(&self, _req: &DropRoleRequest) -> Result<String, DbError> {
        Err(DbError::Unsupported(format!(
            "drop_role is not implemented for {}",
            self.engine()
        )))
    }

    async fn list_permissions(
        &self,
        _database: Option<&str>,
        _schema: Option<&str>,
        _table: Option<&str>,
    ) -> Result<Vec<PermissionEntry>, DbError> {
        Err(DbError::Unsupported(format!(
            "list_permissions is not implemented for {}",
            self.engine()
        )))
    }

    async fn apply_permission(&self, _req: &PermissionRequest) -> Result<String, DbError> {
        Err(DbError::Unsupported(format!(
            "apply_permission is not implemented for {}",
            self.engine()
        )))
    }

    async fn list_activity(&self) -> Result<Vec<ActivitySession>, DbError> {
        Err(DbError::Unsupported(format!(
            "list_activity is not implemented for {}",
            self.engine()
        )))
    }

    async fn cancel_backend_session(&self, _pid: i32) -> Result<bool, DbError> {
        Err(DbError::Unsupported(format!(
            "cancel_backend_session is not implemented for {}",
            self.engine()
        )))
    }

    async fn terminate_backend_session(&self, _pid: i32) -> Result<bool, DbError> {
        Err(DbError::Unsupported(format!(
            "terminate_backend_session is not implemented for {}",
            self.engine()
        )))
    }

    /// Executes a sequence of administrative statements (in `master` for SQL Server,
    /// or the default maintenance database for PostgreSQL) and returns per-step outcomes.
    async fn execute_admin_steps(
        &self,
        _statements: &[String],
    ) -> Result<Vec<StudentSetupStepResult>, DbError> {
        Err(DbError::Unsupported(format!(
            "execute_admin_steps is not implemented for {}",
            self.engine()
        )))
    }

    /// Executes sensitive DDL statements (e.g. CREATE LOGIN / ALTER LOGIN / ALTER ROLE PASSWORD)
    /// without echoing SQL text in logs, traces, or error responses.
    async fn execute_secret_ddl(&self, _statements: &[String]) -> Result<(), DbError> {
        Err(DbError::Unsupported(format!(
            "execute_secret_ddl is not implemented for {}",
            self.engine()
        )))
    }

    /// Re-authenticates against the database server using a dedicated short-lived connection
    /// with the active connection's host/port/database/TLS settings and the provided current
    /// password. Used to verify the current password before changing it on engines (such as
    /// PostgreSQL) whose `ALTER ROLE ... WITH PASSWORD` does not check the old password.
    async fn verify_current_password(
        &self,
        _username: &str,
        _current_password: &SecretString,
    ) -> Result<(), DbError> {
        Err(DbError::Unsupported(format!(
            "verify_current_password is not implemented for {}",
            self.engine()
        )))
    }

    /// Updates the in-memory password stored by the driver and refreshes its connection pool(s)
    /// after a user successfully changes their own password so subsequent pool connections do not
    /// fail with stale credentials.
    async fn update_session_password(&self, _new_password: &SecretString) -> Result<(), DbError> {
        Ok(())
    }
}
