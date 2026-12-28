use std::collections::HashMap;
use std::fmt;
use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use chrono::{DateTime, NaiveDate, NaiveDateTime, NaiveTime, Utc};
use deadpool_postgres::{
    Config as PoolConfig, ManagerConfig, Pool, PoolConfig as DeadpoolPoolConfig, RecyclingMethod,
    Runtime, Timeouts,
};
use futures_util::{pin_mut, TryStreamExt};
use rust_decimal::Decimal;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{
    ClientConfig, DigitallySignedStruct, Error as RustlsError, RootCertStore, SignatureScheme,
};
use tokio::sync::RwLock;
use tokio_postgres::error::ErrorPosition;
use tokio_postgres::types::{ToSql, Type};
use tokio_postgres::{CancelToken, NoTls, Row};
use tokio_postgres_rustls::MakeRustlsConnect;
use uuid::Uuid;

use crate::admin::{
    build_create_database_sql, build_create_role_sql, build_drop_database_sql, build_drop_role_sql,
    build_permission_sql, is_role_deletable, is_system_role, sanitize_secret_from_message,
    ActivitySession, CreateDatabaseRequest, CreateRoleRequest, DropDatabaseRequest,
    DropRoleRequest, PermissionEntry, PermissionRequest, RoleInfo, StudentSetupStepResult,
};
use crate::driver::{
    BulkInsertError, BulkInsertOutcome, BulkInsertProgress, DatabaseDriver, RowStreamEvent,
};
use crate::error::DbError;
use crate::models::{
    CellValue, ColumnInfo, ColumnMeta, ConnectionCapabilities, ConnectionConfig, ConstraintInfo,
    DatabaseInfo, DbEngine, ExplainOptions, ExplainResult, ForeignKeyInfo, IndexInfo, MessageLevel,
    PgAutoRevokePolicy, QueryMessage, QueryOptions, QueryResult, ResultSet, RoutineInfo,
    SchemaInfo, SecretString, ServerInfo, SslMode, TableDataRequest, TableDataResponse,
    TableDefinition, TableInfo, TableMutationPreview, TableMutationRequest, TableMutationResult,
    TriggerInfo, ViewInfo,
};
use crate::security::{quote_identifier, quote_qualified_name};
use crate::sql::crud_gen::{
    decode_hex_bytes, is_valid_pg_numeric_str, param_placeholder_with_cast, pg_param_kind,
    PgParamKind,
};
use crate::sql::{
    build_mutations, build_select_page_query, extract_pg_create_database_name, offset_to_line_col,
    parse_pg_explain_json, split_batches, MutationKind, ParsedBatch, SqlParam,
};
use crate::{ensure_crypto_provider, ring_crypto_provider};

/// Server certificate verifier that skips CA chain validation while still
/// verifying TLS handshake signatures using the `ring` crypto provider.
/// Used only when `SslMode::Prefer` or `SslMode::Require` (matching libpq
/// semantics for self-signed educational/lab servers).
#[derive(Debug)]
struct NoCertificateVerification {
    provider: Arc<rustls::crypto::CryptoProvider>,
}

impl NoCertificateVerification {
    fn new() -> Self {
        Self {
            provider: Arc::new(ring_crypto_provider()),
        }
    }
}

impl ServerCertVerifier for NoCertificateVerification {
    fn verify_server_cert(
        &self,
        _end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, RustlsError> {
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, RustlsError> {
        rustls::crypto::verify_tls12_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, RustlsError> {
        rustls::crypto::verify_tls13_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}

#[derive(Clone)]
enum PgTlsMode {
    Disabled,
    Rustls(MakeRustlsConnect),
}

impl fmt::Debug for PgTlsMode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            PgTlsMode::Disabled => f.write_str("Disabled"),
            PgTlsMode::Rustls(_) => f.write_str("Rustls"),
        }
    }
}

fn build_tls_mode(ssl_mode: SslMode) -> Result<PgTlsMode, DbError> {
    if ssl_mode == SslMode::Disable {
        return Ok(PgTlsMode::Disabled);
    }

    ensure_crypto_provider();

    let tls_config = match ssl_mode {
        SslMode::Disable => unreachable!(),
        SslMode::Prefer | SslMode::Require => {
            ClientConfig::builder_with_provider(Arc::new(ring_crypto_provider()))
                .with_safe_default_protocol_versions()
                .map_err(|e| DbError::Internal(format!("TLS protocol init failed: {e}")))?
                .dangerous()
                .with_custom_certificate_verifier(Arc::new(NoCertificateVerification::new()))
                .with_no_client_auth()
        }
        SslMode::VerifyCa | SslMode::VerifyFull => {
            let mut root_store = RootCertStore::empty();
            let native = rustls_native_certs::load_native_certs();
            for cert in native.certs {
                let _ = root_store.add(cert);
            }
            root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());

            ClientConfig::builder_with_provider(Arc::new(ring_crypto_provider()))
                .with_safe_default_protocol_versions()
                .map_err(|e| DbError::Internal(format!("TLS protocol init failed: {e}")))?
                .with_root_certificates(root_store)
                .with_no_client_auth()
        }
    };

    Ok(PgTlsMode::Rustls(MakeRustlsConnect::new(tls_config)))
}

fn create_pg_pool(
    config: &ConnectionConfig,
    database: &str,
    tls: &PgTlsMode,
) -> Result<Pool, DbError> {
    let mut pg_cfg = PoolConfig::new();
    pg_cfg.host = Some(config.host.clone());
    pg_cfg.port = Some(config.port);
    pg_cfg.dbname = Some(if database.is_empty() {
        "postgres".to_string()
    } else {
        database.to_string()
    });
    if !config.username.is_empty() {
        pg_cfg.user = Some(config.username.clone());
    }
    if let Some(pwd) = &config.password {
        pg_cfg.password = Some(pwd.expose_secret().to_string());
    }
    if !config.application_name.is_empty() {
        pg_cfg.application_name = Some(config.application_name.clone());
    }

    let timeout = Duration::from_secs(config.connect_timeout_secs.max(1));
    pg_cfg.connect_timeout = Some(timeout);
    pg_cfg.ssl_mode = Some(match config.ssl_mode {
        SslMode::Disable => deadpool_postgres::SslMode::Disable,
        SslMode::Prefer => deadpool_postgres::SslMode::Prefer,
        SslMode::Require | SslMode::VerifyCa | SslMode::VerifyFull => {
            deadpool_postgres::SslMode::Require
        }
    });
    pg_cfg.manager = Some(ManagerConfig {
        recycling_method: RecyclingMethod::Fast,
    });
    pg_cfg.pool = Some(DeadpoolPoolConfig {
        max_size: 8,
        timeouts: Timeouts {
            wait: Some(timeout),
            create: Some(timeout),
            recycle: Some(Duration::from_secs(5)),
        },
        ..Default::default()
    });

    match tls {
        PgTlsMode::Disabled => pg_cfg.create_pool(Some(Runtime::Tokio1), NoTls),
        PgTlsMode::Rustls(connector) => {
            pg_cfg.create_pool(Some(Runtime::Tokio1), connector.clone())
        }
    }
    .map_err(|e| DbError::PoolError(e.to_string()))
}

struct CancelGuard {
    query_id: String,
    active: Arc<RwLock<HashMap<String, CancelToken>>>,
}

impl Drop for CancelGuard {
    fn drop(&mut self) {
        let query_id = std::mem::take(&mut self.query_id);
        let active = Arc::clone(&self.active);
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(async move {
                active.write().await.remove(&query_id);
            });
        }
    }
}

pub struct PostgresDriver {
    base_config: RwLock<ConnectionConfig>,
    default_database: String,
    pools: RwLock<HashMap<String, Pool>>,
    tls: PgTlsMode,
    active_cancels: Arc<RwLock<HashMap<String, CancelToken>>>,
    auto_revoke_policy: PgAutoRevokePolicy,
}

impl PostgresDriver {
    pub fn new(config: ConnectionConfig) -> Result<Self, DbError> {
        Self::with_auto_revoke_policy(config, PgAutoRevokePolicy::default())
    }

    pub fn with_auto_revoke_policy(
        config: ConnectionConfig,
        auto_revoke_policy: PgAutoRevokePolicy,
    ) -> Result<Self, DbError> {
        let tls = build_tls_mode(config.ssl_mode)?;
        let default_database = if config.database.is_empty() {
            "postgres".to_string()
        } else {
            config.database.clone()
        };
        let pool = create_pg_pool(&config, &default_database, &tls)?;
        let mut pools = HashMap::new();
        pools.insert(default_database.clone(), pool);

        Ok(Self {
            base_config: RwLock::new(config),
            default_database,
            pools: RwLock::new(pools),
            tls,
            active_cancels: Arc::new(RwLock::new(HashMap::new())),
            auto_revoke_policy,
        })
    }

    async fn pool_for_db(&self, database: Option<&str>) -> Result<Pool, DbError> {
        let target_db = database
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&self.default_database);

        if let Some(pool) = self.pools.read().await.get(target_db) {
            return Ok(pool.clone());
        }

        let cfg_snapshot = self.base_config.read().await.clone();
        let mut pools = self.pools.write().await;
        if let Some(pool) = pools.get(target_db) {
            return Ok(pool.clone());
        }

        let new_pool = create_pg_pool(&cfg_snapshot, target_db, &self.tls)?;
        pools.insert(target_db.to_string(), new_pool.clone());
        Ok(new_pool)
    }

    async fn send_cancel(&self, token: CancelToken) -> Result<(), DbError> {
        let res = match &self.tls {
            PgTlsMode::Disabled => token.cancel_query(NoTls).await,
            PgTlsMode::Rustls(connector) => token.cancel_query(connector.clone()).await,
        };
        res.map_err(|e| DbError::ConnectionFailed(format!("failed to cancel query: {e}")))
    }
}

/// Builds a direct, non-pooled `tokio_postgres::Config` for verifying the user's current password
/// against the exact same server (`host`, `port`, `database`, `ssl_mode`) before executing
/// `ALTER ROLE ... WITH PASSWORD`.
pub(crate) fn build_pg_reauth_config(
    base_cfg: &ConnectionConfig,
    database: &str,
    fallback_username: &str,
    current_password: &SecretString,
) -> Result<(tokio_postgres::Config, Duration), DbError> {
    if current_password.is_empty() {
        return Err(DbError::InvalidConfig(
            "Current password must not be empty".to_string(),
        ));
    }

    let auth_user = if !base_cfg.username.trim().is_empty() {
        base_cfg.username.trim()
    } else {
        fallback_username.trim()
    };
    if auth_user.is_empty() {
        return Err(DbError::AuthenticationFailed(
            "Username is required to verify current password".to_string(),
        ));
    }

    let dbname = if database.trim().is_empty() {
        "postgres"
    } else {
        database.trim()
    };

    let timeout = Duration::from_secs(base_cfg.connect_timeout_secs.clamp(2, 15));
    let mut cfg = tokio_postgres::Config::new();
    cfg.host(&base_cfg.host);
    cfg.port(base_cfg.port);
    cfg.dbname(dbname);
    cfg.user(auth_user);
    cfg.password(current_password.expose_secret());
    if !base_cfg.application_name.is_empty() {
        cfg.application_name(&base_cfg.application_name);
    }
    cfg.connect_timeout(timeout);
    cfg.ssl_mode(match base_cfg.ssl_mode {
        SslMode::Disable => tokio_postgres::config::SslMode::Disable,
        SslMode::Prefer => tokio_postgres::config::SslMode::Prefer,
        SslMode::Require | SslMode::VerifyCa | SslMode::VerifyFull => {
            tokio_postgres::config::SslMode::Require
        }
    });

    Ok((cfg, timeout))
}

