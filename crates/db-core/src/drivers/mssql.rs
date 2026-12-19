use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use bb8::{ManageConnection, Pool};
use chrono::{DateTime, NaiveDate, NaiveDateTime, NaiveTime, Utc};
use futures_util::TryStreamExt;
use tiberius::{AuthMethod, Client, ColumnData, Config, EncryptionLevel, QueryItem, Row};
use tokio::net::TcpStream;
use tokio::sync::RwLock;
use tokio_util::compat::{Compat, TokioAsyncWriteCompatExt};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::driver::DatabaseDriver;
use crate::ensure_crypto_provider;
use crate::error::DbError;
use crate::models::{
    CellValue, ColumnMeta, ConnectionConfig, DbEngine, MssqlAuthMode, QueryOptions, QueryResult,
    ServerInfo, SslMode,
};

pub struct ManagedMssqlClient {
    client: Client<Compat<TcpStream>>,
    broken: bool,
}

#[derive(Clone)]
struct MssqlManager {
    config: Config,
    connect_timeout: Duration,
}

impl ManageConnection for MssqlManager {
    type Connection = ManagedMssqlClient;
    type Error = DbError;

    async fn connect(&self) -> Result<Self::Connection, Self::Error> {
        ensure_crypto_provider();

        let addr = self.config.get_addr();
        let tcp = tokio::time::timeout(self.connect_timeout, TcpStream::connect(addr))
            .await
            .map_err(|_| DbError::Timeout(self.connect_timeout.as_millis() as u64))?
            .map_err(|e| DbError::ConnectionFailed(format!("TCP connect failed: {e}")))?;

        let _ = tcp.set_nodelay(true);

        let client = tokio::time::timeout(
            self.connect_timeout,
            Client::connect(self.config.clone(), tcp.compat_write()),
        )
        .await
        .map_err(|_| DbError::Timeout(self.connect_timeout.as_millis() as u64))?
        .map_err(map_tiberius_error)?;

        Ok(ManagedMssqlClient {
            client,
            broken: false,
        })
    }

    async fn is_valid(&self, conn: &mut Self::Connection) -> Result<(), Self::Error> {
        let res = conn.client.simple_query("SELECT 1").await;
        match res {
            Ok(stream) => {
                if let Err(e) = stream.into_results().await {
                    conn.broken = true;
                    return Err(map_tiberius_error(e));
                }
                Ok(())
            }
            Err(e) => {
                conn.broken = true;
                Err(map_tiberius_error(e))
            }
        }
    }

    fn has_broken(&self, conn: &mut Self::Connection) -> bool {
        conn.broken
    }
}

struct CancelGuard {
    query_id: String,
    active: Arc<RwLock<HashMap<String, CancellationToken>>>,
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

pub struct MssqlDriver {
    pool: RwLock<Option<Pool<MssqlManager>>>,
    active_cancels: Arc<RwLock<HashMap<String, CancellationToken>>>,
}

impl MssqlDriver {
    pub async fn new(cfg: ConnectionConfig) -> Result<Self, DbError> {
        let mut tiberius_cfg = Config::new();
        tiberius_cfg.host(&cfg.host);
        tiberius_cfg.port(cfg.port);
        if !cfg.database.is_empty() {
            tiberius_cfg.database(&cfg.database);
        }
        if !cfg.application_name.is_empty() {
            tiberius_cfg.application_name(&cfg.application_name);
        }

        if cfg.trust_server_certificate {
            tiberius_cfg.trust_cert();
        }

        tiberius_cfg.encryption(match cfg.ssl_mode {
            SslMode::Disable => EncryptionLevel::Off,
            SslMode::Prefer | SslMode::Require | SslMode::VerifyCa | SslMode::VerifyFull => {
                EncryptionLevel::Required
            }
        });

        let auth = match cfg.mssql_auth {
            MssqlAuthMode::SqlLogin => {
                let password = cfg
                    .password
                    .as_ref()
                    .map(|p| p.expose_secret())
                    .unwrap_or_default();
                AuthMethod::sql_server(cfg.username.clone(), password.to_string())
            }
            MssqlAuthMode::WindowsIntegrated => {
                #[cfg(windows)]
                {
                    AuthMethod::Integrated
                }
                #[cfg(not(windows))]
                {
                    return Err(DbError::Unsupported(
                        "Windows Integrated Authentication (SSPI) is only available in the Windows Desktop build".to_string(),
                    ));
                }
            }
            MssqlAuthMode::WindowsCredentials => {
                #[cfg(windows)]
                {
                    let password = cfg
                        .password
                        .as_ref()
                        .map(|p| p.expose_secret())
                        .unwrap_or_default();
                    AuthMethod::windows(cfg.username.clone(), password.to_string())
                }
                #[cfg(not(windows))]
                {
                    return Err(DbError::Unsupported(
                        "Windows SSPI credential authentication is only available in the Windows Desktop build".to_string(),
                    ));
                }
            }
        };
        tiberius_cfg.authentication(auth);

        let connect_timeout = Duration::from_secs(cfg.connect_timeout_secs.max(1));
        let manager = MssqlManager {
            config: tiberius_cfg,
            connect_timeout,
        };

        let pool = Pool::builder()
            .max_size(8)
            .connection_timeout(connect_timeout)
            .build(manager)
            .await
            .map_err(|e| DbError::PoolError(e.to_string()))?;

        Ok(Self {
            pool: RwLock::new(Some(pool)),
            active_cancels: Arc::new(RwLock::new(HashMap::new())),
        })
    }

