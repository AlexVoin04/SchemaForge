pub mod admin;
pub mod ddl;
pub mod driver;
pub mod drivers;
pub mod error;
pub mod models;
pub mod security;
pub mod sql;
pub mod transfer;

use std::sync::{Arc, Once};

pub use admin::{
    build_bulk_role_sql, build_change_own_password_sql, build_create_database_sql,
    build_create_role_sql, build_drop_database_sql, build_drop_role_sql, build_permission_sql,
    build_reset_password_sql, build_student_role_bootstrap_sql, build_student_setup_plan,
    describe_mssql_password_error, export_credentials_xlsx_bytes, generate_group_logins,
    generate_secure_password, is_mssql_invalid_old_password_error, is_role_deletable,
    is_system_role, quote_password_literal, resolve_pad_width, sanitize_export_group_stem,
    sanitize_secret_from_message, student_setup_skip_reason, validate_group_name,
    validate_password_value, validate_separator, ActivitySession, BulkCreateItemStatus,
    BulkCreateRoleResultItem, BulkCreateRolesRequest, BulkCreateRolesResponse,
    ChangeOwnPasswordRequest, ChangeOwnPasswordResponse, ConflictPolicy, CreateDatabaseRequest,
    CreateRoleRequest, CredentialExportEntry, DropDatabaseRequest, DropRoleRequest,
    ExportCredentialsXlsxRequest, PasswordMode, PermissionAction, PermissionEntry,
    PermissionRequest, PermissionTargetKind, ResetPasswordItemResult, ResetPasswordItemStatus,
    ResetPasswordRequest, ResetPasswordResponse, RoleInfo, ServerMetadata,
    StudentSetupApplyResponse, StudentSetupPreviewResponse, StudentSetupRequest,
    StudentSetupSkippedLogin, StudentSetupStepResult, DEFAULT_TEMP_PASSWORD, MASKED_PASSWORD,
    MAX_BULK_CREATE_COUNT,
};
pub use ddl::{
    diff_diagram, diff_table, generate_diagram_ddl, generate_full_create_ddl,
    preview_diagram_diff, preview_table_diff, CheckConstraintSpec, ColumnAlterDiff, ColumnRename,
    ColumnSpec, DdlApplyResult, DdlDiffSummary, DdlPreviewResult, DdlWarning, DdlWarningSeverity,
    DiagramDiff, DroppedColumn, ForeignKeyAction, ForeignKeySpec, IdentityStrategy, IndexSpec,
    PrimaryKeySpec, TableAlterDiff, TableDiff, TableRef, TableSpec, UniqueConstraintSpec,
};
pub use driver::{
    BulkInsertError, BulkInsertOutcome, BulkInsertProgress, DatabaseDriver, RowStreamEvent,
};
pub use drivers::{MssqlDriver, PostgresDriver};
pub use error::DbError;
pub use models::{
    CellValue, ColumnInfo, ColumnMeta, ConnectionCapabilities, ConnectionConfig, ConstraintInfo,
    DatabaseInfo, DbEngine, ExplainNode, ExplainOptions, ExplainResult, FilterOperator, FilterSpec,
    ForeignKeyInfo, IndexInfo, MessageLevel, MssqlAuthMode, ObjectKind, PgAutoRevokePolicy,
    QueryMessage, QueryOptions, QueryResult, ResultSet, RoutineInfo, RowDelete, RowInsert,
    RowUpdate, SchemaInfo, ScriptKind, SecretString, ServerInfo, SortDirection, SortSpec, SslMode,
    TableDataRequest, TableDataResponse, TableDefinition, TableInfo, TableMutationPreview,
    TableMutationRequest, TableMutationResult, TriggerInfo, ViewInfo,
};
pub use security::{quote_identifier, quote_qualified_name, AllowedHosts};
pub use sql::{
    build_mutations, build_select_page_query, extract_pg_create_database_name,
    generate_routine_script, generate_table_script, generate_view_script, offset_to_line_col,
    split_batches, ParsedBatch,
};
pub use transfer::{
    build_export_filename, build_split_schema_ddl, cell_to_csv_string, cell_to_json_value,
    coerce_import_cell, decode_text_bytes, detect_csv_delimiter, format_csv_chunk,
    format_row_json_object, format_sql_insert_chunk, infer_columns, parse_import_bytes,
    sanitize_xlsx_sheet_name, topological_sort_tables, ExportFormat, ExportRequest, ExportSource,
    ImportFormat, ImportParseOptions, ImportPreviewResult, InferredColumn, JsonExportMode,
    ParsedImportData, SqlExportMode, TextEncoding, TopoSortResult, XlsxExportWriter,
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
/// and instantiates the corresponding pure-Rust database driver using default PostgreSQL
/// auto-revoke policy (`PgAutoRevokePolicy::All`).
pub async fn create_driver(
    config: ConnectionConfig,
    allowed_hosts: &AllowedHosts,
) -> Result<Arc<dyn DatabaseDriver>, DbError> {
    create_driver_with_pg_policy(config, allowed_hosts, PgAutoRevokePolicy::default()).await
}

/// Validates target host against `allowed_hosts` (including DNS checks when applicable)
/// and instantiates the corresponding pure-Rust database driver with an explicit PostgreSQL
/// `PG_AUTO_REVOKE_PUBLIC_CONNECT` policy.
pub async fn create_driver_with_pg_policy(
    config: ConnectionConfig,
    allowed_hosts: &AllowedHosts,
    pg_auto_revoke_policy: PgAutoRevokePolicy,
) -> Result<Arc<dyn DatabaseDriver>, DbError> {
    allowed_hosts
        .validate_host_and_dns(&config.host, config.port)
        .await?;

    match config.engine {
        DbEngine::Postgres => Ok(Arc::new(PostgresDriver::with_auto_revoke_policy(
            config,
            pg_auto_revoke_policy,
        )?)),
        DbEngine::Mssql => Ok(Arc::new(MssqlDriver::new(config).await?)),
    }
}
