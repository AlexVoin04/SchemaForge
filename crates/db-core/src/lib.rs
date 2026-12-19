pub mod ddl;
pub mod driver;
pub mod drivers;
pub mod error;
pub mod models;
pub mod security;
pub mod sql;

use std::sync::{Arc, Once};

pub use ddl::{
    diff_diagram, diff_table, generate_diagram_ddl, generate_full_create_ddl,
    preview_diagram_diff, preview_table_diff, CheckConstraintSpec, ColumnAlterDiff, ColumnRename,
    ColumnSpec, DdlApplyResult, DdlDiffSummary, DdlPreviewResult, DdlWarning, DdlWarningSeverity,
    DiagramDiff, DroppedColumn, ForeignKeyAction, ForeignKeySpec, IdentityStrategy, IndexSpec,
    PrimaryKeySpec, TableAlterDiff, TableDiff, TableRef, TableSpec, UniqueConstraintSpec,
};
pub use driver::DatabaseDriver;
pub use drivers::{MssqlDriver, PostgresDriver};
pub use error::DbError;
pub use models::{
    CellValue, ColumnInfo, ColumnMeta, ConnectionConfig, ConstraintInfo, DatabaseInfo, DbEngine,
    ExplainNode, ExplainOptions, ExplainResult, FilterOperator, FilterSpec, ForeignKeyInfo,
    IndexInfo, MessageLevel, MssqlAuthMode, ObjectKind, QueryMessage, QueryOptions, QueryResult,
    ResultSet, RoutineInfo, RowDelete, RowInsert, RowUpdate, SchemaInfo, ScriptKind, SecretString,
    ServerInfo, SortDirection, SortSpec, SslMode, TableDataRequest, TableDataResponse,
    TableDefinition, TableInfo, TableMutationPreview, TableMutationRequest, TableMutationResult,
    TriggerInfo, ViewInfo,
};
pub use security::{quote_identifier, quote_qualified_name, AllowedHosts};
pub use sql::{
    build_mutations, build_select_page_query, generate_routine_script, generate_table_script,
    generate_view_script, offset_to_line_col, split_batches, ParsedBatch,
};

static CRYPTO_INIT: Once = Once::new();

/// Returns the `ring`-backed `rustls` crypto provider.
/// Allowed deprecated warning because we intentionally avoid `aws-lc-rs`
/// (CMake/NASM C dependency) for clean cross-platform pure-Rust builds.
#[allow(deprecated)]
pub(crate) fn ring_crypto_provider() -> rustls::crypto::CryptoProvider {
    rustls::crypto::ring::default_provider()
}

/// Ensures the process-wide `rustls` crypto provider (`ring`) is installed once.
pub fn ensure_crypto_provider() {
    CRYPTO_INIT.call_once(|| {
        let _ = ring_crypto_provider().install_default();
    });
}

/// Validates target host against `allowed_hosts` (including DNS checks when applicable)
/// and instantiates the corresponding pure-Rust database driver.
pub async fn create_driver(
    config: ConnectionConfig,
    allowed_hosts: &AllowedHosts,
) -> Result<Arc<dyn DatabaseDriver>, DbError> {
    allowed_hosts
        .validate_host_and_dns(&config.host, config.port)
        .await?;

    match config.engine {
        DbEngine::Postgres => Ok(Arc::new(PostgresDriver::new(config)?)),
        DbEngine::Mssql => Ok(Arc::new(MssqlDriver::new(config).await?)),
    }
}