fn sanitize_pg_auth_error(err: DbError, secret: &str) -> DbError {
    match err {
        DbError::AuthenticationFailed(msg) => {
            DbError::AuthenticationFailed(sanitize_secret_from_message(&msg, &[secret]))
        }
        DbError::ConnectionFailed(msg) => {
            DbError::ConnectionFailed(sanitize_secret_from_message(&msg, &[secret]))
        }
        DbError::InvalidConfig(msg) => {
            DbError::InvalidConfig(sanitize_secret_from_message(&msg, &[secret]))
        }
        DbError::QueryFailed {
            message,
            code,
            detail,
            hint,
            position,
            line,
            column,
        } => DbError::QueryFailed {
            message: sanitize_secret_from_message(&message, &[secret]),
            code,
            detail: detail.map(|d| sanitize_secret_from_message(&d, &[secret])),
            hint: hint.map(|h| sanitize_secret_from_message(&h, &[secret])),
            position,
            line,
            column,
        },
        other => other,
    }
}

fn format_error_chain(err: &(dyn std::error::Error + 'static)) -> String {
    let mut parts: Vec<String> = Vec::new();
    let mut current: Option<&(dyn std::error::Error + 'static)> = Some(err);
    while let Some(e) = current {
        let text = e.to_string();
        if !text.is_empty() && !parts.iter().any(|p| p == &text) {
            parts.push(text);
        }
        current = e.source();
    }
    if parts.is_empty() {
        err.to_string()
    } else {
        parts.join(": ")
    }
}

fn parse_serializing_param_index(msg: &str) -> Option<usize> {
    let marker = "error serializing parameter ";
    let idx = msg.find(marker)?;
    let rest = &msg[idx + marker.len()..];
    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse::<usize>().ok()
}

fn map_pg_error(err: tokio_postgres::Error) -> DbError {
    map_pg_error_in_batch(err, None)
}

fn map_pg_error_with_params(err: tokio_postgres::Error, params: &[SqlParam]) -> DbError {
    if let Some(db_err) = err.as_db_error() {
        let code = db_err.code().code().to_string();
        let mapped = map_pg_error(err);
        let is_data_err = matches!(
            code.as_str(),
            "22P02" | "22007" | "22008" | "22003" | "22001" | "22P03" | "22023"
        );
        if is_data_err && params.len() == 1 {
            if let DbError::QueryFailed {
                message,
                code,
                detail,
                hint,
                position,
                line,
                column,
            } = mapped
            {
                let p = &params[0];
                let enriched = if !p.column_name.is_empty() && !message.contains(&p.column_name) {
                    format!(
                        "Invalid value for column \"{}\" ({}): {}",
                        p.column_name, p.data_type, message
                    )
                } else {
                    message
                };
                return DbError::QueryFailed {
                    message: enriched,
                    code,
                    detail,
                    hint,
                    position,
                    line,
                    column,
                };
            }
        }
        return mapped;
    }

    let full_msg = format_error_chain(&err);
    if let Some(param_idx) = parse_serializing_param_index(&full_msg) {
        if let Some(p) = params.get(param_idx) {
            return DbError::InvalidConfig(format!(
                "Invalid value for column \"{}\" ({}): {}",
                p.column_name, p.data_type, full_msg
            ));
        }
        return DbError::InvalidConfig(full_msg);
    }

    if full_msg.to_lowercase().contains("password authentication failed") {
        DbError::AuthenticationFailed(full_msg)
    } else {
        DbError::ConnectionFailed(full_msg)
    }
}

fn map_pg_error_in_batch(err: tokio_postgres::Error, batch: Option<&ParsedBatch>) -> DbError {
    if let Some(db_err) = err.as_db_error() {
        let code = db_err.code().code().to_string();
        if code == "28P01" || code == "28000" {
            return DbError::AuthenticationFailed(db_err.message().to_string());
        }
        if code == "57014" {
            return DbError::QueryCancelled;
        }

        let raw_pos = match db_err.position() {
            Some(ErrorPosition::Original(p)) => Some(*p),
            Some(ErrorPosition::Internal { position, .. }) => Some(*position),
            None => None,
        };

        let (position, line, column) = match (raw_pos, batch) {
            (Some(p), Some(b)) => {
                let (rel_line, col) = offset_to_line_col(&b.sql, p);
                let abs_line = b.start_line.saturating_add(rel_line.saturating_sub(1));
                let abs_pos = p.saturating_add(b.start_offset as u32);
                (Some(abs_pos), Some(abs_line), Some(col))
            }
            (Some(p), None) => (Some(p), None, None),
            (None, Some(b)) => (None, Some(b.start_line), None),
            (None, None) => (None, None, None),
        };

        return DbError::QueryFailed {
            message: db_err.message().to_string(),
            code: Some(code),
            detail: db_err.detail().map(str::to_string),
            hint: db_err.hint().map(str::to_string),
            position,
            line,
            column,
        };
    }

    let msg = format_error_chain(&err);
    if parse_serializing_param_index(&msg).is_some() {
        DbError::InvalidConfig(msg)
    } else if msg.to_lowercase().contains("password authentication failed") {
        DbError::AuthenticationFailed(msg)
    } else {
        DbError::ConnectionFailed(msg)
    }
}

fn map_pool_error(err: deadpool_postgres::PoolError) -> DbError {
    match err {
        deadpool_postgres::PoolError::Backend(pg_err) => map_pg_error(pg_err),
        deadpool_postgres::PoolError::Timeout(_) => {
            DbError::ConnectionFailed("timed out waiting for a PostgreSQL connection".to_string())
        }
        deadpool_postgres::PoolError::Closed => {
            DbError::PoolError("connection pool is closed".to_string())
        }
        other => DbError::PoolError(other.to_string()),
    }
}

fn format_hex(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(2 + bytes.len() * 2);
    s.push_str("0x");
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut s, "{b:02x}");
    }
    s
}

fn decode_pg_cell(row: &Row, idx: usize) -> CellValue {
    let col_type = row.columns()[idx].type_();

    match *col_type {
        Type::BOOL => match row.try_get::<_, Option<bool>>(idx) {
            Ok(Some(v)) => CellValue::Bool(v),
            Ok(None) => CellValue::Null,
            Err(_) => fallback_pg_value(row, idx),
        },
        Type::INT2 => match row.try_get::<_, Option<i16>>(idx) {
            Ok(Some(v)) => CellValue::Int(i64::from(v)),
            Ok(None) => CellValue::Null,
            Err(_) => fallback_pg_value(row, idx),
        },
        Type::INT4 => match row.try_get::<_, Option<i32>>(idx) {
            Ok(Some(v)) => CellValue::Int(i64::from(v)),
            Ok(None) => CellValue::Null,
            Err(_) => fallback_pg_value(row, idx),
        },
        Type::OID => match row.try_get::<_, Option<u32>>(idx) {
            Ok(Some(v)) => CellValue::Int(i64::from(v)),
            Ok(None) => CellValue::Null,
            Err(_) => fallback_pg_value(row, idx),
        },
        Type::INT8 => match row.try_get::<_, Option<i64>>(idx) {
            Ok(Some(v)) => CellValue::BigInt(v.to_string()),
            Ok(None) => CellValue::Null,
            Err(_) => fallback_pg_value(row, idx),
        },
        Type::FLOAT4 => match row.try_get::<_, Option<f32>>(idx) {
            Ok(Some(v)) => {
                if v.is_finite() {
                    CellValue::Float(f64::from(v))
                } else {
                    CellValue::Text(v.to_string())
                }
            }
            Ok(None) => CellValue::Null,
            Err(_) => fallback_pg_value(row, idx),
        },
        Type::FLOAT8 => match row.try_get::<_, Option<f64>>(idx) {
            Ok(Some(v)) => {
                if v.is_finite() {
                    CellValue::Float(v)
                } else {
                    CellValue::Text(v.to_string())
                }
            }
            Ok(None) => CellValue::Null,
            Err(_) => fallback_pg_value(row, idx),
        },
        Type::NUMERIC => match row.try_get::<_, Option<Decimal>>(idx) {
            Ok(Some(v)) => CellValue::Decimal(v.to_string()),
            Ok(None) => CellValue::Null,
            Err(_) => fallback_pg_value(row, idx),
        },
        Type::UUID => match row.try_get::<_, Option<Uuid>>(idx) {
            Ok(Some(v)) => CellValue::Uuid(v.to_string()),
            Ok(None) => CellValue::Null,
            Err(_) => fallback_pg_value(row, idx),
        },
        Type::JSON | Type::JSONB => match row.try_get::<_, Option<serde_json::Value>>(idx) {
            Ok(Some(v)) => CellValue::Json(v),
            Ok(None) => CellValue::Null,
            Err(_) => fallback_pg_value(row, idx),
        },
        Type::BYTEA => match row.try_get::<_, Option<Vec<u8>>>(idx) {
            Ok(Some(bytes)) => CellValue::Bytes(format_hex(&bytes)),
            Ok(None) => CellValue::Null,
            Err(_) => fallback_pg_value(row, idx),
        },
        Type::DATE => match row.try_get::<_, Option<NaiveDate>>(idx) {
            Ok(Some(v)) => CellValue::Date(v.format("%Y-%m-%d").to_string()),
            Ok(None) => CellValue::Null,
            Err(_) => fallback_pg_value(row, idx),
        },
        Type::TIME => match row.try_get::<_, Option<NaiveTime>>(idx) {
            Ok(Some(v)) => CellValue::Time(v.format("%H:%M:%S%.f").to_string()),
            Ok(None) => CellValue::Null,
            Err(_) => fallback_pg_value(row, idx),
        },
        Type::TIMESTAMP => match row.try_get::<_, Option<NaiveDateTime>>(idx) {
            Ok(Some(v)) => CellValue::Timestamp(v.format("%Y-%m-%dT%H:%M:%S%.f").to_string()),
            Ok(None) => CellValue::Null,
            Err(_) => fallback_pg_value(row, idx),
        },
        Type::TIMESTAMPTZ => match row.try_get::<_, Option<DateTime<Utc>>>(idx) {
            Ok(Some(v)) => CellValue::Timestamp(v.to_rfc3339()),
            Ok(None) => CellValue::Null,
            Err(_) => fallback_pg_value(row, idx),
        },
        Type::TEXT | Type::VARCHAR | Type::BPCHAR | Type::NAME | Type::UNKNOWN => {
            match row.try_get::<_, Option<String>>(idx) {
                Ok(Some(v)) => CellValue::Text(v),
                Ok(None) => CellValue::Null,
                Err(_) => fallback_pg_value(row, idx),
            }
        }
        _ => fallback_pg_value(row, idx),
    }
}