    async fn acquire_pool(&self) -> Result<Pool<MssqlManager>, DbError> {
        self.pool
            .read()
            .await
            .clone()
            .ok_or_else(|| DbError::PoolError("SQL Server connection pool is closed".to_string()))
    }
}

fn map_tiberius_error(err: tiberius::error::Error) -> DbError {
    match err {
        tiberius::error::Error::Server(token) => {
            let code = token.code();
            let msg = token.message().to_string();
            // 18456 = Login failed for user
            if code == 18456 || code == 18452 || code == 18470 {
                return DbError::AuthenticationFailed(msg);
            }
            DbError::QueryFailed {
                message: msg,
                code: Some(code.to_string()),
                detail: None,
                hint: None,
            }
        }
        other => {
            let msg = other.to_string();
            if msg.to_lowercase().contains("login failed") {
                DbError::AuthenticationFailed(msg)
            } else {
                DbError::ConnectionFailed(msg)
            }
        }
    }
}

fn map_bb8_error(err: bb8::RunError<DbError>) -> DbError {
    match err {
        bb8::RunError::User(e) => e,
        bb8::RunError::TimedOut => {
            DbError::ConnectionFailed("timed out waiting for a SQL Server connection".to_string())
        }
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

fn decode_mssql_cell(row: &Row, idx: usize) -> CellValue {
    let data = match row.try_get::<ColumnData<'_>, _>(idx) {
        Ok(Some(d)) => d,
        Ok(None) => return CellValue::Null,
        Err(_) => return decode_mssql_fallback(row, idx),
    };

    match data {
        ColumnData::U8(v) => v.map_or(CellValue::Null, |x| CellValue::Int(i64::from(x))),
        ColumnData::I16(v) => v.map_or(CellValue::Null, |x| CellValue::Int(i64::from(x))),
        ColumnData::I32(v) => v.map_or(CellValue::Null, |x| CellValue::Int(i64::from(x))),
        ColumnData::I64(v) => v.map_or(CellValue::Null, |x| CellValue::BigInt(x.to_string())),
        ColumnData::F32(v) => v.map_or(CellValue::Null, |x| {
            if x.is_finite() {
                CellValue::Float(f64::from(x))
            } else {
                CellValue::Text(x.to_string())
            }
        }),
        ColumnData::F64(v) => v.map_or(CellValue::Null, |x| {
            if x.is_finite() {
                CellValue::Float(x)
            } else {
                CellValue::Text(x.to_string())
            }
        }),
        ColumnData::Bit(v) => v.map_or(CellValue::Null, CellValue::Bool),
        ColumnData::String(v) => v
            .as_ref()
            .map_or(CellValue::Null, |s| CellValue::Text(s.to_string())),
        ColumnData::Guid(v) => v.map_or(CellValue::Null, |g| CellValue::Uuid(g.to_string())),
        ColumnData::Binary(v) => v
            .as_ref()
            .map_or(CellValue::Null, |b| CellValue::Bytes(format_hex(b.as_ref()))),
        ColumnData::Numeric(v) => v.map_or(CellValue::Null, |n| CellValue::Decimal(n.to_string())),
        ColumnData::Xml(v) => v
            .as_ref()
            .map_or(CellValue::Null, |x| CellValue::Text(x.to_string())),
        ColumnData::Date(_) => row
            .try_get::<NaiveDate, _>(idx)
            .ok()
            .flatten()
            .map_or(CellValue::Null, |d| CellValue::Date(d.format("%Y-%m-%d").to_string())),
        ColumnData::Time(_) => row
            .try_get::<NaiveTime, _>(idx)
            .ok()
            .flatten()
            .map_or(CellValue::Null, |t| CellValue::Time(t.format("%H:%M:%S%.f").to_string())),
        ColumnData::DateTime(_) | ColumnData::SmallDateTime(_) | ColumnData::DateTime2(_) => row
            .try_get::<NaiveDateTime, _>(idx)
            .ok()
            .flatten()
            .map_or(CellValue::Null, |dt| {
                CellValue::Timestamp(dt.format("%Y-%m-%dT%H:%M:%S%.f").to_string())
            }),
        ColumnData::DateTimeOffset(_) => row
            .try_get::<DateTime<Utc>, _>(idx)
            .ok()
            .flatten()
            .map_or(CellValue::Null, |dt| CellValue::Timestamp(dt.to_rfc3339())),
    }
}

fn decode_mssql_fallback(row: &Row, idx: usize) -> CellValue {
    if let Ok(Some(s)) = row.try_get::<&str, _>(idx) {
        CellValue::Text(s.to_string())
    } else {
        CellValue::Null
    }
}

fn format_column_type(col: &tiberius::Column) -> String {
    format!("{:?}", col.column_type()).to_lowercase()
}

#[async_trait]
impl DatabaseDriver for MssqlDriver {
    fn engine(&self) -> DbEngine {
        DbEngine::Mssql
    }

    async fn test_connection(&self) -> Result<ServerInfo, DbError> {
        let start = Instant::now();
        let pool = self.acquire_pool().await?;
        let mut conn = pool.get().await.map_err(map_bb8_error)?;

        let res = async {
            let stream = conn
                .client
                .simple_query(
                    "SELECT CAST(@@VERSION AS NVARCHAR(MAX)), CAST(DB_NAME() AS NVARCHAR(256)), CAST(SUSER_SNAME() AS NVARCHAR(256))",
                )
                .await
                .map_err(map_tiberius_error)?;

            let row = stream
                .into_row()
                .await
                .map_err(map_tiberius_error)?
                .ok_or_else(|| {
                    DbError::ConnectionFailed("SQL Server returned no server info row".to_string())
                })?;

            let latency_ms = start.elapsed().as_millis() as u64;
            Ok::<ServerInfo, DbError>(ServerInfo {
                engine: DbEngine::Mssql,
                version: row.get::<&str, _>(0).unwrap_or("SQL Server").to_string(),
                database: row.get::<&str, _>(1).unwrap_or_default().to_string(),
                current_user: row.get::<&str, _>(2).unwrap_or_default().to_string(),
                latency_ms,
            })
        }
        .await;

        if res.is_err() {
            conn.broken = true;
        }
        res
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
        let cancel_token = CancellationToken::new();
        self.active_cancels
            .write()
            .await
            .insert(query_id.clone(), cancel_token.clone());

        let _guard = CancelGuard {
            query_id: query_id.clone(),
            active: Arc::clone(&self.active_cancels),
        };

        let start = Instant::now();
        let pool = self.acquire_pool().await?;
        let mut conn = pool.get().await.map_err(map_bb8_error)?;
        let mut mark_broken = false;

        let run_future = async {
            let mut stream = match conn.client.simple_query(trimmed).await {
                Ok(s) => s,
                Err(e) => {
                    mark_broken = true;
                    return Err(map_tiberius_error(e));
                }
            };

            let mut columns: Vec<ColumnMeta> = Vec::new();
            let mut rows: Vec<Vec<CellValue>> = Vec::new();
            let mut truncated = false;

            loop {
                let next_item = tokio::select! {
                    _ = cancel_token.cancelled() => {
                        mark_broken = true;
                        return Err(DbError::QueryCancelled);
                    }
                    item = stream.try_next() => item,
                };

                match next_item {
                    Ok(Some(QueryItem::Metadata(meta))) => {
                        if columns.is_empty() {
                            columns = meta
                                .columns()
                                .iter()
                                .map(|c| ColumnMeta {
                                    name: c.name().to_string(),
                                    data_type: format_column_type(c),
                                })
                                .collect();
                        }
                    }
                    Ok(Some(QueryItem::Row(row))) => {
                        if columns.is_empty() {
                            columns = row
                                .columns()
                                .iter()
                                .map(|c| ColumnMeta {
                                    name: c.name().to_string(),
                                    data_type: format_column_type(c),
                                })
                                .collect();
                        }

                        if rows.len() >= max_rows {
                            truncated = true;
                            mark_broken = true;
                            break;
                        }

                        let mut values = Vec::with_capacity(columns.len());
                        for idx in 0..columns.len() {
                            values.push(decode_mssql_cell(&row, idx));
                        }
                        rows.push(values);
                    }
                    Ok(None) => break,
                    Err(e) => {
                        mark_broken = true;
                        return Err(map_tiberius_error(e));
                    }
                }
            }

            let row_count = rows.len();
            Ok(QueryResult {
                query_id: query_id.clone(),
                columns,
                rows,
                row_count,
                rows_affected: None,
                truncated,
                execution_time_ms: start.elapsed().as_millis() as u64,
            })
        };

        let result = if let Some(timeout_ms) = options.timeout_ms {
            match tokio::time::timeout(Duration::from_millis(timeout_ms.max(100)), run_future).await
            {
                Ok(res) => res,
                Err(_) => {
                    cancel_token.cancel();
                    mark_broken = true;
                    Err(DbError::Timeout(timeout_ms))
                }
            }
        } else {
            run_future.await
        };

        if mark_broken {
            conn.broken = true;
        }
        result
    }

    async fn cancel_query(&self, query_id: &str) -> Result<bool, DbError> {
        let token = self.active_cancels.read().await.get(query_id).cloned();
        if let Some(t) = token {
            t.cancel();
            Ok(true)
        } else {
            Ok(false)
        }
    }

    async fn close(&self) -> Result<(), DbError> {
        let tokens: Vec<CancellationToken> = self
            .active_cancels
            .write()
            .await
            .drain()
            .map(|(_, v)| v)
            .collect();
        for t in tokens {
            t.cancel();
        }
        // Dropping the bb8 pool closes all idle and returned TDS sockets immediately.
        let _ = self.pool.write().await.take();
        Ok(())
    }
}
