use async_trait::async_trait;

use crate::error::DbError;
use crate::models::{
    DatabaseInfo, DbEngine, ExplainOptions, ExplainResult, QueryOptions, QueryResult, RoutineInfo,
    SchemaInfo, ServerInfo, TableDataRequest, TableDataResponse, TableDefinition, TableInfo,
    TableMutationPreview, TableMutationRequest, TableMutationResult, ViewInfo,
};

#[async_trait]
pub trait DatabaseDriver: Send + Sync {
    fn engine(&self) -> DbEngine;

    async fn test_connection(&self) -> Result<ServerInfo, DbError>;

    async fn execute_query(&self, sql: &str, options: QueryOptions) -> Result<QueryResult, DbError>;

    async fn cancel_query(&self, query_id: &str) -> Result<bool, DbError>;

    async fn close(&self) -> Result<(), DbError>;

    // --- Stage 2: Metadata Introspection (lazy by levels) ---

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
}