fn fallback_pg_value(row: &Row, idx: usize) -> CellValue {
    match row.try_get::<_, Option<String>>(idx) {
        Ok(Some(v)) => CellValue::Text(v),
        Ok(None) => CellValue::Null,
        Err(_) => CellValue::Text(format!("<{}>", row.columns()[idx].type_().name())),
    }
}

fn cell_value_to_pg_text(value: &CellValue) -> Option<String> {
    match value {
        CellValue::Null => None,
        CellValue::Bool(b) => Some(if *b {
            "true".to_string()
        } else {
            "false".to_string()
        }),
        CellValue::Int(i) => Some(i.to_string()),
        CellValue::BigInt(s)
        | CellValue::Decimal(s)
        | CellValue::Text(s)
        | CellValue::Bytes(s)
        | CellValue::Uuid(s)
        | CellValue::Date(s)
        | CellValue::Time(s)
        | CellValue::Timestamp(s) => Some(s.clone()),
        CellValue::Float(f) => Some(f.to_string()),
        CellValue::Json(v) => Some(serde_json::to_string(v).unwrap_or_else(|_| "null".to_string())),
    }
}

fn pg_param_error(param: &SqlParam, reason: impl fmt::Display) -> DbError {
    if param.column_name.is_empty() {
        DbError::InvalidConfig(format!("Invalid value for type {}: {reason}", param.data_type))
    } else {
        DbError::InvalidConfig(format!(
            "Invalid value for column \"{}\" ({}): {reason}",
            param.column_name, param.data_type
        ))
    }
}

/// Converts a `SqlParam` into a boxed `tokio_postgres::types::ToSql` value aligned with
/// `param_placeholder_with_cast` (always `TEXT` for `Text`/`CastFromText`, `BYTEA` for `Bytea`).
pub(crate) fn to_pg_param(param: &SqlParam) -> Result<Box<dyn ToSql + Sync + Send>, DbError> {
    let kind = pg_param_kind(&param.data_type)?;

    match kind {
        PgParamKind::Bytea => match &param.value {
            CellValue::Null => Ok(Box::new(Option::<Vec<u8>>::None)),
            CellValue::Bytes(raw) | CellValue::Text(raw) => {
                let bytes = decode_hex_bytes(&param.column_name, &param.data_type, raw)?;
                Ok(Box::new(bytes))
            }
            _ => Err(pg_param_error(
                param,
                "expected hex bytes (e.g. 0xdeadbeef or \\xdeadbeef)",
            )),
        },
        PgParamKind::Text => match cell_value_to_pg_text(&param.value) {
            None => Ok(Box::new(Option::<String>::None)),
            Some(s) => Ok(Box::new(s)),
        },
        PgParamKind::CastFromText(pg_type) => {
            let Some(raw) = cell_value_to_pg_text(&param.value) else {
                return Ok(Box::new(Option::<String>::None));
            };
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Err(pg_param_error(
                    param,
                    format!("empty value is not valid for type {pg_type}"),
                ));
            }

            let validated = match pg_type.as_str() {
                "boolean" => match trimmed.to_lowercase().as_str() {
                    "true" | "t" | "1" | "yes" | "y" | "on" => "true".to_string(),
                    "false" | "f" | "0" | "no" | "n" | "off" => "false".to_string(),
                    _ => {
                        return Err(pg_param_error(
                            param,
                            format!("'{trimmed}' is not a valid boolean (expected true/false)"),
                        ));
                    }
                },
                "smallint" => {
                    let v = trimmed
                        .parse::<i16>()
                        .map_err(|e| pg_param_error(param, format!("'{trimmed}' is not a valid smallint ({e})")))?;
                    v.to_string()
                }
                "integer" => {
                    let v = trimmed
                        .parse::<i32>()
                        .map_err(|e| pg_param_error(param, format!("'{trimmed}' is not a valid integer ({e})")))?;
                    v.to_string()
                }
                "bigint" => {
                    let v = trimmed
                        .parse::<i64>()
                        .map_err(|e| pg_param_error(param, format!("'{trimmed}' is not a valid bigint ({e})")))?;
                    v.to_string()
                }
                "numeric" => {
                    if !is_valid_pg_numeric_str(trimmed) {
                        return Err(pg_param_error(
                            param,
                            format!("'{trimmed}' is not a valid numeric value"),
                        ));
                    }
                    trimmed.to_string()
                }
                "real" => {
                    let v = trimmed
                        .parse::<f32>()
                        .map_err(|e| pg_param_error(param, format!("'{trimmed}' is not a valid real ({e})")))?;
                    if !v.is_finite()
                        && !matches!(
                            trimmed.to_lowercase().as_str(),
                            "nan" | "infinity" | "+infinity" | "-infinity"
                        )
                    {
                        return Err(pg_param_error(
                            param,
                            format!("'{trimmed}' is out of range for real"),
                        ));
                    }
                    trimmed.to_string()
                }
                "double precision" => {
                    let v = trimmed.parse::<f64>().map_err(|e| {
                        pg_param_error(
                            param,
                            format!("'{trimmed}' is not a valid double precision ({e})"),
                        )
                    })?;
                    if !v.is_finite()
                        && !matches!(
                            trimmed.to_lowercase().as_str(),
                            "nan" | "infinity" | "+infinity" | "-infinity"
                        )
                    {
                        return Err(pg_param_error(
                            param,
                            format!("'{trimmed}' is out of range for double precision"),
                        ));
                    }
                    trimmed.to_string()
                }
                "uuid" => {
                    let u = Uuid::parse_str(trimmed)
                        .map_err(|e| pg_param_error(param, format!("'{trimmed}' is not a valid UUID ({e})")))?;
                    u.to_string()
                }
                "json" | "jsonb" => {
                    if !matches!(&param.value, CellValue::Json(_)) {
                        serde_json::from_str::<serde_json::Value>(trimmed).map_err(|e| {
                            pg_param_error(param, format!("invalid JSON syntax ({e})"))
                        })?;
                    }
                    trimmed.to_string()
                }
                _ => trimmed.to_string(),
            };

            Ok(Box::new(validated))
        }
    }
}

fn pg_fk_action(code: &str) -> String {
    match code {
        "a" => "NO ACTION",
        "r" => "RESTRICT",
        "c" => "CASCADE",
        "n" => "SET NULL",
        "d" => "SET DEFAULT",
        other => other,
    }
    .to_string()
}

fn decode_pg_trigger_timing_events(tgtype: i16) -> (String, Vec<String>) {
    // PostgreSQL pg_trigger.h bitmasks
    let timing = if (tgtype & 2) != 0 {
        "BEFORE"
    } else if (tgtype & 64) != 0 {
        "INSTEAD OF"
    } else {
        "AFTER"
    }
    .to_string();

    let mut events = Vec::new();
    if (tgtype & 4) != 0 {
        events.push("INSERT".to_string());
    }
    if (tgtype & 8) != 0 {
        events.push("DELETE".to_string());
    }
    if (tgtype & 16) != 0 {
        events.push("UPDATE".to_string());
    }
    if (tgtype & 32) != 0 {
        events.push("TRUNCATE".to_string());
    }
    (timing, events)
}

#[async_trait]
impl DatabaseDriver for PostgresDriver {
    fn engine(&self) -> DbEngine {
        DbEngine::Postgres
    }

    async fn test_connection(&self) -> Result<ServerInfo, DbError> {
        let start = Instant::now();
        let pool = self.pool_for_db(None).await?;
        let client = pool.get().await.map_err(map_pool_error)?;
        let row = client
            .query_one("SELECT version(), current_database(), current_user", &[])
            .await
            .map_err(map_pg_error)?;

        let latency_ms = start.elapsed().as_millis() as u64;
        Ok(ServerInfo {
            engine: DbEngine::Postgres,
            version: row.get::<_, String>(0),
            database: row.get::<_, String>(1),
            current_user: row.get::<_, String>(2),
            latency_ms,
        })
    }

