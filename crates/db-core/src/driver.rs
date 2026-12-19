use async_trait::async_trait;

use crate::error::DbError;
use crate::models::{
    DatabaseInfo, DbEngine, QueryOptions, QueryResult, SchemaInfo, ServerInfo, TableInfo,
};

#[async_trait]
pub trait DatabaseDriver: Send + Sync {
    fn engine(&self) -> DbEngine;

    async fn test_connection(&self) -> Result<ServerInfo, DbError>;

    async fn execute_query(&self, sql: &str, options: QueryOptions) -> Result<QueryResult, DbError>;

    async fn cancel_query(&self, query_id: &str) -> Result<bool, DbError>;

    async fn close(&self) -> Result<(), DbError>;

    // --- Stage 2 metadata hooks ---

    async fn list_databases(&self) -> Result<Vec<DatabaseInfo>, DbError> {
        Err(DbError::Unsupported(format!(
            "list_databases is not yet implemented for {}",
            self.engine()
        )))
    }

    async fn list_schemas(&self) -> Result<Vec<SchemaInfo>, DbError> {
        Err(DbError::Unsupported(format!(
            "list_schemas is not yet implemented for {}",
            self.engine()
        )))
    }

    async fn list_tables(&self, _schema: &str) -> Result<Vec<TableInfo>, DbError> {
        Err(DbError::Unsupported(format!(
            "list_tables is not yet implemented for {}",
            self.engine()
        )))
    }
}
