use std::collections::HashMap;
use std::fmt;
use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use chrono::{DateTime, NaiveDate, NaiveDateTime, NaiveTime, Utc};
use deadpool_postgres::{Config as PoolConfig, ManagerConfig, Pool, PoolConfig as DeadpoolPoolConfig, RecyclingMethod, Runtime, Timeouts};
use futures_util::{pin_mut, TryStreamExt};
use rust_decimal::Decimal;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{ClientConfig, DigitallySignedStruct, Error as RustlsError, RootCertStore, SignatureScheme};
use tokio::sync::RwLock;
use tokio_postgres::types::{ToSql, Type};
use tokio_postgres::{CancelToken, NoTls, Row};
use tokio_postgres_rustls::MakeRustlsConnect;
use uuid::Uuid;

use crate::driver::DatabaseDriver;
use crate::{ensure_crypto_provider, ring_crypto_provider};
use crate::error::DbError;
use crate::models::{
    CellValue, ColumnMeta, ConnectionConfig, DbEngine, QueryOptions, QueryResult, ServerInfo,
    SslMode,
};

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
    pool: Pool,
    tls: PgTlsMode,
    active_cancels: Arc<RwLock<HashMap<String, CancelToken>>>,
}

impl PostgresDriver {
    pub fn new(config: ConnectionConfig) -> Result<Self, DbError> {
        let tls = build_tls_mode(config.ssl_mode)?;

        let mut pg_cfg = PoolConfig::new();
        pg_cfg.host = Some(config.host.clone());
        pg_cfg.port = Some(config.port);
        if !config.database.is_empty() {
            pg_cfg.dbname = Some(config.database.clone());
        } else {
            pg_cfg.dbname = Some("postgres".to_string());
        }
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

        let pool = match &tls {
            PgTlsMode::Disabled => pg_cfg.create_pool(Some(Runtime::Tokio1), NoTls),
            PgTlsMode::Rustls(connector) => {
                pg_cfg.create_pool(Some(Runtime::Tokio1), connector.clone())
            }
        }
        .map_err(|e| DbError::PoolError(e.to_string()))?;

        Ok(Self {
            pool,
            tls,
            active_cancels: Arc::new(RwLock::new(HashMap::new())),
        })
    }

    async fn send_cancel(&self, token: CancelToken) -> Result<(), DbError> {
        let res = match &self.tls {
            PgTlsMode::Disabled => token.cancel_query(NoTls).await,
            PgTlsMode::Rustls(connector) => token.cancel_query(connector.clone()).await,
        };
        res.map_err(|e| DbError::ConnectionFailed(format!("failed to cancel query: {e}")))
    }
}

fn map_pg_error(err: tokio_postgres::Error) -> DbError {
    if let Some(db_err) = err.as_db_error() {
        let code = db_err.code().code().to_string();
        if code == "28P01" || code == "28000" {
            return DbError::AuthenticationFailed(db_err.message().to_string());
        }
        if code == "57014" {
            return DbError::QueryCancelled;
        }
        return DbError::QueryFailed {
            message: db_err.message().to_string(),
            code: Some(code),
            detail: db_err.detail().map(str::to_string),
            hint: db_err.hint().map(str::to_string),
        };
    }

    let msg = err.to_string();
    if msg.to_lowercase().contains("password authentication failed") {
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

#[async_trait]
impl DatabaseDriver for PostgresDriver {
    fn engine(&self) -> DbEngine {
        DbEngine::Postgres
    }

    async fn test_connection(&self) -> Result<ServerInfo, DbError> {
        let start = Instant::now();
        let client = self.pool.get().await.map_err(map_pool_error)?;
        let row = client
            .query_one(
                "SELECT version(), current_database(), current_user",
                &[],
            )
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
            return Err(DbError::InvalidConfig("SQL query must not be empty".to_string()));
        }

        let query_id = options
            .query_id
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        let max_rows = options.max_rows.clamp(1, 50_000);
        let start = Instant::now();

        let client = self.pool.get().await.map_err(map_pool_error)?;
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
            let empty_params: [&(dyn ToSql + Sync); 0] = [];
            let stream = client
                .query_raw(trimmed, empty_params)
                .await
                .map_err(map_pg_error)?;

            pin_mut!(stream);

            let mut columns: Vec<ColumnMeta> = Vec::new();
            let mut rows: Vec<Vec<CellValue>> = Vec::new();
            let mut truncated = false;

            while let Some(row) = stream.try_next().await.map_err(map_pg_error)? {
                if columns.is_empty() {
                    columns = row
                        .columns()
                        .iter()
                        .map(|c| ColumnMeta {
                            name: c.name().to_string(),
                            data_type: c.type_().name().to_string(),
                        })
                        .collect();
                }

                if rows.len() >= max_rows {
                    truncated = true;
                    break;
                }

                let mut values = Vec::with_capacity(columns.len());
                for idx in 0..columns.len() {
                    values.push(decode_pg_cell(&row, idx));
                }
                rows.push(values);
            }

            let row_count = rows.len();
            Ok::<QueryResult, DbError>(QueryResult {
                query_id: query_id.clone(),
                columns,
                rows,
                row_count,
                rows_affected: None,
                truncated,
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
        let tokens: Vec<CancelToken> = self.active_cancels.write().await.drain().map(|(_, v)| v).collect();
        for token in tokens {
            let _ = self.send_cancel(token).await;
        }
        self.pool.close();
        Ok(())
    }
}