    async fn execute_query(&self, sql: &str, options: QueryOptions) -> Result<QueryResult, DbError> {
        let trimmed = sql.trim();
        if trimmed.is_empty() {
            return Err(DbError::InvalidConfig(
                "SQL query must not be empty".to_string(),
            ));
        }

        let batches = split_batches(DbEngine::Postgres, sql);
        let query_id = options
            .query_id
            .unwrap_or_else(|| Uuid::new_v4().to_string());

        if batches.is_empty() {
            return Ok(QueryResult {
                query_id,
                result_sets: Vec::new(),
                messages: vec![QueryMessage {
                    level: MessageLevel::Info,
                    text: "No executable SQL statements found".to_string(),
                    batch_index: None,
                    execution_time_ms: Some(0),
                }],
                total_rows_affected: 0,
                execution_time_ms: 0,
            });
        }

        let max_rows = options.max_rows.clamp(1, 50_000);
        let start = Instant::now();

        let pool = self.pool_for_db(options.database.as_deref()).await?;
        let client = pool.get().await.map_err(map_pool_error)?;
        let cancel_token = client.cancel_token();
        self.active_cancels
            .write()
            .await
            .insert(query_id.clone(), cancel_token.clone());

        let _guard = CancelGuard {
            query_id: query_id.clone(),
            active: Arc::clone(&self.active_cancels),
        };

        let run_future = async {
            let mut result_sets: Vec<ResultSet> = Vec::new();
            let mut messages: Vec<QueryMessage> = Vec::new();
            let mut total_rows_affected: u64 = 0;
            let mut is_superuser_cached: Option<bool> = None;

            for (batch_idx, batch) in batches.iter().enumerate() {
                let batch_start = Instant::now();
                let prepared = client
                    .prepare(&batch.sql)
                    .await
                    .map_err(|e| map_pg_error_in_batch(e, Some(batch)))?;

                let col_metas: Vec<ColumnMeta> = prepared
                    .columns()
                    .iter()
                    .map(|c| ColumnMeta {
                        name: c.name().to_string(),
                        data_type: c.type_().name().to_string(),
                    })
                    .collect();

                if col_metas.is_empty() {
                    let affected = client
                        .execute(&prepared, &[])
                        .await
                        .map_err(|e| map_pg_error_in_batch(e, Some(batch)))?;
                    let elapsed = batch_start.elapsed().as_millis() as u64;
                    total_rows_affected = total_rows_affected.saturating_add(affected);
                    messages.push(QueryMessage {
                        level: MessageLevel::Info,
                        text: format!(
                            "Statement #{}: {} row(s) affected ({elapsed} ms)",
                            batch_idx + 1,
                            affected
                        ),
                        batch_index: Some(batch_idx),
                        execution_time_ms: Some(elapsed),
                    });

                    // Auto-revoke PUBLIC CONNECT immediately after a successful CREATE DATABASE
                    // (before the next batch executes, so an explicit subsequent GRANT CONNECT
                    // TO PUBLIC in the same script can intentionally re-open access).
                    if self.auto_revoke_policy != PgAutoRevokePolicy::Off {
                        if let Some(created_db) = extract_pg_create_database_name(&batch.sql) {
                            let is_superuser = match self.auto_revoke_policy {
                                PgAutoRevokePolicy::All => false,
                                PgAutoRevokePolicy::Off => unreachable!(),
                                PgAutoRevokePolicy::NonSuperuser => match is_superuser_cached {
                                    Some(v) => v,
                                    None => {
                                        let v = client
                                            .query_one(
                                                "SELECT COALESCE((SELECT r.rolsuper FROM pg_roles r WHERE r.rolname = current_user), false)",
                                                &[],
                                            )
                                            .await
                                            .map(|row| row.get::<_, bool>(0))
                                            .unwrap_or(false);
                                        is_superuser_cached = Some(v);
                                        v
                                    }
                                },
                            };

                            if self.auto_revoke_policy.should_revoke(is_superuser) {
                                let revoke_start = Instant::now();
                                match quote_identifier(DbEngine::Postgres, &created_db) {
                                    Ok(quoted_db) => {
                                        let revoke_sql = format!(
                                            "REVOKE CONNECT ON DATABASE {quoted_db} FROM PUBLIC;"
                                        );
                                        match client.batch_execute(&revoke_sql).await {
                                            Ok(()) => {
                                                let revoke_ms =
                                                    revoke_start.elapsed().as_millis() as u64;
                                                messages.push(QueryMessage {
                                                    level: MessageLevel::Info,
                                                    text: format!(
                                                        "SchemaForge: автоматически выполнено REVOKE CONNECT ON DATABASE {quoted_db} FROM PUBLIC (PG_AUTO_REVOKE_PUBLIC_CONNECT)."
                                                    ),
                                                    batch_index: Some(batch_idx),
                                                    execution_time_ms: Some(revoke_ms),
                                                });
                                            }
                                            Err(err) => {
                                                let revoke_ms =
                                                    revoke_start.elapsed().as_millis() as u64;
                                                let mapped = map_pg_error(err);
                                                messages.push(QueryMessage {
                                                    level: MessageLevel::Warning,
                                                    text: format!(
                                                        "SchemaForge: не удалось автоматически выполнить REVOKE CONNECT ON DATABASE {quoted_db} FROM PUBLIC: {mapped}"
                                                    ),
                                                    batch_index: Some(batch_idx),
                                                    execution_time_ms: Some(revoke_ms),
                                                });
                                            }
                                        }
                                    }
                                    Err(err) => {
                                        messages.push(QueryMessage {
                                            level: MessageLevel::Warning,
                                            text: format!(
                                                "SchemaForge: не удалось экранировать имя БД '{created_db}' для автоматического REVOKE CONNECT: {err}"
                                            ),
                                            batch_index: Some(batch_idx),
                                            execution_time_ms: Some(0),
                                        });
                                    }
                                }
                            }
                        }
                    }
                } else {
                    let empty_params: [&(dyn ToSql + Sync); 0] = [];
                    let stream = client
                        .query_raw(&prepared, empty_params)
                        .await
                        .map_err(|e| map_pg_error_in_batch(e, Some(batch)))?;

                    pin_mut!(stream);

                    let mut rows: Vec<Vec<CellValue>> = Vec::new();
                    let mut truncated = false;

                    while let Some(row) = stream
                        .try_next()
                        .await
                        .map_err(|e| map_pg_error_in_batch(e, Some(batch)))?
                    {
                        if rows.len() >= max_rows {
                            truncated = true;
                            break;
                        }
                        let mut values = Vec::with_capacity(col_metas.len());
                        for idx in 0..col_metas.len() {
                            values.push(decode_pg_cell(&row, idx));
                        }
                        rows.push(values);
                    }

                    let elapsed = batch_start.elapsed().as_millis() as u64;
                    let row_count = rows.len();
                    result_sets.push(ResultSet {
                        columns: col_metas,
                        rows,
                        row_count,
                        rows_affected: None,
                        truncated,
                        batch_index: batch_idx,
                    });
                    messages.push(QueryMessage {
                        level: MessageLevel::Info,
                        text: format!(
                            "Statement #{}: returned {row_count} row(s){} ({elapsed} ms)",
                            batch_idx + 1,
                            if truncated { " (truncated)" } else { "" }
                        ),
                        batch_index: Some(batch_idx),
                        execution_time_ms: Some(elapsed),
                    });
                }
            }

            Ok::<QueryResult, DbError>(QueryResult {
                query_id: query_id.clone(),
                result_sets,
                messages,
                total_rows_affected,
                execution_time_ms: start.elapsed().as_millis() as u64,
            })
        };

        if let Some(timeout_ms) = options.timeout_ms {
            match tokio::time::timeout(Duration::from_millis(timeout_ms.max(100)), run_future).await
            {
                Ok(res) => res,
                Err(_) => {
                    let _ = self.send_cancel(cancel_token).await;
                    Err(DbError::Timeout(timeout_ms))
                }
            }
        } else {
            run_future.await
        }
    }

    async fn cancel_query(&self, query_id: &str) -> Result<bool, DbError> {
        let token = self.active_cancels.read().await.get(query_id).cloned();
        if let Some(t) = token {
            self.send_cancel(t).await?;
            Ok(true)
        } else {
            Ok(false)
        }
    }

    async fn close(&self) -> Result<(), DbError> {
        let tokens: Vec<CancelToken> = self
            .active_cancels
            .write()
            .await
            .drain()
            .map(|(_, v)| v)
            .collect();
        for token in tokens {
            let _ = self.send_cancel(token).await;
        }
        let pools: Vec<Pool> = self.pools.write().await.drain().map(|(_, p)| p).collect();
        for pool in pools {
            pool.close();
        }
        Ok(())
    }

    // --- Stage 2: Metadata Introspection ---

    async fn get_capabilities(&self) -> Result<ConnectionCapabilities, DbError> {
        let pool = self.pool_for_db(None).await?;
        let client = pool.get().await.map_err(map_pool_error)?;

        let role_row = client
            .query_one(
                "SELECT current_user::text,
                        r.rolsuper,
                        r.rolcreatedb,
                        r.rolcreaterole,
                        CASE
                            WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pg_read_all_stats')
                            THEN pg_has_role(current_user, 'pg_read_all_stats', 'MEMBER')
                            ELSE false
                        END AS has_read_stats
                 FROM pg_roles r
                 WHERE r.rolname = current_user",
                &[],
            )
            .await
            .map_err(map_pg_error)?;

        let current_user: String = role_row.get(0);
        let rolsuper: bool = role_row.get(1);
        let rolcreatedb: bool = role_row.get(2);
        let rolcreaterole: bool = role_row.get(3);
        let has_read_stats: bool = role_row.get(4);

        let db_rows = client
            .query(
                "SELECT datname,
                        (datdba = (SELECT oid FROM pg_roles WHERE rolname = current_user)
                         AND NOT datistemplate) AS is_owner,
                        has_database_privilege(current_user, datname, 'CONNECT') AS has_access
                 FROM pg_database
                 WHERE datallowconn = true
                 ORDER BY datname ASC",
                &[],
            )
            .await
            .map_err(map_pg_error)?;

        let mut owned_databases = Vec::new();
        let mut accessible_databases = Vec::new();
        for r in db_rows {
            let name: String = r.get(0);
            let is_owner: bool = r.get(1);
            let has_access: bool = r.get(2);
            if is_owner {
                owned_databases.push(name.clone());
            }
            if has_access {
                accessible_databases.push(name);
            }
        }

        Ok(ConnectionCapabilities {
            engine: DbEngine::Postgres,
            current_user,
            is_admin: rolsuper,
            can_create_db: rolsuper || rolcreatedb,
            can_drop_any_db: rolsuper,
            can_manage_roles: rolsuper || rolcreaterole,
            can_view_activity: rolsuper || has_read_stats,
            owned_databases,
            accessible_databases,
        })
    }

    async fn list_databases(&self) -> Result<Vec<DatabaseInfo>, DbError> {
        let pool = self.pool_for_db(None).await?;
        let client = pool.get().await.map_err(map_pool_error)?;
        // Single cluster-catalog query against pg_database (0 extra connections, no N+1).
        let rows = client
            .query(
                "SELECT d.datname,
                        (d.datname IN ('template0', 'template1', 'postgres')) AS is_system,
                        has_database_privilege(current_user, d.datname, 'CONNECT') AS has_access,
                        (d.datdba = (SELECT oid FROM pg_roles WHERE rolname = current_user)
                         AND NOT d.datistemplate) AS is_owner,
                        pg_get_userbyid(d.datdba)::text AS owner_name,
                        EXISTS (
                            SELECT 1
                            FROM aclexplode(COALESCE(d.datacl, acldefault('d', d.datdba))) AS a
                            WHERE a.grantee = 0
                              AND a.privilege_type = 'CONNECT'
                        ) AS public_connect_allowed,
                        EXISTS (
                            SELECT 1
                            FROM aclexplode(COALESCE(d.datacl, acldefault('d', d.datdba))) AS a
                            WHERE a.grantee <> 0
                              AND a.privilege_type = 'CONNECT'
                              AND pg_has_role(current_user, a.grantee, 'USAGE')
                        ) AS has_explicit_grant,
                        COALESCE((SELECT r.rolsuper FROM pg_roles r WHERE r.rolname = current_user), false) AS is_superuser
                 FROM pg_database d
                 WHERE d.datallowconn = true
                 ORDER BY is_system ASC, d.datname ASC",
                &[],
            )
            .await
            .map_err(map_pg_error)?;

        Ok(rows
            .into_iter()
            .map(|r| {
                let is_system: bool = r.get(1);
                let has_access: bool = r.get(2);
                let is_owner: bool = r.get(3);
                let public_connect_allowed: bool = r.get(5);
                let has_explicit_grant: bool = r.get(6);
                let is_superuser: bool = r.get(7);
                let only_public_connect = !is_superuser
                    && !is_owner
                    && !is_system
                    && has_access
                    && public_connect_allowed
                    && !has_explicit_grant;

                DatabaseInfo {
                    name: r.get::<_, String>(0),
                    is_system,
                    has_access,
                    is_owner,
                    owner_name: r.get::<_, Option<String>>(4),
                    public_connect_allowed: Some(public_connect_allowed),
                    only_public_connect: Some(only_public_connect),
                }
            })
            .collect())
    }

    async fn list_schemas(&self, database: Option<&str>) -> Result<Vec<SchemaInfo>, DbError> {
        let pool = self.pool_for_db(database).await?;
        let client = pool.get().await.map_err(map_pool_error)?;
        let rows = client
            .query(
                "SELECT n.nspname,
                        (n.nspname IN ('pg_catalog', 'information_schema', 'pg_toast')
                         OR n.nspname LIKE 'pg_toast_%'
                         OR n.nspname LIKE 'pg_temp_%') AS is_system,
                        has_schema_privilege(current_user, n.oid, 'CREATE') AS can_create
                 FROM pg_namespace n
                 WHERE n.nspname NOT LIKE 'pg_temp_%'
                   AND n.nspname NOT LIKE 'pg_toast_temp_%'
                   AND (
                       COALESCE((SELECT r.rolsuper FROM pg_roles r WHERE r.rolname = current_user), false)
                       OR n.nspname IN ('pg_catalog', 'information_schema', 'pg_toast')
                       OR n.nspname LIKE 'pg_toast_%'
                       OR has_schema_privilege(current_user, n.oid, 'USAGE')
                   )
                 ORDER BY is_system ASC, CASE WHEN n.nspname = 'public' THEN 0 ELSE 1 END, n.nspname ASC",
                &[],
            )
            .await
            .map_err(map_pg_error)?;

        Ok(rows
            .into_iter()
            .map(|r| SchemaInfo {
                name: r.get::<_, String>(0),
                is_system: r.get::<_, bool>(1),
                can_create: Some(r.get::<_, bool>(2)),
            })
            .collect())
    }

    async fn list_tables(
        &self,
        database: Option<&str>,
        schema: &str,
    ) -> Result<Vec<TableInfo>, DbError> {
        let pool = self.pool_for_db(database).await?;
        let client = pool.get().await.map_err(map_pool_error)?;
        let rows = client
            .query(
                "SELECT n.nspname,
                        c.relname,
                        CASE c.relkind
                            WHEN 'r' THEN 'BASE TABLE'
                            WHEN 'p' THEN 'PARTITIONED TABLE'
                            WHEN 'f' THEN 'FOREIGN TABLE'
                            ELSE 'TABLE'
                        END AS table_type,
                        CASE WHEN c.reltuples >= 0 THEN c.reltuples::bigint ELSE NULL END AS est_rows
                 FROM pg_class c
                 JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = $1
                   AND c.relkind IN ('r', 'p', 'f')
                   AND (
                       COALESCE((SELECT r.rolsuper FROM pg_roles r WHERE r.rolname = current_user), false)
                       OR n.nspname IN ('pg_catalog', 'information_schema')
                       OR (
                           has_schema_privilege(current_user, n.oid, 'USAGE')
                           AND (
                               c.relowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
                               OR has_table_privilege(
                                   current_user,
                                   c.oid,
                                   'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'
                               )
                           )
                       )
                   )
                 ORDER BY c.relname ASC",
                &[&schema],
            )
            .await
            .map_err(map_pg_error)?;

        Ok(rows
            .into_iter()
            .map(|r| TableInfo {
                schema: r.get::<_, String>(0),
                name: r.get::<_, String>(1),
                table_type: r.get::<_, String>(2),
                estimated_rows: r.get::<_, Option<i64>>(3),
            })
            .collect())
    }

    async fn get_table_details(
        &self,
        database: Option<&str>,
        schema: &str,
        table: &str,
    ) -> Result<TableDefinition, DbError> {
        let pool = self.pool_for_db(database).await?;
        let client = pool.get().await.map_err(map_pool_error)?;

        let oid_row = client
            .query_opt(
                "SELECT c.oid,
                        pg_catalog.obj_description(c.oid, 'pg_class') AS comment,
                        (
                            COALESCE((SELECT r.rolsuper FROM pg_roles r WHERE r.rolname = current_user), false)
                            OR n.nspname IN ('pg_catalog', 'information_schema')
                            OR (
                                has_schema_privilege(current_user, n.oid, 'USAGE')
                                AND (
                                    c.relowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
                                    OR has_table_privilege(
                                        current_user,
                                        c.oid,
                                        'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'
                                    )
                                )
                            )
                        ) AS can_access
                 FROM pg_class c
                 JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = $1
                   AND c.relname = $2
                   AND c.relkind IN ('r', 'p', 'f', 'v', 'm')",
                &[&schema, &table],
            )
            .await
            .map_err(map_pg_error)?
            .ok_or_else(|| {
                DbError::InvalidIdentifier(format!("Table '{schema}.{table}' not found"))
            })?;

        let rel_oid: u32 = oid_row.get(0);
        let table_comment: Option<String> = oid_row.get(1);
        let can_access: bool = oid_row.get(2);
        if !can_access {
            return Err(DbError::PermissionDenied(format!(
                "Insufficient privileges to access table '{schema}.{table}'"
            )));
        }

        // 1. Columns
        let col_rows = client
            .query(
                "SELECT a.attname,
                        pg_catalog.format_type(a.atttypid, a.atttypmod) AS data_type,
                        NOT a.attnotnull AS is_nullable,
                        pg_catalog.pg_get_expr(ad.adbin, ad.adrelid) AS default_value,
                        EXISTS (
                            SELECT 1 FROM pg_constraint pk
                            WHERE pk.conrelid = a.attrelid
                              AND pk.contype = 'p'
                              AND a.attnum = ANY(pk.conkey)
                        ) AS is_primary_key,
                        (a.attidentity <> ''
                         OR COALESCE(pg_catalog.pg_get_expr(ad.adbin, ad.adrelid), '') LIKE 'nextval(%') AS is_identity,
                        a.attnum::int AS ordinal_position,
                        pg_catalog.col_description(a.attrelid, a.attnum) AS comment,
                        a.attidentity::text AS att_identity
                 FROM pg_attribute a
                 LEFT JOIN pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
                 WHERE a.attrelid = $1
                   AND a.attnum > 0
                   AND NOT a.attisdropped
                 ORDER BY a.attnum ASC",
                &[&rel_oid],
            )
            .await
            .map_err(map_pg_error)?;

        let columns: Vec<ColumnInfo> = col_rows
            .into_iter()
            .map(|r| {
                let default_value: Option<String> = r.get(3);
                let is_identity: bool = r.get(5);
                let att_identity: String = r.get(8);
                let identity_generation = match att_identity.as_str() {
                    "a" => Some("always".to_string()),
                    "d" => Some("byDefault".to_string()),
                    _ if default_value
                        .as_deref()
                        .is_some_and(|d| d.to_lowercase().starts_with("nextval(")) =>
                    {
                        Some("serial".to_string())
                    }
                    _ => None,
                };
                ColumnInfo {
                    name: r.get(0),
                    data_type: r.get(1),
                    is_nullable: r.get(2),
                    default_value,
                    is_primary_key: r.get(4),
                    is_identity,
                    identity_generation,
                    max_length: None,
                    numeric_precision: None,
                    numeric_scale: None,
                    ordinal_position: r.get(6),
                    comment: r.get(7),
                    default_constraint_name: None,
                }
            })
            .collect();

        // 2. Primary key (ordered)
        let pk_rows = client
            .query(
                "SELECT a.attname
                 FROM pg_constraint con
                 CROSS JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
                 JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
                 WHERE con.conrelid = $1
                   AND con.contype = 'p'
                 ORDER BY k.ord ASC",
                &[&rel_oid],
            )
            .await
            .map_err(map_pg_error)?;
        let primary_key: Vec<String> = pk_rows.into_iter().map(|r| r.get(0)).collect();

        // 3. Foreign keys
        let fk_rows = client
            .query(
                "SELECT con.conname,
                        src_ns.nspname,
                        src_cl.relname,
                        src_att.attname,
                        tgt_ns.nspname,
                        tgt_cl.relname,
                        tgt_att.attname,
                        con.confdeltype::text,
                        con.confupdtype::text
                 FROM pg_constraint con
                 JOIN pg_class src_cl ON src_cl.oid = con.conrelid
                 JOIN pg_namespace src_ns ON src_ns.oid = src_cl.relnamespace
                 JOIN pg_class tgt_cl ON tgt_cl.oid = con.confrelid
                 JOIN pg_namespace tgt_ns ON tgt_ns.oid = tgt_cl.relnamespace
                 CROSS JOIN LATERAL unnest(con.conkey, con.confkey) WITH ORDINALITY AS cols(src_num, tgt_num, ord)
                 JOIN pg_attribute src_att ON src_att.attrelid = con.conrelid AND src_att.attnum = cols.src_num
                 JOIN pg_attribute tgt_att ON tgt_att.attrelid = con.confrelid AND tgt_att.attnum = cols.tgt_num
                 WHERE con.conrelid = $1
                   AND con.contype = 'f'
                 ORDER BY con.conname ASC, cols.ord ASC",
                &[&rel_oid],
            )
            .await
            .map_err(map_pg_error)?;

        let foreign_keys: Vec<ForeignKeyInfo> = fk_rows
            .into_iter()
            .map(|r| {
                let del: String = r.get(7);
                let upd: String = r.get(8);
                ForeignKeyInfo {
                    name: r.get(0),
                    source_schema: r.get(1),
                    source_table: r.get(2),
                    source_column: r.get(3),
                    target_schema: r.get(4),
                    target_table: r.get(5),
                    target_column: r.get(6),
                    on_delete: Some(pg_fk_action(&del)),
                    on_update: Some(pg_fk_action(&upd)),
                }
            })
            .collect();

        // 4. Indexes
        let idx_rows = client
            .query(
                "SELECT ic.relname,
                        i.indisunique,
                        i.indisprimary,
                        am.amname,
                        ARRAY(
                            SELECT pg_catalog.pg_get_indexdef(i.indexrelid, k + 1, true)
                            FROM generate_subscripts(i.indkey, 1) AS k
                            ORDER BY k
                        ) AS cols
                 FROM pg_index i
                 JOIN pg_class ic ON ic.oid = i.indexrelid
                 JOIN pg_am am ON am.oid = ic.relam
                 WHERE i.indrelid = $1
                 ORDER BY i.indisprimary DESC, ic.relname ASC",
                &[&rel_oid],
            )
            .await
            .map_err(map_pg_error)?;

        let indexes: Vec<IndexInfo> = idx_rows
            .into_iter()
            .map(|r| IndexInfo {
                name: r.get(0),
                is_unique: r.get(1),
                is_primary: r.get(2),
                index_type: r.get(3),
                columns: r.get::<_, Vec<String>>(4),
            })
            .collect();

        // 5. Constraints
        let con_rows = client
            .query(
                "SELECT con.conname,
                        CASE con.contype
                            WHEN 'p' THEN 'PRIMARY KEY'
                            WHEN 'f' THEN 'FOREIGN KEY'
                            WHEN 'u' THEN 'UNIQUE'
                            WHEN 'c' THEN 'CHECK'
                            ELSE con.contype::text
                        END AS ctype,
                        pg_catalog.pg_get_constraintdef(con.oid) AS definition,
                        ARRAY(
                            SELECT a.attname
                            FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
                            JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
                            ORDER BY k.ord
                        ) AS cols
                 FROM pg_constraint con
                 WHERE con.conrelid = $1
                 ORDER BY con.contype ASC, con.conname ASC",
                &[&rel_oid],
            )
            .await
            .map_err(map_pg_error)?;

        let constraints: Vec<ConstraintInfo> = con_rows
            .into_iter()
            .map(|r| ConstraintInfo {
                name: r.get(0),
                constraint_type: r.get(1),
                definition: r.get(2),
                columns: r.get::<_, Vec<String>>(3),
            })
            .collect();

        // 6. Triggers
        let trig_rows = client
            .query(
                "SELECT t.tgname,
                        t.tgtype,
                        (t.tgenabled <> 'D') AS is_enabled,
                        pg_catalog.pg_get_triggerdef(t.oid) AS definition
                 FROM pg_trigger t
                 WHERE t.tgrelid = $1
                   AND NOT t.tgisinternal
                 ORDER BY t.tgname ASC",
                &[&rel_oid],
            )
            .await
            .map_err(map_pg_error)?;

        let triggers: Vec<TriggerInfo> = trig_rows
            .into_iter()
            .map(|r| {
                let tgtype: i16 = r.get(1);
                let (timing, events) = decode_pg_trigger_timing_events(tgtype);
                TriggerInfo {
                    name: r.get(0),
                    timing,
                    events,
                    is_enabled: r.get(2),
                    definition: r.get(3),
                }
            })
            .collect();

        Ok(TableDefinition {
            schema: schema.to_string(),
            name: table.to_string(),
            columns,
            primary_key,
            foreign_keys,
            indexes,
            constraints,
            triggers,
            comment: table_comment,
        })
    }

    async fn list_views(
        &self,
        database: Option<&str>,
        schema: &str,
    ) -> Result<Vec<ViewInfo>, DbError> {
        let pool = self.pool_for_db(database).await?;
        let client = pool.get().await.map_err(map_pool_error)?;
        let rows = client
            .query(
                "SELECT n.nspname,
                        c.relname,
                        pg_catalog.pg_get_viewdef(c.oid, true)
                 FROM pg_class c
                 JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = $1
                   AND c.relkind IN ('v', 'm')
                   AND (
                       COALESCE((SELECT r.rolsuper FROM pg_roles r WHERE r.rolname = current_user), false)
                       OR n.nspname IN ('pg_catalog', 'information_schema')
                       OR (
                           has_schema_privilege(current_user, n.oid, 'USAGE')
                           AND (
                               c.relowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
                               OR has_table_privilege(
                                   current_user,
                                   c.oid,
                                   'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'
                               )
                           )
                       )
                   )
                 ORDER BY c.relname ASC",
                &[&schema],
            )
            .await
            .map_err(map_pg_error)?;

        Ok(rows
            .into_iter()
            .map(|r| ViewInfo {
                schema: r.get(0),
                name: r.get(1),
                definition: r.get(2),
            })
            .collect())
    }

    async fn list_routines(
        &self,
        database: Option<&str>,
        schema: &str,
    ) -> Result<Vec<RoutineInfo>, DbError> {
        let pool = self.pool_for_db(database).await?;
        let client = pool.get().await.map_err(map_pool_error)?;
        let rows = client
            .query(
                "SELECT n.nspname,
                        p.proname,
                        CASE WHEN p.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END AS routine_type,
                        CASE WHEN p.prokind = 'p' THEN NULL ELSE pg_catalog.pg_get_function_result(p.oid) END AS return_type,
                        pg_catalog.pg_get_function_arguments(p.oid) AS arguments,
                        CASE WHEN l.lanname NOT IN ('internal', 'c')
                             THEN pg_catalog.pg_get_functiondef(p.oid)
                             ELSE NULL
                        END AS definition
                 FROM pg_proc p
                 JOIN pg_namespace n ON n.oid = p.pronamespace
                 JOIN pg_language l ON l.oid = p.prolang
                 WHERE n.nspname = $1
                   AND p.prokind IN ('f', 'p')
                 ORDER BY p.proname ASC",
                &[&schema],
            )
            .await
            .map_err(map_pg_error)?;

        Ok(rows
            .into_iter()
            .map(|r| RoutineInfo {
                schema: r.get(0),
                name: r.get(1),
                routine_type: r.get(2),
                return_type: r.get(3),
                arguments: r.get(4),
                definition: r.get(5),
            })
            .collect())
    }

    // --- Stage 2: Execution Plan (EXPLAIN) ---

    async fn explain_query(
        &self,
        sql: &str,
        options: ExplainOptions,
    ) -> Result<ExplainResult, DbError> {
        let batches = split_batches(DbEngine::Postgres, sql);
        let first = batches.first().ok_or_else(|| {
            DbError::InvalidConfig("SQL query must not be empty for EXPLAIN".to_string())
        })?;

        let explain_sql = if options.analyze {
            format!("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) {}", first.sql)
        } else {
            format!("EXPLAIN (FORMAT JSON) {}", first.sql)
        };

        let pool = self.pool_for_db(options.database.as_deref()).await?;
        let client = pool.get().await.map_err(map_pool_error)?;
        let row = client
            .query_one(&explain_sql, &[])
            .await
            .map_err(|e| map_pg_error_in_batch(e, Some(first)))?;

        let raw_json = if let Ok(v) = row.try_get::<_, serde_json::Value>(0) {
            serde_json::to_string_pretty(&v).unwrap_or_else(|_| v.to_string())
        } else {
            row.try_get::<_, String>(0).map_err(map_pg_error)?
        };

        parse_pg_explain_json(&raw_json)
    }

    // --- Stage 2: Editable Data Grid ---

    async fn fetch_table_data(&self, req: &TableDataRequest) -> Result<TableDataResponse, DbError> {
        let start = Instant::now();
        let def = self
            .get_table_details(req.database.as_deref(), &req.schema, &req.table)
            .await?;

        let (data_sql, count_sql, filter_params) =
            build_select_page_query(DbEngine::Postgres, &def, req)?;

        let boxed_params: Vec<Box<dyn ToSql + Sync + Send>> = filter_params
            .iter()
            .map(to_pg_param)
            .collect::<Result<Vec<_>, _>>()?;
        let param_refs: Vec<&(dyn ToSql + Sync)> = boxed_params
            .iter()
            .map(|b| &**b as &(dyn ToSql + Sync))
            .collect();

        let pool = self.pool_for_db(req.database.as_deref()).await?;
        let client = pool.get().await.map_err(map_pool_error)?;

        let count_row = client
            .query_one(&count_sql, &param_refs)
            .await
            .map_err(|e| map_pg_error_with_params(e, &filter_params))?;
        let total_rows = count_row.get::<_, i64>(0).max(0) as u64;

        let pg_rows = client
            .query(&data_sql, &param_refs)
            .await
            .map_err(|e| map_pg_error_with_params(e, &filter_params))?;

        let mut rows = Vec::with_capacity(pg_rows.len());
        for row in &pg_rows {
            let mut cells = Vec::with_capacity(row.len());
            for idx in 0..row.len() {
                cells.push(decode_pg_cell(row, idx));
            }
            rows.push(cells);
        }

        let page = req.page.max(1);
        let page_size = req.page_size.clamp(1, 50_000);

        Ok(TableDataResponse {
            schema: def.schema,
            table: def.name,
            columns: def.columns,
            primary_key: def.primary_key,
            rows,
            total_rows,
            page,
            page_size,
            execution_time_ms: start.elapsed().as_millis() as u64,
        })
    }

    async fn preview_table_mutations(
        &self,
        req: &TableMutationRequest,
    ) -> Result<TableMutationPreview, DbError> {
        let def = self
            .get_table_details(req.database.as_deref(), &req.schema, &req.table)
            .await?;
        let batch = build_mutations(DbEngine::Postgres, &def, req)?;

        Ok(TableMutationPreview {
            statements: batch
                .statements
                .into_iter()
                .map(|s| s.preview_sql)
                .collect(),
            sql: batch.full_preview_sql,
            insert_count: batch.insert_count,
            update_count: batch.update_count,
            delete_count: batch.delete_count,
        })
    }

    async fn apply_table_mutations(
        &self,
        req: &TableMutationRequest,
    ) -> Result<TableMutationResult, DbError> {
        let start = Instant::now();
        let def = self
            .get_table_details(req.database.as_deref(), &req.schema, &req.table)
            .await?;
        let batch = build_mutations(DbEngine::Postgres, &def, req)?;

        let pool = self.pool_for_db(req.database.as_deref()).await?;
        let mut client = pool.get().await.map_err(map_pool_error)?;
        let tx = client.transaction().await.map_err(map_pg_error)?;

        let mut inserted: u64 = 0;
        let mut updated: u64 = 0;
        let mut deleted: u64 = 0;

        for stmt in &batch.statements {
            let boxed_params: Vec<Box<dyn ToSql + Sync + Send>> = stmt
                .params
                .iter()
                .map(to_pg_param)
                .collect::<Result<Vec<_>, _>>()?;
            let param_refs: Vec<&(dyn ToSql + Sync)> = boxed_params
                .iter()
                .map(|b| &**b as &(dyn ToSql + Sync))
                .collect();

            let affected = tx
                .execute(&stmt.parameterized_sql, &param_refs)
                .await
                .map_err(|e| map_pg_error_with_params(e, &stmt.params))?;

            match stmt.kind {
                MutationKind::Insert => inserted = inserted.saturating_add(affected),
                MutationKind::Update => updated = updated.saturating_add(affected),
                MutationKind::Delete => deleted = deleted.saturating_add(affected),
            }
        }

        tx.commit().await.map_err(map_pg_error)?;

        Ok(TableMutationResult {
            applied: true,
            inserted,
            updated,
            deleted,
            execution_time_ms: start.elapsed().as_millis() as u64,
            sql: batch.full_preview_sql,
        })
    }

    async fn execute_ddl_transaction(
        &self,
        database: Option<&str>,
        statements: &[String],
    ) -> Result<u64, DbError> {
        if statements.is_empty() {
            return Ok(0);
        }

        let pool = self.pool_for_db(database).await?;
        let mut client = pool.get().await.map_err(map_pool_error)?;
        let tx = client.transaction().await.map_err(map_pg_error)?;

        for stmt in statements {
            let trimmed = stmt.trim();
            if trimmed.is_empty() {
                continue;
            }
            tx.batch_execute(trimmed).await.map_err(map_pg_error)?;
        }

        tx.commit().await.map_err(map_pg_error)?;
        Ok(statements.len() as u64)
    }

    // --- Stage 4: Streaming Export & Transactional Bulk Import ---

    async fn stream_query_rows(
        &self,
        sql: &str,
        database: Option<&str>,
        tx: tokio::sync::mpsc::Sender<Result<RowStreamEvent, DbError>>,
    ) -> Result<(), DbError> {
        let pool = self.pool_for_db(database).await?;
        let client = pool.get().await.map_err(map_pool_error)?;

        let stmt = client.prepare(sql).await.map_err(map_pg_error)?;
        let cols: Vec<ColumnMeta> = stmt
            .columns()
            .iter()
            .map(|c| ColumnMeta {
                name: c.name().to_string(),
                data_type: c.type_().name().to_string(),
            })
            .collect();

        if tx.send(Ok(RowStreamEvent::Columns(cols))).await.is_err() {
            return Ok(());
        }

        let stream = client
            .query_raw(&stmt, std::iter::empty::<&(dyn ToSql + Sync)>())
            .await
            .map_err(map_pg_error)?;
        pin_mut!(stream);

        const CHUNK_SIZE: usize = 256;
        let mut chunk: Vec<Vec<CellValue>> = Vec::with_capacity(CHUNK_SIZE);

        loop {
            match stream.try_next().await {
                Ok(Some(row)) => {
                    let mut cells = Vec::with_capacity(row.len());
                    for idx in 0..row.len() {
                        cells.push(decode_pg_cell(&row, idx));
                    }
                    chunk.push(cells);
                    if chunk.len() >= CHUNK_SIZE {
                        let out = std::mem::replace(&mut chunk, Vec::with_capacity(CHUNK_SIZE));
                        if tx.send(Ok(RowStreamEvent::Rows(out))).await.is_err() {
                            return Ok(());
                        }
                    }
                }
                Ok(None) => break,
                Err(e) => {
                    let mapped = map_pg_error(e);
                    let _ = tx.send(Err(mapped)).await;
                    return Ok(());
                }
            }
        }

        if !chunk.is_empty() {
            let _ = tx.send(Ok(RowStreamEvent::Rows(chunk))).await;
        }

        Ok(())
    }

    async fn bulk_insert_rows(
        &self,
        database: Option<&str>,
        schema: &str,
        table: &str,
        columns: &[ColumnInfo],
        rows: &[Vec<CellValue>],
        pre_create_statements: &[String],
        progress_tx: Option<tokio::sync::mpsc::Sender<BulkInsertProgress>>,
    ) -> Result<Result<BulkInsertOutcome, BulkInsertError>, DbError> {
        let start = Instant::now();
        let qualified = quote_qualified_name(DbEngine::Postgres, &[schema, table])?;
        let col_list = columns
            .iter()
            .map(|c| quote_identifier(DbEngine::Postgres, &c.name))
            .collect::<Result<Vec<_>, _>>()?
            .join(", ");

        let pool = self.pool_for_db(database).await?;
        let mut client = pool.get().await.map_err(map_pool_error)?;
        let tx = client.transaction().await.map_err(map_pg_error)?;

        for ddl in pre_create_statements {
            let trimmed = ddl.trim();
            if !trimmed.is_empty() {
                tx.batch_execute(trimmed).await.map_err(map_pg_error)?;
            }
        }

        let total_rows = rows.len();
        let col_count = columns.len().max(1);
        let batch_size = (20_000 / col_count).clamp(1, 250);

        let mut inserted_rows = 0usize;
        let mut offset = 0usize;

        while offset < total_rows {
            let end = (offset + batch_size).min(total_rows);
            let slice = &rows[offset..end];

            tx.batch_execute("SAVEPOINT sf_import_batch")
                .await
                .map_err(map_pg_error)?;

            let batch_res = execute_pg_multi_insert(&tx, &qualified, &col_list, columns, slice).await;
            match batch_res {
                Ok(n) => {
                    tx.batch_execute("RELEASE SAVEPOINT sf_import_batch")
                        .await
                        .map_err(map_pg_error)?;
                    inserted_rows += n;
                    offset = end;
                    if let Some(ptx) = &progress_tx {
                        let _ = ptx
                            .send(BulkInsertProgress {
                                processed_rows: offset,
                                inserted_rows,
                                total_rows,
                            })
                            .await;
                    }
                }
                Err(_) => {
                    // Roll back the failed batch savepoint and probe row-by-row to identify exact row number & reason.
                    tx.batch_execute("ROLLBACK TO SAVEPOINT sf_import_batch")
                        .await
                        .map_err(map_pg_error)?;

                    let mut failing = BulkInsertError {
                        row_number: offset + 1,
                        column: None,
                        message: "Batch insert failed".to_string(),
                        rolled_back: true,
                    };

                    for (rel_idx, row) in slice.iter().enumerate() {
                        match execute_pg_multi_insert(
                            &tx,
                            &qualified,
                            &col_list,
                            columns,
                            std::slice::from_ref(row),
                        )
                        .await
                        {
                            Ok(_) => {}
                            Err(err) => {
                                failing = BulkInsertError {
                                    row_number: offset + rel_idx + 1,
                                    column: None,
                                    message: err.to_string(),
                                    rolled_back: true,
                                };
                                break;
                            }
                        }
                    }

                    let _ = tx.rollback().await;
                    return Ok(Err(failing));
                }
            }
        }

        tx.commit().await.map_err(map_pg_error)?;
        Ok(Ok(BulkInsertOutcome {
            inserted_rows,
            execution_time_ms: start.elapsed().as_millis() as u64,
        }))
    }

    // --- Stage 4: Administration ---

    async fn create_database(&self, req: &CreateDatabaseRequest) -> Result<String, DbError> {
        let stmts = build_create_database_sql(DbEngine::Postgres, req)?;
        // CREATE DATABASE cannot run inside a transaction; run on default/maintenance pool
        let pool = self.pool_for_db(None).await?;
        let client = pool.get().await.map_err(map_pool_error)?;
        for stmt in &stmts {
            client.batch_execute(stmt).await.map_err(map_pg_error)?;
        }
        Ok(stmts.join("\n"))
    }

    async fn drop_database(&self, req: &DropDatabaseRequest) -> Result<String, DbError> {
        let stmts = build_drop_database_sql(DbEngine::Postgres, req)?;
        let target = req.name.trim();

        // Pick a maintenance/accessible DB that is NOT the target DB being dropped.
        let mut candidate_dbs: Vec<String> = Vec::new();
        if !target.eq_ignore_ascii_case(&self.default_database) {
            candidate_dbs.push(self.default_database.clone());
        }
        if !target.eq_ignore_ascii_case("postgres") {
            candidate_dbs.push("postgres".to_string());
        }
        if !target.eq_ignore_ascii_case("template1") {
            candidate_dbs.push("template1".to_string());
        }

        // Close and remove any cached pool pointing to the database being dropped
        if let Some(old_pool) = self.pools.write().await.remove(target) {
            old_pool.close();
        }

        let mut last_err: Option<DbError> = None;
        let mut client_opt = None;
        for cand in &candidate_dbs {
            match self.pool_for_db(Some(cand)).await {
                Ok(pool) => match pool.get().await.map_err(map_pool_error) {
                    Ok(c) => {
                        client_opt = Some(c);
                        break;
                    }
                    Err(e) => last_err = Some(e),
                },
                Err(e) => last_err = Some(e),
            }
        }

        let client = match client_opt {
            Some(c) => c,
            None => {
                return Err(last_err.unwrap_or_else(|| {
                    DbError::ConnectionFailed(
                        "No accessible maintenance database available to drop target database"
                            .to_string(),
                    )
                }))
            }
        };

        for stmt in &stmts {
            client.batch_execute(stmt).await.map_err(map_pg_error)?;
        }
        Ok(stmts.join("\n"))
    }

    async fn list_roles(&self, _database: Option<&str>) -> Result<Vec<RoleInfo>, DbError> {
        let pool = self.pool_for_db(None).await?;
        let client = pool.get().await.map_err(map_pool_error)?;
        let rows = client
            .query(
                "SELECT r.rolname,
                        r.rolcanlogin,
                        r.rolsuper,
                        r.rolcreatedb,
                        r.rolcreaterole,
                        COALESCE(
                            (SELECT array_agg(m.rolname ORDER BY m.rolname)
                             FROM pg_auth_members am
                             JOIN pg_roles m ON m.oid = am.roleid
                             WHERE am.member = r.oid),
                            ARRAY[]::text[]
                        ) AS member_of,
                        current_user::text AS current_role_name
                 FROM pg_roles r
                 WHERE r.rolname NOT LIKE 'pg_%'
                 ORDER BY r.rolcanlogin DESC, r.rolname ASC",
                &[],
            )
            .await
            .map_err(map_pg_error)?;

        Ok(rows
            .into_iter()
            .map(|r| {
                let name: String = r.get(0);
                let can_login: bool = r.get(1);
                let current_role: String = r.get(6);
                let role_type = if can_login {
                    "LOGIN ROLE".to_string()
                } else {
                    "GROUP ROLE".to_string()
                };
                let is_system = is_system_role(DbEngine::Postgres, &name, &role_type);
                let is_deletable =
                    is_role_deletable(DbEngine::Postgres, &name, &role_type, &current_role);
                RoleInfo {
                    name,
                    is_login: can_login,
                    is_superuser: r.get(2),
                    can_create_db: r.get(3),
                    is_db_creator: false,
                    can_create_role: r.get(4),
                    is_disabled: false,
                    role_type,
                    member_of: r.get::<_, Vec<String>>(5),
                    default_database: None,
                    is_system,
                    is_deletable,
                }
            })
            .collect())
    }

    async fn create_role(&self, req: &CreateRoleRequest) -> Result<String, DbError> {
        let stmts = build_create_role_sql(DbEngine::Postgres, req, false)?;
        let preview_stmts = build_create_role_sql(DbEngine::Postgres, req, true)?;
        let pool = self.pool_for_db(None).await?;
        let client = pool.get().await.map_err(map_pool_error)?;
        for stmt in &stmts {
            client.batch_execute(stmt).await.map_err(map_pg_error)?;
        }
        Ok(preview_stmts.join("\n"))
    }

    async fn drop_role(&self, req: &DropRoleRequest) -> Result<String, DbError> {
        let stmts = build_drop_role_sql(DbEngine::Postgres, req)?;
        let pool = self.pool_for_db(None).await?;
        let client = pool.get().await.map_err(map_pool_error)?;
        for stmt in &stmts {
            client.batch_execute(stmt).await.map_err(map_pg_error)?;
        }
        Ok(stmts.join("\n"))
    }

    async fn list_permissions(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        table: Option<&str>,
    ) -> Result<Vec<PermissionEntry>, DbError> {
        let pool = self.pool_for_db(database).await?;
        let client = pool.get().await.map_err(map_pool_error)?;

        let mut entries = Vec::new();

        // Table-level privileges from information_schema
        let table_rows = client
            .query(
                "SELECT grantee::text,
                        table_schema::text,
                        table_name::text,
                        privilege_type::text,
                        (is_grantable = 'YES') AS is_grantable
                 FROM information_schema.role_table_grants
                 WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
                   AND ($1::text IS NULL OR table_schema = $1)
                   AND ($2::text IS NULL OR table_name = $2)
                 ORDER BY table_schema, table_name, grantee, privilege_type
                 LIMIT 500",
                &[&schema, &table],
            )
            .await
            .map_err(map_pg_error)?;

        for r in table_rows {
            entries.push(PermissionEntry {
                grantee: r.get(0),
                object_type: "TABLE".to_string(),
                schema: r.get(1),
                object_name: Some(r.get(2)),
                privilege: r.get(3),
                is_grantable: r.get(4),
            });
        }

        // Schema-level privileges when no specific table filter is applied
        if table.is_none() {
            let schema_rows = client
                .query(
                    "SELECT COALESCE(r.rolname, 'PUBLIC') AS grantee,
                            n.nspname::text AS schema_name,
                            acl.privilege_type::text,
                            acl.is_grantable
                     FROM pg_namespace n
                     CROSS JOIN LATERAL aclexplode(COALESCE(n.nspacl, acldefault('n', n.nspowner))) AS acl
                     LEFT JOIN pg_roles r ON r.oid = acl.grantee
                     WHERE n.nspname NOT LIKE 'pg_%'
                       AND n.nspname <> 'information_schema'
                       AND ($1::text IS NULL OR n.nspname = $1)
                     ORDER BY n.nspname, grantee, acl.privilege_type
                     LIMIT 300",
                    &[&schema],
                )
                .await
                .map_err(map_pg_error)?;

            for r in schema_rows {
                entries.push(PermissionEntry {
                    grantee: r.get(0),
                    object_type: "SCHEMA".to_string(),
                    schema: r.get(1),
                    object_name: None,
                    privilege: r.get(2),
                    is_grantable: r.get(3),
                });
            }
        }

        Ok(entries)
    }

    async fn apply_permission(&self, req: &PermissionRequest) -> Result<String, DbError> {
        let sql = build_permission_sql(DbEngine::Postgres, req)?;
        let pool = self.pool_for_db(req.database.as_deref()).await?;
        let client = pool.get().await.map_err(map_pool_error)?;
        client.batch_execute(&sql).await.map_err(map_pg_error)?;
        Ok(sql)
    }

    async fn list_activity(&self) -> Result<Vec<ActivitySession>, DbError> {
        let pool = self.pool_for_db(None).await?;
        let client = pool.get().await.map_err(map_pool_error)?;
        let rows = client
            .query(
                "SELECT pid,
                        COALESCE(usename, '') AS username,
                        COALESCE(datname, '') AS datname,
                        COALESCE(application_name, '') AS app,
                        COALESCE(client_addr::text, 'local') AS client_addr,
                        COALESCE(state, 'unknown') AS state,
                        CASE WHEN wait_event_type IS NOT NULL
                             THEN wait_event_type || ':' || COALESCE(wait_event, '')
                             ELSE NULL
                        END AS wait_event,
                        to_char(query_start AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') AS query_start,
                        CASE WHEN query_start IS NOT NULL
                             THEN CAST(EXTRACT(EPOCH FROM (clock_timestamp() - query_start)) * 1000 AS BIGINT)
                             ELSE NULL
                        END AS duration_ms,
                        COALESCE(query, '') AS query,
                        (pid = pg_backend_pid()) AS is_current
                 FROM pg_stat_activity
                 WHERE backend_type = 'client backend'
                 ORDER BY (state = 'active') DESC, query_start ASC NULLS LAST",
                &[],
            )
            .await
            .map_err(map_pg_error)?;

        Ok(rows
            .into_iter()
            .map(|r| ActivitySession {
                pid: r.get(0),
                username: r.get(1),
                database: r.get(2),
                application_name: r.get(3),
                client_addr: r.get(4),
                state: r.get(5),
                wait_event: r.get(6),
                query_start: r.get(7),
                duration_ms: r.get(8),
                query: r.get(9),
                is_current: r.get(10),
            })
            .collect())
    }

    async fn cancel_backend_session(&self, pid: i32) -> Result<bool, DbError> {
        let pool = self.pool_for_db(None).await?;
        let client = pool.get().await.map_err(map_pool_error)?;
        let row = client
            .query_one("SELECT pg_cancel_backend($1)", &[&pid])
            .await
            .map_err(map_pg_error)?;
        Ok(row.get::<_, bool>(0))
    }

    async fn terminate_backend_session(&self, pid: i32) -> Result<bool, DbError> {
        let pool = self.pool_for_db(None).await?;
        let client = pool.get().await.map_err(map_pool_error)?;
        let row = client
            .query_one("SELECT pg_terminate_backend($1)", &[&pid])
            .await
            .map_err(map_pg_error)?;
        Ok(row.get::<_, bool>(0))
    }

    async fn execute_admin_steps(
        &self,
        statements: &[String],
    ) -> Result<Vec<StudentSetupStepResult>, DbError> {
        let pool = self.pool_for_db(None).await?;
        let client = pool.get().await.map_err(map_pool_error)?;
        let mut results = Vec::with_capacity(statements.len());
        for stmt in statements {
            match client.batch_execute(stmt).await {
                Ok(()) => results.push(StudentSetupStepResult {
                    sql: stmt.clone(),
                    ok: true,
                    error: None,
                }),
                Err(e) => {
                    let mapped = map_pg_error(e);
                    results.push(StudentSetupStepResult {
                        sql: stmt.clone(),
                        ok: false,
                        error: Some(mapped.to_string()),
                    });
                }
            }
        }
        Ok(results)
    }

    async fn execute_secret_ddl(&self, statements: &[String]) -> Result<(), DbError> {
        let pool = self.pool_for_db(None).await?;
        let client = pool.get().await.map_err(map_pool_error)?;
        for stmt in statements {
            client.batch_execute(stmt).await.map_err(map_pg_error)?;
        }
        Ok(())
    }

    async fn verify_current_password(
        &self,
        username: &str,
        current_password: &SecretString,
    ) -> Result<(), DbError> {
        let cfg_snapshot = self.base_config.read().await.clone();
        let (pg_cfg, timeout) =
            build_pg_reauth_config(&cfg_snapshot, &self.default_database, username, current_password)?;
        let secret = current_password.expose_secret();

        let res: Result<(), DbError> = match &self.tls {
            PgTlsMode::Disabled => {
                let (client, connection) = tokio::time::timeout(timeout, pg_cfg.connect(NoTls))
                    .await
                    .map_err(|_| DbError::Timeout(timeout.as_millis() as u64))?
                    .map_err(map_pg_error)?;
                let conn_task = tokio::spawn(async move {
                    let _ = connection.await;
                });
                let check = tokio::time::timeout(timeout, client.simple_query("SELECT 1")).await;
                drop(client);
                let _ = tokio::time::timeout(Duration::from_secs(1), conn_task).await;
                match check {
                    Ok(Ok(_)) => Ok(()),
                    Ok(Err(e)) => Err(map_pg_error(e)),
                    Err(_) => Err(DbError::Timeout(timeout.as_millis() as u64)),
                }
            }
            PgTlsMode::Rustls(connector) => {
                let (client, connection) =
                    tokio::time::timeout(timeout, pg_cfg.connect(connector.clone()))
                        .await
                        .map_err(|_| DbError::Timeout(timeout.as_millis() as u64))?
                        .map_err(map_pg_error)?;
                let conn_task = tokio::spawn(async move {
                    let _ = connection.await;
                });
                let check = tokio::time::timeout(timeout, client.simple_query("SELECT 1")).await;
                drop(client);
                let _ = tokio::time::timeout(Duration::from_secs(1), conn_task).await;
                match check {
                    Ok(Ok(_)) => Ok(()),
                    Ok(Err(e)) => Err(map_pg_error(e)),
                    Err(_) => Err(DbError::Timeout(timeout.as_millis() as u64)),
                }
            }
        };

        res.map_err(|e| sanitize_pg_auth_error(e, secret))
    }

    async fn update_session_password(&self, new_password: &SecretString) -> Result<(), DbError> {
        let updated_cfg = {
            let mut cfg = self.base_config.write().await;
            cfg.password = Some(new_password.clone());
            cfg.clone()
        };

        let fresh_default_pool = create_pg_pool(&updated_cfg, &self.default_database, &self.tls)?;
        let old_pools: Vec<Pool> = {
            let mut pools = self.pools.write().await;
            let drained: Vec<Pool> = pools.drain().map(|(_, p)| p).collect();
            pools.insert(self.default_database.clone(), fresh_default_pool);
            drained
        };

        for old_pool in old_pools {
            old_pool.close();
        }
        Ok(())
    }
}

async fn execute_pg_multi_insert(
    tx: &tokio_postgres::Transaction<'_>,
    qualified: &str,
    col_list: &str,
    columns: &[ColumnInfo],
    rows: &[Vec<CellValue>],
) -> Result<usize, DbError> {
    if rows.is_empty() {
        return Ok(0);
    }

    let mut params: Vec<Box<dyn ToSql + Sync + Send>> = Vec::new();
    let mut sql_params: Vec<SqlParam> = Vec::new();
    let mut row_tuples: Vec<String> = Vec::with_capacity(rows.len());

    for row in rows {
        let mut placeholders = Vec::with_capacity(columns.len());
        for (col_idx, col) in columns.iter().enumerate() {
            let val = row.get(col_idx).unwrap_or(&CellValue::Null);
            if matches!(val, CellValue::Null) {
                placeholders.push("NULL".to_string());
            } else {
                let p_idx = params.len() + 1;
                placeholders.push(param_placeholder_with_cast(
                    DbEngine::Postgres,
                    p_idx,
                    &col.data_type,
                )?);
                let sql_param = SqlParam {
                    column_name: col.name.clone(),
                    value: val.clone(),
                    data_type: col.data_type.clone(),
                };
                params.push(to_pg_param(&sql_param)?);
                sql_params.push(sql_param);
            }
        }
        row_tuples.push(format!("({})", placeholders.join(", ")));
    }

    let sql = format!(
        "INSERT INTO {qualified} ({col_list}) VALUES {}",
        row_tuples.join(", ")
    );
    let param_refs: Vec<&(dyn ToSql + Sync)> = params
        .iter()
        .map(|b| &**b as &(dyn ToSql + Sync))
        .collect();

    let affected = tx
        .execute(&sql, &param_refs)
        .await
        .map_err(|e| map_pg_error_with_params(e, &sql_params))?;
    Ok(affected as usize)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::MssqlAuthMode;

    fn sample_pg_config(ssl_mode: SslMode) -> ConnectionConfig {
        ConnectionConfig {
            engine: DbEngine::Postgres,
            host: "127.0.0.1".to_string(),
            port: 5432,
            database: "edu_db".to_string(),
            username: "student_01".to_string(),
            password: Some(SecretString::new("OriginalPass!1")),
            ssl_mode,
            trust_server_certificate: false,
            mssql_auth: MssqlAuthMode::SqlLogin,
            connect_timeout_secs: 10,
            application_name: "SchemaForge".to_string(),
        }
    }

    #[test]
    fn pg_reauth_config_rejects_empty_password_and_preserves_connection_params() {
        let base = sample_pg_config(SslMode::Require);
        let empty = SecretString::new("");
        assert!(build_pg_reauth_config(&base, "edu_db", "fallback_user", &empty).is_err());

        let valid = SecretString::new("CandidatePass!2");
        let (cfg, timeout) =
            build_pg_reauth_config(&base, "edu_db", "fallback_user", &valid).unwrap();
        assert_eq!(timeout, Duration::from_secs(10));
        assert_eq!(cfg.get_user(), Some("student_01"));
        assert_eq!(cfg.get_dbname(), Some("edu_db"));
        assert_eq!(cfg.get_ports(), &[5432]);
        assert_eq!(cfg.get_ssl_mode(), tokio_postgres::config::SslMode::Require);

        // Falls back to provided username when base_config.username is empty
        let mut no_user_cfg = sample_pg_config(SslMode::Disable);
        no_user_cfg.username.clear();
        let (fallback_cfg, _) =
            build_pg_reauth_config(&no_user_cfg, "", "pg_student", &valid).unwrap();
        assert_eq!(fallback_cfg.get_user(), Some("pg_student"));
        assert_eq!(fallback_cfg.get_dbname(), Some("postgres"));
        assert_eq!(
            fallback_cfg.get_ssl_mode(),
            tokio_postgres::config::SslMode::Disable
        );
    }

    #[test]
    fn sanitize_pg_auth_error_never_leaks_secret() {
        let secret = "TopSecretPgPass!99";
        let err = DbError::AuthenticationFailed(format!(
            "password authentication failed for password {secret}"
        ));
        let cleaned = sanitize_pg_auth_error(err, secret);
        assert!(!cleaned.to_string().contains(secret));
        assert!(matches!(cleaned, DbError::AuthenticationFailed(_)));
    }

    #[tokio::test]
    async fn update_session_password_replaces_in_memory_secret_and_pool() {
        let base = sample_pg_config(SslMode::Disable);
        let driver = PostgresDriver::new(base).unwrap();
        assert_eq!(
            driver
                .base_config
                .read()
                .await
                .password
                .as_ref()
                .map(|s| s.expose_secret().to_string()),
            Some("OriginalPass!1".to_string())
        );

        let updated = SecretString::new("UpdatedPass!2");
        driver.update_session_password(&updated).await.unwrap();

        assert_eq!(
            driver
                .base_config
                .read()
                .await
                .password
                .as_ref()
                .map(|s| s.expose_secret().to_string()),
            Some("UpdatedPass!2".to_string())
        );
        assert!(driver.pools.read().await.contains_key("edu_db"));
    }
}
