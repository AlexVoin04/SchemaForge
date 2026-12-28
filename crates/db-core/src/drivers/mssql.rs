use std::collections::HashMap;
use std::str::FromStr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use bb8::{ManageConnection, Pool};
use chrono::{DateTime, NaiveDate, NaiveDateTime, NaiveTime, Utc};
use futures_util::TryStreamExt;
use rust_decimal::Decimal;
use tiberius::{AuthMethod, Client, ColumnData, Config, EncryptionLevel, QueryItem, Row, ToSql};
use tokio::net::TcpStream;
use tokio::sync::RwLock;
use tokio_util::compat::{Compat, TokioAsyncWriteCompatExt};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::admin::{
    build_create_database_sql, build_create_role_sql, build_drop_database_sql, build_drop_role_sql,
    build_permission_sql, is_role_deletable, is_system_role, ActivitySession,
    CreateDatabaseRequest, CreateRoleRequest, DropDatabaseRequest, DropRoleRequest,
    PermissionEntry, PermissionRequest, RoleInfo, StudentSetupStepResult,
};
use crate::driver::{
    BulkInsertError, BulkInsertOutcome, BulkInsertProgress, DatabaseDriver, RowStreamEvent,
};
use crate::ensure_crypto_provider;
use crate::error::DbError;
use crate::models::{
    CellValue, ColumnInfo, ColumnMeta, ConnectionCapabilities, ConnectionConfig, ConstraintInfo,
    DatabaseInfo, DbEngine, ExplainOptions, ExplainResult, ForeignKeyInfo, IndexInfo, MessageLevel,
    MssqlAuthMode, QueryMessage, QueryOptions, QueryResult, ResultSet, RoutineInfo, SchemaInfo,
    SecretString, ServerInfo, SslMode, TableDataRequest, TableDataResponse, TableDefinition,
    TableInfo, TableMutationPreview, TableMutationRequest, TableMutationResult, TriggerInfo,
    ViewInfo,
};
use crate::security::{quote_identifier, quote_qualified_name};
use crate::sql::crud_gen::decode_hex_bytes;
use crate::sql::{
    build_mutations, build_select_page_query, parse_mssql_showplan_xml, split_batches,
    MutationKind, ParsedBatch, SqlParam,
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

fn build_tiberius_config(cfg: &ConnectionConfig) -> Result<Config, DbError> {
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

    Ok(tiberius_cfg)
}

pub struct MssqlDriver {
    base_config: RwLock<ConnectionConfig>,
    default_database: String,
    pool: RwLock<Option<Pool<MssqlManager>>>,
    active_cancels: Arc<RwLock<HashMap<String, CancellationToken>>>,
}

impl MssqlDriver {
    pub async fn new(cfg: ConnectionConfig) -> Result<Self, DbError> {
        let tiberius_cfg = build_tiberius_config(&cfg)?;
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

        let default_database = cfg.database.clone();
        Ok(Self {
            base_config: RwLock::new(cfg),
            default_database,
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

    async fn switch_database(
        &self,
        conn: &mut ManagedMssqlClient,
        database: Option<&str>,
    ) -> Result<(), DbError> {
        let target = database
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                let d = self.default_database.trim();
                if d.is_empty() {
                    None
                } else {
                    Some(d)
                }
            });

        if let Some(db_name) = target {
            let quoted = quote_identifier(DbEngine::Mssql, db_name)?;
            let use_sql = format!("USE {quoted}");
            let stream = conn
                .client
                .simple_query(use_sql)
                .await
                .map_err(map_tiberius_error)?;
            stream.into_results().await.map_err(map_tiberius_error)?;
        }
        Ok(())
    }
}

fn map_tiberius_error(err: tiberius::error::Error) -> DbError {
    map_tiberius_error_in_batch(err, None)
}

fn map_tiberius_error_in_batch(
    err: tiberius::error::Error,
    batch: Option<&ParsedBatch>,
) -> DbError {
    match err {
        tiberius::error::Error::Server(token) => {
            let code = token.code();
            let msg = token.message().to_string();
            // 18456 = Login failed for user
            // 18487 = Password expired, 18488 = Login requires password change (MUST_CHANGE)
            if code == 18488 {
                return DbError::AuthenticationFailed(
                    "Требуется смена пароля (ошибка 18488). Временно сбросьте пароль без MUST_CHANGE или смените его через SSMS."
                        .to_string(),
                );
            }
            if code == 18487 {
                return DbError::AuthenticationFailed(
                    "Срок действия пароля истёк (ошибка 18487). Временно сбросьте пароль без MUST_CHANGE или смените его через SSMS."
                        .to_string(),
                );
            }
            if code == 18456 || code == 18452 || code == 18470 {
                return DbError::AuthenticationFailed(msg);
            }
            let raw_line = token.line();
            let line = if raw_line > 0 {
                match batch {
                    Some(b) => Some(b.start_line.saturating_add(raw_line.saturating_sub(1))),
                    None => Some(raw_line),
                }
            } else {
                batch.map(|b| b.start_line)
            };
            let detail = if !token.procedure().is_empty() {
                Some(format!(
                    "Procedure: {}, State: {}, Severity: {}",
                    token.procedure(),
                    token.state(),
                    token.class()
                ))
            } else {
                Some(format!(
                    "State: {}, Severity: {}",
                    token.state(),
                    token.class()
                ))
            };
            DbError::QueryFailed {
                message: msg,
                code: Some(code.to_string()),
                detail,
                hint: None,
                position: None,
                line,
                column: None,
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
            .map_or(CellValue::Null, |d| {
                CellValue::Date(d.format("%Y-%m-%d").to_string())
            }),
        ColumnData::Time(_) => row
            .try_get::<NaiveTime, _>(idx)
            .ok()
            .flatten()
            .map_or(CellValue::Null, |t| {
                CellValue::Time(t.format("%H:%M:%S%.f").to_string())
            }),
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

fn mssql_param_error(param: &SqlParam, reason: impl std::fmt::Display) -> DbError {
    if param.column_name.is_empty() {
        DbError::InvalidConfig(format!("Invalid value for type {}: {reason}", param.data_type))
    } else {
        DbError::InvalidConfig(format!(
            "Invalid value for column \"{}\" ({}): {reason}",
            param.column_name, param.data_type
        ))
    }
}

fn cell_value_to_raw_text(value: &CellValue) -> Option<String> {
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

fn parse_mssql_naive_datetime(trimmed: &str) -> Option<NaiveDateTime> {
    NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%dT%H:%M:%S%.f")
        .or_else(|_| NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M:%S%.f"))
        .or_else(|_| NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%dT%H:%M:%S"))
        .or_else(|_| NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M:%S"))
        .or_else(|_| NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%dT%H:%M"))
        .or_else(|_| NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M"))
        .ok()
        .or_else(|| {
            DateTime::parse_from_rfc3339(trimmed)
                .ok()
                .map(|dt| dt.naive_utc())
        })
        .or_else(|| {
            NaiveDate::parse_from_str(trimmed, "%Y-%m-%d")
                .ok()
                .and_then(|d| d.and_hms_opt(0, 0, 0))
        })
}

fn parse_mssql_datetimeoffset(trimmed: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(trimmed)
        .or_else(|_| DateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M:%S%.f %:z"))
        .or_else(|_| DateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M:%S%.f%:z"))
        .or_else(|_| DateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M:%S %:z"))
        .or_else(|_| DateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M:%S%:z"))
        .ok()
        .map(|dt| dt.with_timezone(&Utc))
        .or_else(|| {
            parse_mssql_naive_datetime(trimmed)
                .map(|ndt| DateTime::<Utc>::from_naive_utc_and_offset(ndt, Utc))
        })
}

pub(crate) fn to_mssql_param(param: &SqlParam) -> Result<Box<dyn ToSql>, DbError> {
    let dt = param.data_type.trim().to_lowercase();
    let base = dt.split('(').next().unwrap_or(&dt).trim();

    if matches!(param.value, CellValue::Null) {
        return Ok(match base {
            "varbinary" | "binary" | "image" => Box::new(Option::<Vec<u8>>::None),
            "bit" => Box::new(Option::<bool>::None),
            "tinyint" => Box::new(Option::<u8>::None),
            "smallint" => Box::new(Option::<i16>::None),
            "int" => Box::new(Option::<i32>::None),
            "bigint" => Box::new(Option::<i64>::None),
            "real" => Box::new(Option::<f32>::None),
            "float" => Box::new(Option::<f64>::None),
            "decimal" | "numeric" | "money" | "smallmoney" => Box::new(Option::<Decimal>::None),
            "uniqueidentifier" => Box::new(Option::<Uuid>::None),
            "date" => Box::new(Option::<NaiveDate>::None),
            "time" => Box::new(Option::<NaiveTime>::None),
            "datetime" | "datetime2" | "smalldatetime" => Box::new(Option::<NaiveDateTime>::None),
            "datetimeoffset" => Box::new(Option::<DateTime<Utc>>::None),
            _ => Box::new(Option::<String>::None),
        });
    }

    match base {
        "bit" => match &param.value {
            CellValue::Bool(b) => Ok(Box::new(*b)),
            CellValue::Int(0) => Ok(Box::new(false)),
            CellValue::Int(1) => Ok(Box::new(true)),
            CellValue::Int(other) => Err(mssql_param_error(
                param,
                format!("'{other}' is not a valid bit value (expected 0/1 or true/false)"),
            )),
            other => {
                let raw = cell_value_to_raw_text(other).unwrap_or_default();
                let trimmed = raw.trim();
                match trimmed.to_lowercase().as_str() {
                    "true" | "t" | "1" | "yes" | "y" | "on" => Ok(Box::new(true)),
                    "false" | "f" | "0" | "no" | "n" | "off" => Ok(Box::new(false)),
                    _ => Err(mssql_param_error(
                        param,
                        format!("'{trimmed}' is not a valid bit value (expected true/false or 0/1)"),
                    )),
                }
            }
        },
        "tinyint" => match &param.value {
            CellValue::Int(i) => {
                let v = u8::try_from(*i)
                    .map_err(|_| mssql_param_error(param, format!("value {i} overflows tinyint (0..255)")))?;
                Ok(Box::new(v))
            }
            other => {
                let raw = cell_value_to_raw_text(other).unwrap_or_default();
                let v = raw.trim().parse::<u8>().map_err(|e| {
                    mssql_param_error(param, format!("'{}' is not a valid tinyint ({e})", raw.trim()))
                })?;
                Ok(Box::new(v))
            }
        },
        "smallint" => match &param.value {
            CellValue::Int(i) => {
                let v = i16::try_from(*i)
                    .map_err(|_| mssql_param_error(param, format!("value {i} overflows smallint")))?;
                Ok(Box::new(v))
            }
            other => {
                let raw = cell_value_to_raw_text(other).unwrap_or_default();
                let v = raw.trim().parse::<i16>().map_err(|e| {
                    mssql_param_error(param, format!("'{}' is not a valid smallint ({e})", raw.trim()))
                })?;
                Ok(Box::new(v))
            }
        },
        "int" => match &param.value {
            CellValue::Int(i) => {
                let v = i32::try_from(*i)
                    .map_err(|_| mssql_param_error(param, format!("value {i} overflows int")))?;
                Ok(Box::new(v))
            }
            other => {
                let raw = cell_value_to_raw_text(other).unwrap_or_default();
                let v = raw.trim().parse::<i32>().map_err(|e| {
                    mssql_param_error(param, format!("'{}' is not a valid int ({e})", raw.trim()))
                })?;
                Ok(Box::new(v))
            }
        },
        "bigint" => match &param.value {
            CellValue::Int(i) => Ok(Box::new(*i)),
            other => {
                let raw = cell_value_to_raw_text(other).unwrap_or_default();
                let v = raw.trim().parse::<i64>().map_err(|e| {
                    mssql_param_error(param, format!("'{}' is not a valid bigint ({e})", raw.trim()))
                })?;
                Ok(Box::new(v))
            }
        },
        "real" => match &param.value {
            CellValue::Float(f) if f.is_finite() => Ok(Box::new(*f as f32)),
            CellValue::Int(i) => Ok(Box::new(*i as f32)),
            other => {
                let raw = cell_value_to_raw_text(other).unwrap_or_default();
                let v = raw.trim().parse::<f32>().map_err(|e| {
                    mssql_param_error(param, format!("'{}' is not a valid real ({e})", raw.trim()))
                })?;
                if !v.is_finite() {
                    return Err(mssql_param_error(param, "real value must be finite"));
                }
                Ok(Box::new(v))
            }
        },
        "float" => match &param.value {
            CellValue::Float(f) if f.is_finite() => Ok(Box::new(*f)),
            CellValue::Int(i) => Ok(Box::new(*i as f64)),
            other => {
                let raw = cell_value_to_raw_text(other).unwrap_or_default();
                let v = raw.trim().parse::<f64>().map_err(|e| {
                    mssql_param_error(param, format!("'{}' is not a valid float ({e})", raw.trim()))
                })?;
                if !v.is_finite() {
                    return Err(mssql_param_error(param, "float value must be finite"));
                }
                Ok(Box::new(v))
            }
        },
        "decimal" | "numeric" | "money" | "smallmoney" => match &param.value {
            CellValue::Int(i) => Ok(Box::new(Decimal::from(*i))),
            other => {
                let raw = cell_value_to_raw_text(other).unwrap_or_default();
                let d = Decimal::from_str(raw.trim()).map_err(|e| {
                    mssql_param_error(
                        param,
                        format!("'{}' is not a valid {} value ({e})", raw.trim(), base),
                    )
                })?;
                Ok(Box::new(d))
            }
        },
        "uniqueidentifier" => {
            let raw = cell_value_to_raw_text(&param.value).unwrap_or_default();
            let u = Uuid::parse_str(raw.trim()).map_err(|e| {
                mssql_param_error(
                    param,
                    format!("'{}' is not a valid uniqueidentifier ({e})", raw.trim()),
                )
            })?;
            Ok(Box::new(u))
        }
        "varbinary" | "binary" | "image" => match &param.value {
            CellValue::Bytes(raw) | CellValue::Text(raw) => {
                let bytes = decode_hex_bytes(&param.column_name, &param.data_type, raw)?;
                Ok(Box::new(bytes))
            }
            _ => Err(mssql_param_error(
                param,
                "expected hex bytes (e.g. 0xdeadbeef or \\xdeadbeef)",
            )),
        },
        "date" => {
            let raw = cell_value_to_raw_text(&param.value).unwrap_or_default();
            let d = NaiveDate::parse_from_str(raw.trim(), "%Y-%m-%d").map_err(|e| {
                mssql_param_error(
                    param,
                    format!("'{}' is not a valid date (expected YYYY-MM-DD: {e})", raw.trim()),
                )
            })?;
            Ok(Box::new(d))
        }
        "time" => {
            let raw = cell_value_to_raw_text(&param.value).unwrap_or_default();
            let trimmed = raw.trim();
            let t = NaiveTime::parse_from_str(trimmed, "%H:%M:%S%.f")
                .or_else(|_| NaiveTime::parse_from_str(trimmed, "%H:%M:%S"))
                .or_else(|_| NaiveTime::parse_from_str(trimmed, "%H:%M"))
                .map_err(|e| {
                    mssql_param_error(
                        param,
                        format!("'{trimmed}' is not a valid time (expected HH:MM:SS: {e})"),
                    )
                })?;
            Ok(Box::new(t))
        }
        "datetime" | "datetime2" | "smalldatetime" => {
            let raw = cell_value_to_raw_text(&param.value).unwrap_or_default();
            let trimmed = raw.trim();
            let ndt = parse_mssql_naive_datetime(trimmed).ok_or_else(|| {
                mssql_param_error(
                    param,
                    format!("'{trimmed}' is not a valid {base} value (expected YYYY-MM-DDTHH:MM:SS)"),
                )
            })?;
            Ok(Box::new(ndt))
        }
        "datetimeoffset" => {
            let raw = cell_value_to_raw_text(&param.value).unwrap_or_default();
            let trimmed = raw.trim();
            let dt_utc = parse_mssql_datetimeoffset(trimmed).ok_or_else(|| {
                mssql_param_error(
                    param,
                    format!(
                        "'{trimmed}' is not a valid datetimeoffset value (expected ISO-8601 with timezone)"
                    ),
                )
            })?;
            Ok(Box::new(dt_utc))
        }
        _ => {
            let s = cell_value_to_raw_text(&param.value).unwrap_or_default();
            Ok(Box::new(s))
        }
    }
}

fn format_mssql_type(
    type_name: &str,
    max_len: i16,
    precision: u8,
    scale: u8,
) -> String {
    let lower = type_name.to_lowercase();
    match lower.as_str() {
        "nvarchar" | "nchar" => {
            if max_len < 0 {
                format!("{lower}(max)")
            } else {
                format!("{lower}({})", max_len / 2)
            }
        }
        "varchar" | "char" | "varbinary" | "binary" => {
            if max_len < 0 {
                format!("{lower}(max)")
            } else {
                format!("{lower}({max_len})")
            }
        }
        "decimal" | "numeric" => format!("{lower}({precision},{scale})"),
        _ => lower,
    }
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
            return Err(DbError::InvalidConfig(
                "SQL query must not be empty".to_string(),
            ));
        }

        let batches = split_batches(DbEngine::Mssql, sql);
        let query_id = options
            .query_id
            .unwrap_or_else(|| Uuid::new_v4().to_string());

        if batches.is_empty() {
            return Ok(QueryResult {
                query_id,
                result_sets: Vec::new(),
                messages: vec![QueryMessage {
                    level: MessageLevel::Info,
                    text: "No executable SQL batches found".to_string(),
                    batch_index: None,
                    execution_time_ms: Some(0),
                }],
                total_rows_affected: 0,
                execution_time_ms: 0,
            });
        }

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

        if let Err(e) = self.switch_database(&mut conn, options.database.as_deref()).await {
            conn.broken = true;
            return Err(e);
        }

        let mut need_attention = false;
        let mut mark_broken = false;

        let run_future = async {
            let mut result_sets: Vec<ResultSet> = Vec::new();
            let mut messages: Vec<QueryMessage> = Vec::new();

            for (batch_idx, batch) in batches.iter().enumerate() {
                let batch_start = Instant::now();
                let stream_res = tokio::select! {
                    _ = cancel_token.cancelled() => {
                        need_attention = true;
                        return Err(DbError::QueryCancelled);
                    }
                    s = conn.client.simple_query(&batch.sql) => s,
                };

                let mut stream = match stream_res {
                    Ok(s) => s,
                    Err(e) => {
                        mark_broken = true;
                        return Err(map_tiberius_error_in_batch(e, Some(batch)));
                    }
                };

                let mut current_cols: Option<Vec<ColumnMeta>> = None;
                let mut current_rows: Vec<Vec<CellValue>> = Vec::new();
                let mut current_truncated = false;
                let mut sets_in_batch = 0usize;

                loop {
                    let next_item = tokio::select! {
                        _ = cancel_token.cancelled() => {
                            need_attention = true;
                            return Err(DbError::QueryCancelled);
                        }
                        item = stream.try_next() => item,
                    };

                    match next_item {
                        Ok(Some(QueryItem::Metadata(meta))) => {
                            if let Some(cols) = current_cols.take() {
                                let row_count = current_rows.len();
                                result_sets.push(ResultSet {
                                    columns: cols,
                                    rows: std::mem::take(&mut current_rows),
                                    row_count,
                                    rows_affected: None,
                                    truncated: current_truncated,
                                    batch_index: batch_idx,
                                });
                                sets_in_batch += 1;
                                current_truncated = false;
                            }
                            let cols: Vec<ColumnMeta> = meta
                                .columns()
                                .iter()
                                .map(|c| ColumnMeta {
                                    name: c.name().to_string(),
                                    data_type: format_column_type(c),
                                })
                                .collect();
                            if !cols.is_empty() {
                                current_cols = Some(cols);
                            }
                        }
                        Ok(Some(QueryItem::Row(row))) => {
                            if current_cols.is_none() {
                                current_cols = Some(
                                    row.columns()
                                        .iter()
                                        .map(|c| ColumnMeta {
                                            name: c.name().to_string(),
                                            data_type: format_column_type(c),
                                        })
                                        .collect(),
                                );
                            }

                            if current_rows.len() >= max_rows {
                                current_truncated = true;
                                // Keep draining so subsequent result sets or stream end stay clean
                                continue;
                            }

                            let col_len = current_cols.as_ref().map_or(0, Vec::len);
                            let mut values = Vec::with_capacity(col_len);
                            for idx in 0..col_len {
                                values.push(decode_mssql_cell(&row, idx));
                            }
                            current_rows.push(values);
                        }
                        Ok(None) => break,
                        Err(e) => {
                            mark_broken = true;
                            return Err(map_tiberius_error_in_batch(e, Some(batch)));
                        }
                    }
                }

                if let Some(cols) = current_cols.take() {
                    let row_count = current_rows.len();
                    result_sets.push(ResultSet {
                        columns: cols,
                        rows: std::mem::take(&mut current_rows),
                        row_count,
                        rows_affected: None,
                        truncated: current_truncated,
                        batch_index: batch_idx,
                    });
                    sets_in_batch += 1;
                }

                let elapsed = batch_start.elapsed().as_millis() as u64;
                if sets_in_batch > 0 {
                    messages.push(QueryMessage {
                        level: MessageLevel::Info,
                        text: format!(
                            "Batch #{}: completed with {sets_in_batch} result set(s) ({elapsed} ms)",
                            batch_idx + 1
                        ),
                        batch_index: Some(batch_idx),
                        execution_time_ms: Some(elapsed),
                    });
                } else {
                    messages.push(QueryMessage {
                        level: MessageLevel::Info,
                        text: format!(
                            "Batch #{}: command completed successfully ({elapsed} ms)",
                            batch_idx + 1
                        ),
                        batch_index: Some(batch_idx),
                        execution_time_ms: Some(elapsed),
                    });
                }
            }

            Ok(QueryResult {
                query_id: query_id.clone(),
                result_sets,
                messages,
                total_rows_affected: 0,
                execution_time_ms: start.elapsed().as_millis() as u64,
            })
        };

        let result = if let Some(timeout_ms) = options.timeout_ms {
            match tokio::time::timeout(Duration::from_millis(timeout_ms.max(100)), run_future).await
            {
                Ok(res) => res,
                Err(_) => {
                    cancel_token.cancel();
                    need_attention = true;
                    Err(DbError::Timeout(timeout_ms))
                }
            }
        } else {
            run_future.await
        };

        // Issue a genuine TDS Attention packet (0x06) to abort server-side execution cleanly.
        if need_attention {
            let attn = tokio::time::timeout(Duration::from_secs(3), conn.client.cancel_query()).await;
            if !matches!(attn, Ok(Ok(()))) {
                mark_broken = true;
            }
        }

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
        let _ = self.pool.write().await.take();
        Ok(())
    }

    // --- Stage 2: Metadata Introspection ---

    async fn get_capabilities(&self) -> Result<ConnectionCapabilities, DbError> {
        let pool = self.acquire_pool().await?;
        let mut conn = pool.get().await.map_err(map_bb8_error)?;

        let res = async {
            let caps_sql = "SELECT
                    CAST(SUSER_SNAME() AS NVARCHAR(256)) AS current_user_name,
                    CAST(CASE WHEN ISNULL(IS_SRVROLEMEMBER('sysadmin'), 0) = 1 THEN 1 ELSE 0 END AS BIT) AS is_admin,
                    CAST(CASE WHEN ISNULL(IS_SRVROLEMEMBER('sysadmin'), 0) = 1
                                   OR ISNULL(IS_SRVROLEMEMBER('dbcreator'), 0) = 1
                                   OR ISNULL(HAS_PERMS_BY_NAME(NULL, NULL, 'CREATE ANY DATABASE'), 0) = 1
                              THEN 1 ELSE 0 END AS BIT) AS can_create_db,
                    CAST(CASE WHEN ISNULL(IS_SRVROLEMEMBER('sysadmin'), 0) = 1
                                   OR ISNULL(IS_SRVROLEMEMBER('dbcreator'), 0) = 1
                                   OR ISNULL(HAS_PERMS_BY_NAME(NULL, NULL, 'ALTER ANY DATABASE'), 0) = 1
                              THEN 1 ELSE 0 END AS BIT) AS can_drop_any_db,
                    CAST(CASE WHEN ISNULL(IS_SRVROLEMEMBER('sysadmin'), 0) = 1
                                   OR ISNULL(IS_SRVROLEMEMBER('securityadmin'), 0) = 1
                                   OR ISNULL(HAS_PERMS_BY_NAME(NULL, NULL, 'ALTER ANY LOGIN'), 0) = 1
                              THEN 1 ELSE 0 END AS BIT) AS can_manage_roles,
                    CAST(CASE WHEN ISNULL(IS_SRVROLEMEMBER('sysadmin'), 0) = 1
                                   OR ISNULL(HAS_PERMS_BY_NAME(NULL, NULL, 'VIEW SERVER STATE'), 0) = 1
                                   OR ISNULL(HAS_PERMS_BY_NAME(NULL, NULL, 'VIEW SERVER PERFORMANCE STATE'), 0) = 1
                              THEN 1 ELSE 0 END AS BIT) AS can_view_activity";

            let row = conn
                .client
                .simple_query(caps_sql)
                .await
                .map_err(map_tiberius_error)?
                .into_row()
                .await
                .map_err(map_tiberius_error)?
                .ok_or_else(|| {
                    DbError::Internal("SQL Server returned no capabilities row".to_string())
                })?;

            let current_user = row.get::<&str, _>(0).unwrap_or_default().to_string();
            let is_admin = row.get::<bool, _>(1).unwrap_or(false);
            let can_create_db = row.get::<bool, _>(2).unwrap_or(false);
            let can_drop_any_db = row.get::<bool, _>(3).unwrap_or(false);
            let can_manage_roles = row.get::<bool, _>(4).unwrap_or(false);
            let can_view_activity = row.get::<bool, _>(5).unwrap_or(false);

            let db_rows = conn
                .client
                .simple_query(
                    "SELECT CAST(name AS NVARCHAR(256)),
                            CAST(CASE WHEN owner_sid = SUSER_SID() THEN 1 ELSE 0 END AS BIT),
                            CAST(CASE WHEN ISNULL(HAS_DBACCESS(name), 0) = 1 THEN 1 ELSE 0 END AS BIT)
                     FROM sys.databases
                     WHERE state = 0
                     ORDER BY name ASC",
                )
                .await
                .map_err(map_tiberius_error)?
                .into_first_result()
                .await
                .map_err(map_tiberius_error)?;

            let mut owned_databases = Vec::new();
            let mut accessible_databases = Vec::new();
            for r in db_rows {
                let name = r.get::<&str, _>(0).unwrap_or_default().to_string();
                let is_owner = r.get::<bool, _>(1).unwrap_or(false);
                let has_access = r.get::<bool, _>(2).unwrap_or(false);
                if is_owner {
                    owned_databases.push(name.clone());
                }
                if has_access {
                    accessible_databases.push(name);
                }
            }

            Ok::<ConnectionCapabilities, DbError>(ConnectionCapabilities {
                engine: DbEngine::Mssql,
                current_user,
                is_admin,
                can_create_db,
                can_drop_any_db,
                can_manage_roles,
                can_view_activity,
                owned_databases,
                accessible_databases,
            })
        }
        .await;

        if res.is_err() {
            conn.broken = true;
        }
        res
    }

    async fn list_databases(&self) -> Result<Vec<DatabaseInfo>, DbError> {
        let pool = self.acquire_pool().await?;
        let mut conn = pool.get().await.map_err(map_bb8_error)?;

        let res = async {
            let stream = conn
                .client
                .simple_query(
                    "SELECT CAST(name AS NVARCHAR(256)),
                            CAST(CASE WHEN database_id <= 4 THEN 1 ELSE 0 END AS BIT) AS is_system,
                            CAST(CASE WHEN ISNULL(HAS_DBACCESS(name), 0) = 1 THEN 1 ELSE 0 END AS BIT) AS has_access,
                            CAST(CASE WHEN owner_sid = SUSER_SID() THEN 1 ELSE 0 END AS BIT) AS is_owner,
                            CAST(SUSER_SNAME(owner_sid) AS NVARCHAR(256)) AS owner_name
                     FROM sys.databases
                     WHERE state = 0
                     ORDER BY CASE WHEN database_id <= 4 THEN 1 ELSE 0 END ASC, name ASC",
                )
                .await
                .map_err(map_tiberius_error)?;

            let rows = stream.into_first_result().await.map_err(map_tiberius_error)?;
            Ok::<Vec<DatabaseInfo>, DbError>(
                rows.into_iter()
                    .map(|r| DatabaseInfo {
                        name: r.get::<&str, _>(0).unwrap_or_default().to_string(),
                        is_system: r.get::<bool, _>(1).unwrap_or(false),
                        has_access: r.get::<bool, _>(2).unwrap_or(false),
                        is_owner: r.get::<bool, _>(3).unwrap_or(false),
                        owner_name: r.get::<&str, _>(4).map(str::to_string),
                        public_connect_allowed: None,
                        only_public_connect: None,
                    })
                    .collect(),
            )
        }
        .await;

        if res.is_err() {
            conn.broken = true;
        }
        res
    }

    async fn list_schemas(&self, database: Option<&str>) -> Result<Vec<SchemaInfo>, DbError> {
        let pool = self.acquire_pool().await?;
        let mut conn = pool.get().await.map_err(map_bb8_error)?;

        let res = async {
            self.switch_database(&mut conn, database).await?;
            let stream = conn
                .client
                .simple_query(
                    "SELECT CAST(s.name AS NVARCHAR(256)),
                            CAST(CASE
                                WHEN s.name IN ('sys', 'INFORMATION_SCHEMA', 'guest')
                                     OR s.name LIKE 'db[_]%'
                                THEN 1 ELSE 0 END AS BIT) AS is_system,
                            CAST(CASE
                                WHEN ISNULL(IS_SRVROLEMEMBER('sysadmin'), 0) = 1
                                     OR ISNULL(IS_MEMBER('db_owner'), 0) = 1
                                     OR (ISNULL(HAS_PERMS_BY_NAME(NULL, 'DATABASE', 'CREATE TABLE'), 0) = 1
                                         AND ISNULL(HAS_PERMS_BY_NAME(s.name, 'SCHEMA', 'ALTER'), 0) = 1)
                                THEN 1 ELSE 0 END AS BIT) AS can_create
                     FROM sys.schemas s
                     ORDER BY is_system ASC, CASE WHEN s.name = 'dbo' THEN 0 ELSE 1 END, s.name ASC",
                )
                .await
                .map_err(map_tiberius_error)?;

            let rows = stream.into_first_result().await.map_err(map_tiberius_error)?;
            Ok::<Vec<SchemaInfo>, DbError>(
                rows.into_iter()
                    .map(|r| SchemaInfo {
                        name: r.get::<&str, _>(0).unwrap_or_default().to_string(),
                        is_system: r.get::<bool, _>(1).unwrap_or(false),
                        can_create: Some(r.get::<bool, _>(2).unwrap_or(false)),
                    })
                    .collect(),
            )
        }
        .await;

        if res.is_err() {
            conn.broken = true;
        }
        res
    }

    async fn list_tables(
        &self,
        database: Option<&str>,
        schema: &str,
    ) -> Result<Vec<TableInfo>, DbError> {
        let pool = self.acquire_pool().await?;
        let mut conn = pool.get().await.map_err(map_bb8_error)?;

        let res = async {
            self.switch_database(&mut conn, database).await?;
            let stream = conn
                .client
                .query(
                    "SELECT CAST(s.name AS NVARCHAR(256)),
                            CAST(t.name AS NVARCHAR(256)),
                            CAST('BASE TABLE' AS NVARCHAR(32)),
                            CAST(SUM(CASE WHEN p.index_id IN (0, 1) THEN p.rows ELSE 0 END) AS BIGINT)
                     FROM sys.tables t
                     JOIN sys.schemas s ON s.schema_id = t.schema_id
                     LEFT JOIN sys.partitions p ON p.object_id = t.object_id
                     WHERE s.name = @P1
                       AND t.is_ms_shipped = 0
                     GROUP BY s.name, t.name
                     ORDER BY t.name ASC",
                    &[&schema],
                )
                .await
                .map_err(map_tiberius_error)?;

            let rows = stream.into_first_result().await.map_err(map_tiberius_error)?;
            Ok::<Vec<TableInfo>, DbError>(
                rows.into_iter()
                    .map(|r| TableInfo {
                        schema: r.get::<&str, _>(0).unwrap_or_default().to_string(),
                        name: r.get::<&str, _>(1).unwrap_or_default().to_string(),
                        table_type: r.get::<&str, _>(2).unwrap_or("BASE TABLE").to_string(),
                        estimated_rows: r.get::<i64, _>(3),
                    })
                    .collect(),
            )
        }
        .await;

        if res.is_err() {
            conn.broken = true;
        }
        res
    }

    async fn get_table_details(
        &self,
        database: Option<&str>,
        schema: &str,
        table: &str,
    ) -> Result<TableDefinition, DbError> {
        let pool = self.acquire_pool().await?;
        let mut conn = pool.get().await.map_err(map_bb8_error)?;

        let res = async {
            self.switch_database(&mut conn, database).await?;

            // 1. Columns
            let col_stream = conn
                .client
                .query(
                    "SELECT CAST(c.name AS NVARCHAR(256)),
                            CAST(ty.name AS NVARCHAR(128)),
                            CAST(c.max_length AS SMALLINT),
                            CAST(c.precision AS TINYINT),
                            CAST(c.scale AS TINYINT),
                            CAST(c.is_nullable AS BIT),
                            CAST(dc.definition AS NVARCHAR(MAX)),
                            CAST(CASE WHEN EXISTS (
                                SELECT 1
                                FROM sys.indexes ix
                                JOIN sys.index_columns ic ON ic.object_id = ix.object_id AND ic.index_id = ix.index_id
                                WHERE ix.object_id = c.object_id
                                  AND ix.is_primary_key = 1
                                  AND ic.column_id = c.column_id
                            ) THEN 1 ELSE 0 END AS BIT) AS is_pk,
                            CAST(c.is_identity AS BIT),
                            CAST(c.column_id AS INT),
                            CAST(dc.name AS NVARCHAR(256)),
                            CAST(ep.value AS NVARCHAR(MAX))
                     FROM sys.columns c
                     JOIN sys.objects o ON o.object_id = c.object_id
                     JOIN sys.schemas s ON s.schema_id = o.schema_id
                     JOIN sys.types ty ON ty.user_type_id = c.user_type_id
                     LEFT JOIN sys.default_constraints dc ON dc.parent_object_id = c.object_id AND dc.parent_column_id = c.column_id
                     LEFT JOIN sys.extended_properties ep ON ep.major_id = c.object_id AND ep.minor_id = c.column_id AND ep.class = 1 AND ep.name = N'MS_Description'
                     WHERE s.name = @P1 AND o.name = @P2 AND o.type IN ('U', 'V')
                     ORDER BY c.column_id ASC",
                    &[&schema, &table],
                )
                .await
                .map_err(map_tiberius_error)?;

            let col_rows = col_stream
                .into_first_result()
                .await
                .map_err(map_tiberius_error)?;

            if col_rows.is_empty() {
                return Err(DbError::InvalidIdentifier(format!(
                    "Table '{schema}.{table}' not found"
                )));
            }

            let columns: Vec<ColumnInfo> = col_rows
                .into_iter()
                .map(|r| {
                    let type_name = r.get::<&str, _>(1).unwrap_or("nvarchar");
                    let max_len = r.get::<i16, _>(2).unwrap_or(0);
                    let precision = r.get::<u8, _>(3).unwrap_or(0);
                    let scale = r.get::<u8, _>(4).unwrap_or(0);
                    let is_identity = r.get::<bool, _>(8).unwrap_or(false);
                    ColumnInfo {
                        name: r.get::<&str, _>(0).unwrap_or_default().to_string(),
                        data_type: format_mssql_type(type_name, max_len, precision, scale),
                        is_nullable: r.get::<bool, _>(5).unwrap_or(true),
                        default_value: r.get::<&str, _>(6).map(str::to_string),
                        is_primary_key: r.get::<bool, _>(7).unwrap_or(false),
                        is_identity,
                        identity_generation: if is_identity {
                            Some("identity".to_string())
                        } else {
                            None
                        },
                        max_length: Some(i64::from(max_len)),
                        numeric_precision: Some(i32::from(precision)),
                        numeric_scale: Some(i32::from(scale)),
                        ordinal_position: r.get::<i32, _>(9).unwrap_or(0),
                        comment: r.get::<&str, _>(11).map(str::to_string),
                        default_constraint_name: r.get::<&str, _>(10).map(str::to_string),
                    }
                })
                .collect();

            // 1b. Table comment (MS_Description)
            let tbl_comment_stream = conn
                .client
                .query(
                    "SELECT CAST(ep.value AS NVARCHAR(MAX))
                     FROM sys.objects o
                     JOIN sys.schemas s ON s.schema_id = o.schema_id
                     LEFT JOIN sys.extended_properties ep
                       ON ep.major_id = o.object_id AND ep.minor_id = 0 AND ep.class = 1 AND ep.name = N'MS_Description'
                     WHERE s.name = @P1 AND o.name = @P2 AND o.type IN ('U', 'V')",
                    &[&schema, &table],
                )
                .await
                .map_err(map_tiberius_error)?;
            let table_comment: Option<String> = tbl_comment_stream
                .into_row()
                .await
                .map_err(map_tiberius_error)?
                .and_then(|r| r.get::<&str, _>(0).map(str::to_string));

            // 2. Primary Key (ordered)
            let pk_stream = conn
                .client
                .query(
                    "SELECT CAST(c.name AS NVARCHAR(256))
                     FROM sys.indexes ix
                     JOIN sys.index_columns ic ON ic.object_id = ix.object_id AND ic.index_id = ix.index_id
                     JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
                     JOIN sys.objects o ON o.object_id = ix.object_id
                     JOIN sys.schemas s ON s.schema_id = o.schema_id
                     WHERE s.name = @P1 AND o.name = @P2 AND ix.is_primary_key = 1
                     ORDER BY ic.key_ordinal ASC",
                    &[&schema, &table],
                )
                .await
                .map_err(map_tiberius_error)?;
            let primary_key: Vec<String> = pk_stream
                .into_first_result()
                .await
                .map_err(map_tiberius_error)?
                .into_iter()
                .filter_map(|r| r.get::<&str, _>(0).map(str::to_string))
                .collect();

            // 3. Foreign Keys
            let fk_stream = conn
                .client
                .query(
                    "SELECT CAST(fk.name AS NVARCHAR(256)),
                            CAST(ps.name AS NVARCHAR(256)),
                            CAST(pt.name AS NVARCHAR(256)),
                            CAST(pc.name AS NVARCHAR(256)),
                            CAST(rs.name AS NVARCHAR(256)),
                            CAST(rt.name AS NVARCHAR(256)),
                            CAST(rc.name AS NVARCHAR(256)),
                            CAST(fk.delete_referential_action_desc AS NVARCHAR(64)),
                            CAST(fk.update_referential_action_desc AS NVARCHAR(64))
                     FROM sys.foreign_keys fk
                     JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
                     JOIN sys.tables pt ON pt.object_id = fk.parent_object_id
                     JOIN sys.schemas ps ON ps.schema_id = pt.schema_id
                     JOIN sys.columns pc ON pc.object_id = fkc.parent_object_id AND pc.column_id = fkc.parent_column_id
                     JOIN sys.tables rt ON rt.object_id = fk.referenced_object_id
                     JOIN sys.schemas rs ON rs.schema_id = rt.schema_id
                     JOIN sys.columns rc ON rc.object_id = fkc.referenced_object_id AND rc.column_id = fkc.referenced_column_id
                     WHERE ps.name = @P1 AND pt.name = @P2
                     ORDER BY fk.name ASC, fkc.constraint_column_id ASC",
                    &[&schema, &table],
                )
                .await
                .map_err(map_tiberius_error)?;
            let foreign_keys: Vec<ForeignKeyInfo> = fk_stream
                .into_first_result()
                .await
                .map_err(map_tiberius_error)?
                .into_iter()
                .map(|r| ForeignKeyInfo {
                    name: r.get::<&str, _>(0).unwrap_or_default().to_string(),
                    source_schema: r.get::<&str, _>(1).unwrap_or_default().to_string(),
                    source_table: r.get::<&str, _>(2).unwrap_or_default().to_string(),
                    source_column: r.get::<&str, _>(3).unwrap_or_default().to_string(),
                    target_schema: r.get::<&str, _>(4).unwrap_or_default().to_string(),
                    target_table: r.get::<&str, _>(5).unwrap_or_default().to_string(),
                    target_column: r.get::<&str, _>(6).unwrap_or_default().to_string(),
                    on_delete: r.get::<&str, _>(7).map(|s| s.replace('_', " ")),
                    on_update: r.get::<&str, _>(8).map(|s| s.replace('_', " ")),
                })
                .collect();

            // 4. Indexes
            let idx_stream = conn
                .client
                .query(
                    "SELECT CAST(ix.name AS NVARCHAR(256)),
                            CAST(ix.is_unique AS BIT),
                            CAST(ix.is_primary_key AS BIT),
                            CAST(ix.type_desc AS NVARCHAR(64)),
                            CAST(c.name AS NVARCHAR(256))
                     FROM sys.indexes ix
                     JOIN sys.index_columns ic ON ic.object_id = ix.object_id AND ic.index_id = ix.index_id AND ic.is_included_column = 0
                     JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
                     JOIN sys.tables t ON t.object_id = ix.object_id
                     JOIN sys.schemas s ON s.schema_id = t.schema_id
                     WHERE s.name = @P1 AND t.name = @P2 AND ix.name IS NOT NULL
                     ORDER BY ix.is_primary_key DESC, ix.name ASC, ic.key_ordinal ASC",
                    &[&schema, &table],
                )
                .await
                .map_err(map_tiberius_error)?;

            let mut indexes: Vec<IndexInfo> = Vec::new();
            for r in idx_stream
                .into_first_result()
                .await
                .map_err(map_tiberius_error)?
            {
                let name = r.get::<&str, _>(0).unwrap_or_default().to_string();
                let is_unique = r.get::<bool, _>(1).unwrap_or(false);
                let is_primary = r.get::<bool, _>(2).unwrap_or(false);
                let index_type = r.get::<&str, _>(3).map(str::to_string);
                let col = r.get::<&str, _>(4).unwrap_or_default().to_string();

                if let Some(existing) = indexes.iter_mut().find(|i| i.name == name) {
                    existing.columns.push(col);
                } else {
                    indexes.push(IndexInfo {
                        name,
                        is_unique,
                        is_primary,
                        index_type,
                        columns: vec![col],
                    });
                }
            }

            // 5. Constraints (CHECK + UNIQUE + PRIMARY KEY with column list)
            let con_stream = conn
                .client
                .query(
                    "SELECT CAST(cc.name AS NVARCHAR(256)),
                            CAST('CHECK' AS NVARCHAR(32)),
                            CAST(cc.definition AS NVARCHAR(MAX)),
                            CAST(NULL AS NVARCHAR(256)),
                            CAST(0 AS INT)
                     FROM sys.check_constraints cc
                     JOIN sys.tables t ON t.object_id = cc.parent_object_id
                     JOIN sys.schemas s ON s.schema_id = t.schema_id
                     WHERE s.name = @P1 AND t.name = @P2
                     UNION ALL
                     SELECT CAST(kc.name AS NVARCHAR(256)),
                            CAST(CASE WHEN kc.type = 'PK' THEN 'PRIMARY KEY' ELSE 'UNIQUE' END AS NVARCHAR(32)),
                            CAST(NULL AS NVARCHAR(MAX)),
                            CAST(col.name AS NVARCHAR(256)),
                            CAST(COALESCE(ic.key_ordinal, 0) AS INT)
                     FROM sys.key_constraints kc
                     JOIN sys.tables t ON t.object_id = kc.parent_object_id
                     JOIN sys.schemas s ON s.schema_id = t.schema_id
                     LEFT JOIN sys.index_columns ic
                       ON ic.object_id = kc.parent_object_id
                      AND ic.index_id = kc.unique_index_id
                      AND ic.is_included_column = 0
                     LEFT JOIN sys.columns col
                       ON col.object_id = ic.object_id
                      AND col.column_id = ic.column_id
                     WHERE s.name = @P1 AND t.name = @P2
                     ORDER BY 2 ASC, 1 ASC, 5 ASC",
                    &[&schema, &table],
                )
                .await
                .map_err(map_tiberius_error)?;

            let mut constraints: Vec<ConstraintInfo> = Vec::new();
            for r in con_stream
                .into_first_result()
                .await
                .map_err(map_tiberius_error)?
            {
                let name = r.get::<&str, _>(0).unwrap_or_default().to_string();
                let constraint_type = r.get::<&str, _>(1).unwrap_or_default().to_string();
                let definition = r.get::<&str, _>(2).map(str::to_string);
                let col_name = r.get::<&str, _>(3).map(str::to_string);

                if let Some(existing) = constraints
                    .iter_mut()
                    .find(|c| c.name == name && c.constraint_type == constraint_type)
                {
                    if let Some(cn) = col_name {
                        if !existing.columns.contains(&cn) {
                            existing.columns.push(cn);
                        }
                    }
                } else {
                    constraints.push(ConstraintInfo {
                        name,
                        constraint_type,
                        definition,
                        columns: col_name.into_iter().collect(),
                    });
                }
            }

            // 6. Triggers
            let trig_stream = conn
                .client
                .query(
                    "SELECT CAST(tr.name AS NVARCHAR(256)),
                            CAST(CASE WHEN tr.is_instead_of_trigger = 1 THEN 'INSTEAD OF' ELSE 'AFTER' END AS NVARCHAR(32)),
                            CAST(CASE WHEN tr.is_disabled = 1 THEN 0 ELSE 1 END AS BIT),
                            CAST(OBJECT_DEFINITION(tr.object_id) AS NVARCHAR(MAX)),
                            CAST(te.type_desc AS NVARCHAR(32))
                     FROM sys.triggers tr
                     JOIN sys.tables t ON t.object_id = tr.parent_id
                     JOIN sys.schemas s ON s.schema_id = t.schema_id
                     LEFT JOIN sys.trigger_events te ON te.object_id = tr.object_id
                     WHERE s.name = @P1 AND t.name = @P2
                     ORDER BY tr.name ASC",
                    &[&schema, &table],
                )
                .await
                .map_err(map_tiberius_error)?;

            let mut triggers: Vec<TriggerInfo> = Vec::new();
            for r in trig_stream
                .into_first_result()
                .await
                .map_err(map_tiberius_error)?
            {
                let name = r.get::<&str, _>(0).unwrap_or_default().to_string();
                let timing = r.get::<&str, _>(1).unwrap_or("AFTER").to_string();
                let is_enabled = r.get::<bool, _>(2).unwrap_or(true);
                let definition = r.get::<&str, _>(3).map(str::to_string);
                let event = r.get::<&str, _>(4).map(str::to_string);

                if let Some(existing) = triggers.iter_mut().find(|t| t.name == name) {
                    if let Some(ev) = event {
                        if !existing.events.contains(&ev) {
                            existing.events.push(ev);
                        }
                    }
                } else {
                    triggers.push(TriggerInfo {
                        name,
                        timing,
                        events: event.into_iter().collect(),
                        is_enabled,
                        definition,
                    });
                }
            }

            Ok::<TableDefinition, DbError>(TableDefinition {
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
        .await;

        if res.is_err() {
            conn.broken = true;
        }
        res
    }

    async fn list_views(
        &self,
        database: Option<&str>,
        schema: &str,
    ) -> Result<Vec<ViewInfo>, DbError> {
        let pool = self.acquire_pool().await?;
        let mut conn = pool.get().await.map_err(map_bb8_error)?;

        let res = async {
            self.switch_database(&mut conn, database).await?;
            let stream = conn
                .client
                .query(
                    "SELECT CAST(s.name AS NVARCHAR(256)),
                            CAST(v.name AS NVARCHAR(256)),
                            CAST(OBJECT_DEFINITION(v.object_id) AS NVARCHAR(MAX))
                     FROM sys.views v
                     JOIN sys.schemas s ON s.schema_id = v.schema_id
                     WHERE s.name = @P1
                     ORDER BY v.name ASC",
                    &[&schema],
                )
                .await
                .map_err(map_tiberius_error)?;

            let rows = stream.into_first_result().await.map_err(map_tiberius_error)?;
            Ok::<Vec<ViewInfo>, DbError>(
                rows.into_iter()
                    .map(|r| ViewInfo {
                        schema: r.get::<&str, _>(0).unwrap_or_default().to_string(),
                        name: r.get::<&str, _>(1).unwrap_or_default().to_string(),
                        definition: r.get::<&str, _>(2).map(str::to_string),
                    })
                    .collect(),
            )
        }
        .await;

        if res.is_err() {
            conn.broken = true;
        }
        res
    }

    async fn list_routines(
        &self,
        database: Option<&str>,
        schema: &str,
    ) -> Result<Vec<RoutineInfo>, DbError> {
        let pool = self.acquire_pool().await?;
        let mut conn = pool.get().await.map_err(map_bb8_error)?;

        let res = async {
            self.switch_database(&mut conn, database).await?;
            let stream = conn
                .client
                .query(
                    "SELECT CAST(s.name AS NVARCHAR(256)),
                            CAST(o.name AS NVARCHAR(256)),
                            CAST(CASE WHEN o.type = 'P' THEN 'PROCEDURE' ELSE 'FUNCTION' END AS NVARCHAR(32)),
                            CAST(OBJECT_DEFINITION(o.object_id) AS NVARCHAR(MAX))
                     FROM sys.objects o
                     JOIN sys.schemas s ON s.schema_id = o.schema_id
                     WHERE s.name = @P1
                       AND o.type IN ('P', 'FN', 'IF', 'TF')
                       AND o.is_ms_shipped = 0
                     ORDER BY o.name ASC",
                    &[&schema],
                )
                .await
                .map_err(map_tiberius_error)?;

            let rows = stream.into_first_result().await.map_err(map_tiberius_error)?;
            Ok::<Vec<RoutineInfo>, DbError>(
                rows.into_iter()
                    .map(|r| RoutineInfo {
                        schema: r.get::<&str, _>(0).unwrap_or_default().to_string(),
                        name: r.get::<&str, _>(1).unwrap_or_default().to_string(),
                        routine_type: r.get::<&str, _>(2).unwrap_or("FUNCTION").to_string(),
                        return_type: None,
                        arguments: None,
                        definition: r.get::<&str, _>(3).map(str::to_string),
                    })
                    .collect(),
            )
        }
        .await;

        if res.is_err() {
            conn.broken = true;
        }
        res
    }

    // --- Stage 2: Execution Plan (SHOWPLAN_XML / STATISTICS XML) ---

    async fn explain_query(
        &self,
        sql: &str,
        options: ExplainOptions,
    ) -> Result<ExplainResult, DbError> {
        let batches = split_batches(DbEngine::Mssql, sql);
        if batches.is_empty() {
            return Err(DbError::InvalidConfig(
                "SQL query must not be empty for EXPLAIN".to_string(),
            ));
        }

        let pool = self.acquire_pool().await?;
        let mut conn = pool.get().await.map_err(map_bb8_error)?;
        let (on_cmd, off_cmd) = if options.analyze {
            ("SET STATISTICS XML ON", "SET STATISTICS XML OFF")
        } else {
            ("SET SHOWPLAN_XML ON", "SET SHOWPLAN_XML OFF")
        };

        let res = async {
            self.switch_database(&mut conn, options.database.as_deref())
                .await?;

            conn.client
                .simple_query(on_cmd)
                .await
                .map_err(map_tiberius_error)?
                .into_results()
                .await
                .map_err(map_tiberius_error)?;

            let mut xml_plans: Vec<String> = Vec::new();
            let mut batch_err: Option<DbError> = None;

            for batch in &batches {
                let batch_res = match conn.client.simple_query(&batch.sql).await {
                    Ok(stream) => stream
                        .into_results()
                        .await
                        .map_err(|e| map_tiberius_error_in_batch(e, Some(batch))),
                    Err(e) => Err(map_tiberius_error_in_batch(e, Some(batch))),
                };

                match batch_res {
                    Ok(all_sets) => {
                        for result_set in all_sets {
                            for row in result_set {
                                for idx in 0..row.len() {
                                    if let CellValue::Text(text) = decode_mssql_cell(&row, idx) {
                                        if text.contains("<ShowPlanXML") {
                                            xml_plans.push(text);
                                        }
                                    }
                                }
                            }
                        }
                    }
                    Err(e) => {
                        batch_err = Some(e);
                        break;
                    }
                }
            }

            // Always reset SHOWPLAN/STATISTICS XML mode before returning connection to pool
            let off_ok = match conn.client.simple_query(off_cmd).await {
                Ok(s) => s.into_results().await.is_ok(),
                Err(_) => false,
            };
            if !off_ok {
                conn.broken = true;
            }

            if let Some(err) = batch_err {
                return Err(err);
            }

            // Prefer the last XML plan containing actual query operators (<RelOp),
            // falling back to the very last <ShowPlanXML> payload (e.g. DDL statements).
            let raw_xml = xml_plans
                .iter()
                .rev()
                .find(|xml| xml.contains("<RelOp"))
                .cloned()
                .or_else(|| xml_plans.pop())
                .ok_or_else(|| {
                    DbError::Internal(
                        "SQL Server did not return a SHOWPLAN_XML payload".to_string(),
                    )
                })?;

            Ok::<ExplainResult, DbError>(parse_mssql_showplan_xml(&raw_xml))
        }
        .await;

        if res.is_err() {
            conn.broken = true;
        }
        res
    }

    // --- Stage 2: Editable Data Grid ---

    async fn fetch_table_data(&self, req: &TableDataRequest) -> Result<TableDataResponse, DbError> {
        let start = Instant::now();
        let def = self
            .get_table_details(req.database.as_deref(), &req.schema, &req.table)
            .await?;

        let (data_sql, count_sql, filter_params) =
            build_select_page_query(DbEngine::Mssql, &def, req)?;

        let boxed_params: Vec<Box<dyn ToSql>> = filter_params
            .iter()
            .map(to_mssql_param)
            .collect::<Result<Vec<_>, _>>()?;
        let param_refs: Vec<&dyn ToSql> = boxed_params.iter().map(|b| &**b).collect();

        let pool = self.acquire_pool().await?;
        let mut conn = pool.get().await.map_err(map_bb8_error)?;

        let res = async {
            self.switch_database(&mut conn, req.database.as_deref())
                .await?;

            let count_stream = conn
                .client
                .query(&count_sql, &param_refs)
                .await
                .map_err(map_tiberius_error)?;
            let count_row = count_stream
                .into_row()
                .await
                .map_err(map_tiberius_error)?
                .ok_or_else(|| DbError::Internal("COUNT(*) returned no row".to_string()))?;
            let total_rows = count_row
                .try_get::<i32, _>(0)
                .ok()
                .flatten()
                .map(i64::from)
                .or_else(|| count_row.try_get::<i64, _>(0).ok().flatten())
                .unwrap_or(0)
                .max(0) as u64;

            let data_stream = conn
                .client
                .query(&data_sql, &param_refs)
                .await
                .map_err(map_tiberius_error)?;
            let raw_rows = data_stream
                .into_first_result()
                .await
                .map_err(map_tiberius_error)?;

            let mut rows = Vec::with_capacity(raw_rows.len());
            for row in &raw_rows {
                let mut cells = Vec::with_capacity(row.len());
                for idx in 0..row.len() {
                    cells.push(decode_mssql_cell(row, idx));
                }
                rows.push(cells);
            }

            let page = req.page.max(1);
            let page_size = req.page_size.clamp(1, 50_000);

            Ok::<TableDataResponse, DbError>(TableDataResponse {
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
        .await;

        if res.is_err() {
            conn.broken = true;
        }
        res
    }

    async fn preview_table_mutations(
        &self,
        req: &TableMutationRequest,
    ) -> Result<TableMutationPreview, DbError> {
        let def = self
            .get_table_details(req.database.as_deref(), &req.schema, &req.table)
            .await?;
        let batch = build_mutations(DbEngine::Mssql, &def, req)?;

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
        let batch = build_mutations(DbEngine::Mssql, &def, req)?;

        let pool = self.acquire_pool().await?;
        let mut conn = pool.get().await.map_err(map_bb8_error)?;

        if let Err(e) = self.switch_database(&mut conn, req.database.as_deref()).await {
            conn.broken = true;
            return Err(e);
        }

        conn.client
            .begin_transaction()
            .await
            .map_err(map_tiberius_error)?;

        let mut inserted: u64 = 0;
        let mut updated: u64 = 0;
        let mut deleted: u64 = 0;

        let exec_res: Result<(), DbError> = async {
            for stmt in &batch.statements {
                let boxed_params: Vec<Box<dyn ToSql>> = stmt
                    .params
                    .iter()
                    .map(to_mssql_param)
                    .collect::<Result<Vec<_>, _>>()?;
                let param_refs: Vec<&dyn ToSql> = boxed_params.iter().map(|b| &**b).collect();

                let result = conn
                    .client
                    .execute(&stmt.parameterized_sql, &param_refs)
                    .await
                    .map_err(map_tiberius_error)?;
                let affected = result.total();

                match stmt.kind {
                    MutationKind::Insert => inserted = inserted.saturating_add(affected),
                    MutationKind::Update => updated = updated.saturating_add(affected),
                    MutationKind::Delete => deleted = deleted.saturating_add(affected),
                }
            }
            Ok(())
        }
        .await;

        match exec_res {
            Ok(()) => {
                if let Err(e) = conn.client.commit_transaction().await {
                    conn.broken = true;
                    return Err(map_tiberius_error(e));
                }
                Ok(TableMutationResult {
                    applied: true,
                    inserted,
                    updated,
                    deleted,
                    execution_time_ms: start.elapsed().as_millis() as u64,
                    sql: batch.full_preview_sql,
                })
            }
            Err(err) => {
                if conn.client.rollback_transaction().await.is_err() {
                    conn.broken = true;
                }
                Err(err)
            }
        }
    }

    async fn execute_ddl_transaction(
        &self,
        database: Option<&str>,
        statements: &[String],
    ) -> Result<u64, DbError> {
        if statements.is_empty() {
            return Ok(0);
        }

        let pool = self.acquire_pool().await?;
        let mut conn = pool.get().await.map_err(map_bb8_error)?;

        if let Err(e) = self.switch_database(&mut conn, database).await {
            conn.broken = true;
            return Err(e);
        }

        conn.client
            .begin_transaction()
            .await
            .map_err(map_tiberius_error)?;

        let exec_res: Result<(), DbError> = async {
            for stmt in statements {
                let trimmed = stmt.trim();
                if trimmed.is_empty() {
                    continue;
                }
                conn.client
                    .simple_query(trimmed)
                    .await
                    .map_err(map_tiberius_error)?
                    .into_results()
                    .await
                    .map_err(map_tiberius_error)?;
            }
            Ok(())
        }
        .await;

        match exec_res {
            Ok(()) => {
                if let Err(e) = conn.client.commit_transaction().await {
                    conn.broken = true;
                    return Err(map_tiberius_error(e));
                }
                Ok(statements.len() as u64)
            }
            Err(err) => {
                if conn.client.rollback_transaction().await.is_err() {
                    conn.broken = true;
                }
                Err(err)
            }
        }
    }

    // --- Stage 4: Streaming Export & Transactional Bulk Import ---

    async fn stream_query_rows(
        &self,
        sql: &str,
        database: Option<&str>,
        tx: tokio::sync::mpsc::Sender<Result<RowStreamEvent, DbError>>,
    ) -> Result<(), DbError> {
        let pool = self.acquire_pool().await?;
        let mut conn = pool.get().await.map_err(map_bb8_error)?;

        if let Err(e) = self.switch_database(&mut conn, database).await {
            conn.broken = true;
            return Err(e);
        }

        let mut mark_broken = false;
        let run_res: Result<(), DbError> = async {
            let mut stream = conn
                .client
                .simple_query(sql)
                .await
                .map_err(map_tiberius_error)?;

            const CHUNK_SIZE: usize = 256;
            let mut chunk: Vec<Vec<CellValue>> = Vec::with_capacity(CHUNK_SIZE);
            let mut sent_columns = false;

            loop {
                match stream.try_next().await {
                    Ok(Some(QueryItem::Metadata(meta))) => {
                        if !sent_columns && !meta.columns().is_empty() {
                            let cols: Vec<ColumnMeta> = meta
                                .columns()
                                .iter()
                                .map(|c| ColumnMeta {
                                    name: c.name().to_string(),
                                    data_type: format_column_type(c),
                                })
                                .collect();
                            sent_columns = true;
                            if tx.send(Ok(RowStreamEvent::Columns(cols))).await.is_err() {
                                mark_broken = true;
                                return Ok(());
                            }
                        }
                    }
                    Ok(Some(QueryItem::Row(row))) => {
                        if !sent_columns {
                            let cols: Vec<ColumnMeta> = row
                                .columns()
                                .iter()
                                .map(|c| ColumnMeta {
                                    name: c.name().to_string(),
                                    data_type: format_column_type(c),
                                })
                                .collect();
                            sent_columns = true;
                            if tx.send(Ok(RowStreamEvent::Columns(cols))).await.is_err() {
                                mark_broken = true;
                                return Ok(());
                            }
                        }
                        let mut cells = Vec::with_capacity(row.len());
                        for idx in 0..row.len() {
                            cells.push(decode_mssql_cell(&row, idx));
                        }
                        chunk.push(cells);
                        if chunk.len() >= CHUNK_SIZE {
                            let out = std::mem::replace(&mut chunk, Vec::with_capacity(CHUNK_SIZE));
                            if tx.send(Ok(RowStreamEvent::Rows(out))).await.is_err() {
                                mark_broken = true;
                                return Ok(());
                            }
                        }
                    }
                    Ok(None) => break,
                    Err(e) => {
                        mark_broken = true;
                        let _ = tx.send(Err(map_tiberius_error(e))).await;
                        return Ok(());
                    }
                }
            }

            if !chunk.is_empty() {
                let _ = tx.send(Ok(RowStreamEvent::Rows(chunk))).await;
            }
            Ok(())
        }
        .await;

        if mark_broken || run_res.is_err() {
            conn.broken = true;
        }
        run_res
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
        let qualified = quote_qualified_name(DbEngine::Mssql, &[schema, table])?;
        let col_list = columns
            .iter()
            .map(|c| quote_identifier(DbEngine::Mssql, &c.name))
            .collect::<Result<Vec<_>, _>>()?
            .join(", ");

        let pool = self.acquire_pool().await?;
        let mut conn = pool.get().await.map_err(map_bb8_error)?;

        if let Err(e) = self.switch_database(&mut conn, database).await {
            conn.broken = true;
            return Err(e);
        }

        conn.client
            .begin_transaction()
            .await
            .map_err(map_tiberius_error)?;

        for ddl in pre_create_statements {
            let trimmed = ddl.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Err(e) = async {
                conn.client
                    .simple_query(trimmed)
                    .await
                    .map_err(map_tiberius_error)?
                    .into_results()
                    .await
                    .map_err(map_tiberius_error)?;
                Ok::<(), DbError>(())
            }
            .await
            {
                if conn.client.rollback_transaction().await.is_err() {
                    conn.broken = true;
                }
                return Err(e);
            }
        }

        let total_rows = rows.len();
        let col_count = columns.len().max(1);
        // SQL Server allows at most 2100 parameters per RPC call and 1000 row constructors per INSERT.
        let batch_size = (1950 / col_count).clamp(1, 200);

        let mut inserted_rows = 0usize;
        let mut offset = 0usize;

        while offset < total_rows {
            let end = (offset + batch_size).min(total_rows);
            let slice = &rows[offset..end];

            // Create a savepoint so a failed batch can be probed row-by-row for exact error reporting
            let save_err: Option<DbError> = {
                match conn
                    .client
                    .simple_query("SAVE TRANSACTION sf_import_batch")
                    .await
                {
                    Ok(s) => s.into_results().await.err().map(map_tiberius_error),
                    Err(e) => Some(map_tiberius_error(e)),
                }
            };
            if let Some(e) = save_err {
                let _ = conn.client.rollback_transaction().await;
                conn.broken = true;
                return Err(e);
            }

            match execute_mssql_multi_insert(&mut conn.client, &qualified, &col_list, columns, slice)
                .await
            {
                Ok(n) => {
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
                Err(batch_err) => {
                    // Roll back to savepoint and probe row-by-row to identify exact row number
                    let mut failing = BulkInsertError {
                        row_number: offset + 1,
                        column: None,
                        message: batch_err.to_string(),
                        rolled_back: true,
                    };

                    let rb_ok = match conn
                        .client
                        .simple_query("ROLLBACK TRANSACTION sf_import_batch")
                        .await
                    {
                        Ok(s) => s.into_results().await.is_ok(),
                        Err(_) => false,
                    };

                    if rb_ok {
                        for (rel_idx, row) in slice.iter().enumerate() {
                            if let Err(err) = execute_mssql_multi_insert(
                                &mut conn.client,
                                &qualified,
                                &col_list,
                                columns,
                                std::slice::from_ref(row),
                            )
                            .await
                            {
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

                    if conn.client.rollback_transaction().await.is_err() {
                        conn.broken = true;
                    }
                    return Ok(Err(failing));
                }
            }
        }

        if let Err(e) = conn.client.commit_transaction().await {
            conn.broken = true;
            return Err(map_tiberius_error(e));
        }

        Ok(Ok(BulkInsertOutcome {
            inserted_rows,
            execution_time_ms: start.elapsed().as_millis() as u64,
        }))
    }

    // --- Stage 4: Administration ---

    async fn create_database(&self, req: &CreateDatabaseRequest) -> Result<String, DbError> {
        let stmts = build_create_database_sql(DbEngine::Mssql, req)?;
        let pool = self.acquire_pool().await?;
        let mut conn = pool.get().await.map_err(map_bb8_error)?;
        let res = async {
            self.switch_database(&mut conn, Some("master")).await?;
            for stmt in &stmts {
                conn.client
                    .simple_query(stmt)
                    .await
                    .map_err(map_tiberius_error)?
                    .into_results()
                    .await
                    .map_err(map_tiberius_error)?;
            }
            Ok::<String, DbError>(stmts.join("\n"))
        }
        .await;
        if res.is_err() {
            conn.broken = true;
        }
        res
    }

    async fn drop_database(&self, req: &DropDatabaseRequest) -> Result<String, DbError> {
        let stmts = build_drop_database_sql(DbEngine::Mssql, req)?;
        let pool = self.acquire_pool().await?;
        let mut conn = pool.get().await.map_err(map_bb8_error)?;
        let res = async {
            self.switch_database(&mut conn, Some("master")).await?;
            for stmt in &stmts {
                conn.client
                    .simple_query(stmt)
                    .await
                    .map_err(map_tiberius_error)?
                    .into_results()
                    .await
                    .map_err(map_tiberius_error)?;
            }
            Ok::<String, DbError>(stmts.join("\n"))
        }
        .await;
        if res.is_err() {
            conn.broken = true;
        }
        res
    }

    async fn list_roles(&self, database: Option<&str>) -> Result<Vec<RoleInfo>, DbError> {
        let pool = self.acquire_pool().await?;
        let mut conn = pool.get().await.map_err(map_bb8_error)?;

        let res = async {
            let mut memberships: HashMap<String, Vec<String>> = HashMap::new();
            let mem_sql = "SELECT CAST(m.name AS NVARCHAR(256)) AS member_name,
                                  CAST(r.name AS NVARCHAR(256)) AS role_name
                           FROM sys.server_role_members srm
                           JOIN sys.server_principals m ON m.principal_id = srm.member_principal_id
                           JOIN sys.server_principals r ON r.principal_id = srm.role_principal_id
                           ORDER BY m.name, r.name";
            if let Ok(stream) = conn.client.simple_query(mem_sql).await {
                if let Ok(rows) = stream.into_first_result().await {
                    for r in rows {
                        let member = r
                            .try_get::<&str, _>(0)
                            .ok()
                            .flatten()
                            .unwrap_or_default()
                            .to_ascii_lowercase();
                        let role = r
                            .try_get::<&str, _>(1)
                            .ok()
                            .flatten()
                            .unwrap_or_default()
                            .to_string();
                        if !member.is_empty() && !role.is_empty() {
                            let entry = memberships.entry(member).or_default();
                            if !entry.iter().any(|x| x.eq_ignore_ascii_case(&role)) {
                                entry.push(role);
                            }
                        }
                    }
                }
            }

            // Query server logins and server roles
            let sql = "SELECT CAST(sp.name AS NVARCHAR(256)),
                              CAST(sp.type_desc AS NVARCHAR(64)),
                              CAST(sp.is_disabled AS BIT) AS is_disabled,
                              CAST(sp.default_database_name AS NVARCHAR(256)),
                              CAST(ISNULL(IS_SRVROLEMEMBER('sysadmin', sp.name), 0) AS BIT) AS is_sysadmin,
                              CAST(ISNULL(IS_SRVROLEMEMBER('dbcreator', sp.name), 0) AS BIT) AS is_dbcreator,
                              CAST(ISNULL(IS_SRVROLEMEMBER('securityadmin', sp.name), 0) AS BIT) AS is_secadmin,
                              CAST(CASE WHEN EXISTS (
                                  SELECT 1
                                  FROM sys.server_permissions perm
                                  WHERE perm.permission_name = 'CREATE ANY DATABASE'
                                    AND perm.state IN ('G', 'W')
                                    AND (
                                        perm.grantee_principal_id = sp.principal_id
                                        OR perm.grantee_principal_id IN (
                                            SELECT srm.role_principal_id
                                            FROM sys.server_role_members srm
                                            WHERE srm.member_principal_id = sp.principal_id
                                        )
                                    )
                              ) THEN 1 ELSE 0 END AS BIT) AS has_create_any_db,
                              CAST(ISNULL(sp.is_fixed_role, 0) AS BIT) AS is_fixed_role,
                              CAST(SUSER_SNAME() AS NVARCHAR(256)) AS current_login
                       FROM sys.server_principals sp
                       WHERE sp.type IN ('S', 'U', 'G', 'R')
                         AND sp.name NOT LIKE '##%'
                         AND sp.name NOT LIKE 'NT %'
                       ORDER BY CASE WHEN sp.type = 'R' THEN 1 ELSE 0 END, sp.name ASC";

            let mut roles = Vec::new();
            let mut current_login = String::new();
            let stream = conn
                .client
                .simple_query(sql)
                .await
                .map_err(map_tiberius_error)?;
            let rows = stream
                .into_first_result()
                .await
                .map_err(map_tiberius_error)?;

            for r in rows {
                let name = r
                    .try_get::<&str, _>(0)
                    .ok()
                    .flatten()
                    .unwrap_or_default()
                    .to_string();
                let type_desc = r
                    .try_get::<&str, _>(1)
                    .ok()
                    .flatten()
                    .unwrap_or("SQL_LOGIN")
                    .to_string();
                let is_disabled = r.try_get::<bool, _>(2).ok().flatten().unwrap_or(false);
                let default_db = r.try_get::<&str, _>(3).ok().flatten().map(str::to_string);
                let is_sysadmin = r.try_get::<bool, _>(4).ok().flatten().unwrap_or(false);
                let is_dbcreator = r.try_get::<bool, _>(5).ok().flatten().unwrap_or(false);
                let is_secadmin = r.try_get::<bool, _>(6).ok().flatten().unwrap_or(false);
                let has_create_any_db = r.try_get::<bool, _>(7).ok().flatten().unwrap_or(false);
                let is_fixed_role = r.try_get::<bool, _>(8).ok().flatten().unwrap_or(false);
                if current_login.is_empty() {
                    current_login = r
                        .try_get::<&str, _>(9)
                        .ok()
                        .flatten()
                        .unwrap_or_default()
                        .to_string();
                }

                let is_login = type_desc != "SERVER_ROLE";
                let mut member_of = memberships
                    .remove(&name.to_ascii_lowercase())
                    .unwrap_or_default();
                if is_sysadmin && !member_of.iter().any(|m| m.eq_ignore_ascii_case("sysadmin")) {
                    member_of.push("sysadmin".to_string());
                }
                if is_dbcreator && !member_of.iter().any(|m| m.eq_ignore_ascii_case("dbcreator")) {
                    member_of.push("dbcreator".to_string());
                }
                if is_secadmin
                    && !member_of
                        .iter()
                        .any(|m| m.eq_ignore_ascii_case("securityadmin"))
                {
                    member_of.push("securityadmin".to_string());
                }

                let is_system =
                    is_fixed_role || is_system_role(DbEngine::Mssql, &name, &type_desc);
                let is_deletable = !is_system
                    && is_role_deletable(DbEngine::Mssql, &name, &type_desc, &current_login);

                roles.push(RoleInfo {
                    name,
                    is_login,
                    is_superuser: is_sysadmin,
                    can_create_db: is_sysadmin || is_dbcreator || has_create_any_db,
                    is_db_creator: is_dbcreator,
                    can_create_role: is_sysadmin || is_secadmin,
                    is_disabled,
                    role_type: type_desc,
                    member_of,
                    default_database: default_db,
                    is_system,
                    is_deletable,
                });
            }

            // Also include database roles from the active database if accessible
            if (database.is_some() || !self.default_database.is_empty())
                && self.switch_database(&mut conn, database).await.is_ok()
            {
                let db_sql = "SELECT CAST(dp.name AS NVARCHAR(256)),
                                     CAST(dp.type_desc AS NVARCHAR(64)),
                                     CAST(ISNULL(dp.is_fixed_role, 0) AS BIT) AS is_fixed_role
                              FROM sys.database_principals dp
                              WHERE dp.type IN ('R', 'S', 'U')
                                AND dp.principal_id > 4
                                AND dp.name NOT IN ('guest', 'INFORMATION_SCHEMA', 'sys')
                              ORDER BY dp.type, dp.name";
                if let Ok(stream) = conn.client.simple_query(db_sql).await {
                    if let Ok(rows) = stream.into_first_result().await {
                        for r in rows {
                            let name = r
                                .try_get::<&str, _>(0)
                                .ok()
                                .flatten()
                                .unwrap_or_default()
                                .to_string();
                            let type_desc = r
                                .try_get::<&str, _>(1)
                                .ok()
                                .flatten()
                                .unwrap_or("DATABASE_ROLE")
                                .to_string();
                            let is_fixed =
                                r.try_get::<bool, _>(2).ok().flatten().unwrap_or(false);
                            if !roles
                                .iter()
                                .any(|existing| existing.name.eq_ignore_ascii_case(&name))
                            {
                                let is_system = is_fixed
                                    || is_system_role(DbEngine::Mssql, &name, &type_desc);
                                let is_deletable = !is_system
                                    && is_role_deletable(
                                        DbEngine::Mssql,
                                        &name,
                                        &type_desc,
                                        &current_login,
                                    );
                                roles.push(RoleInfo {
                                    name,
                                    is_login: type_desc != "DATABASE_ROLE",
                                    is_superuser: false,
                                    can_create_db: false,
                                    is_db_creator: false,
                                    can_create_role: false,
                                    is_disabled: false,
                                    role_type: type_desc,
                                    member_of: Vec::new(),
                                    default_database: database.map(str::to_string),
                                    is_system,
                                    is_deletable,
                                });
                            }
                        }
                    }
                }
            }

            Ok::<Vec<RoleInfo>, DbError>(roles)
        }
        .await;

        if res.is_err() {
            conn.broken = true;
        }
        res
    }

    async fn create_role(&self, req: &CreateRoleRequest) -> Result<String, DbError> {
        let stmts = build_create_role_sql(DbEngine::Mssql, req, false)?;
        let preview_stmts = build_create_role_sql(DbEngine::Mssql, req, true)?;
        let pool = self.acquire_pool().await?;
        let mut conn = pool.get().await.map_err(map_bb8_error)?;
        let res = async {
            self.switch_database(&mut conn, Some("master")).await?;
            for stmt in &stmts {
                conn.client
                    .simple_query(stmt)
                    .await
                    .map_err(map_tiberius_error)?
                    .into_results()
                    .await
                    .map_err(map_tiberius_error)?;
            }
            Ok::<String, DbError>(preview_stmts.join("\n"))
        }
        .await;
        if res.is_err() {
            conn.broken = true;
        }
        res
    }

    async fn drop_role(&self, req: &DropRoleRequest) -> Result<String, DbError> {
        let stmts = build_drop_role_sql(DbEngine::Mssql, req)?;
        let pool = self.acquire_pool().await?;
        let mut conn = pool.get().await.map_err(map_bb8_error)?;
        let res = async {
            self.switch_database(&mut conn, Some("master")).await?;
            for stmt in &stmts {
                conn.client
                    .simple_query(stmt)
                    .await
                    .map_err(map_tiberius_error)?
                    .into_results()
                    .await
                    .map_err(map_tiberius_error)?;
            }
            Ok::<String, DbError>(stmts.join("\n"))
        }
        .await;
        if res.is_err() {
            conn.broken = true;
        }
        res
    }

    async fn list_permissions(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        table: Option<&str>,
    ) -> Result<Vec<PermissionEntry>, DbError> {
        let pool = self.acquire_pool().await?;
        let mut conn = pool.get().await.map_err(map_bb8_error)?;

        let res = async {
            self.switch_database(&mut conn, database).await?;

            let sql = "SELECT TOP 500
                              pr.name AS grantee,
                              CASE perm.class WHEN 3 THEN 'SCHEMA' ELSE 'TABLE' END AS object_type,
                              CASE perm.class
                                  WHEN 3 THEN SCHEMA_NAME(perm.major_id)
                                  ELSE OBJECT_SCHEMA_NAME(perm.major_id)
                              END AS schema_name,
                              CASE perm.class
                                  WHEN 1 THEN OBJECT_NAME(perm.major_id)
                                  ELSE NULL
                              END AS object_name,
                              perm.permission_name,
                              CAST(CASE WHEN perm.state = 'W' THEN 1 ELSE 0 END AS BIT) AS is_grantable
                       FROM sys.database_permissions perm
                       JOIN sys.database_principals pr ON pr.principal_id = perm.grantee_principal_id
                       WHERE perm.class IN (1, 3)
                         AND perm.state IN ('G', 'W')
                         AND (@P1 IS NULL OR
                              (CASE perm.class WHEN 3 THEN SCHEMA_NAME(perm.major_id) ELSE OBJECT_SCHEMA_NAME(perm.major_id) END) = @P1)
                         AND (@P2 IS NULL OR
                              (perm.class = 1 AND OBJECT_NAME(perm.major_id) = @P2))
                       ORDER BY schema_name, object_name, grantee, perm.permission_name";

            let stream = conn
                .client
                .query(sql, &[&schema, &table])
                .await
                .map_err(map_tiberius_error)?;
            let rows = stream.into_first_result().await.map_err(map_tiberius_error)?;

            Ok::<Vec<PermissionEntry>, DbError>(
                rows.into_iter()
                    .map(|r| PermissionEntry {
                        grantee: r.try_get::<&str, _>(0).ok().flatten().unwrap_or_default().to_string(),
                        object_type: r.try_get::<&str, _>(1).ok().flatten().unwrap_or("TABLE").to_string(),
                        schema: r.try_get::<&str, _>(2).ok().flatten().unwrap_or_default().to_string(),
                        object_name: r.try_get::<&str, _>(3).ok().flatten().map(str::to_string),
                        privilege: r.try_get::<&str, _>(4).ok().flatten().unwrap_or_default().to_string(),
                        is_grantable: r.try_get::<bool, _>(5).ok().flatten().unwrap_or(false),
                    })
                    .collect(),
            )
        }
        .await;

        if res.is_err() {
            conn.broken = true;
        }
        res
    }

    async fn apply_permission(&self, req: &PermissionRequest) -> Result<String, DbError> {
        let sql = build_permission_sql(DbEngine::Mssql, req)?;
        let pool = self.acquire_pool().await?;
        let mut conn = pool.get().await.map_err(map_bb8_error)?;
        let res = async {
            self.switch_database(&mut conn, req.database.as_deref()).await?;
            conn.client
                .simple_query(&sql)
                .await
                .map_err(map_tiberius_error)?
                .into_results()
                .await
                .map_err(map_tiberius_error)?;
            Ok::<String, DbError>(sql)
        }
        .await;
        if res.is_err() {
            conn.broken = true;
        }
        res
    }

    async fn list_activity(&self) -> Result<Vec<ActivitySession>, DbError> {
        let pool = self.acquire_pool().await?;
        let mut conn = pool.get().await.map_err(map_bb8_error)?;

        let res = async {
            let sql = "SELECT CAST(s.session_id AS INT) AS pid,
                              ISNULL(s.login_name, N'') AS username,
                              ISNULL(DB_NAME(ISNULL(r.database_id, s.database_id)), N'') AS db_name,
                              ISNULL(s.program_name, N'') AS app_name,
                              ISNULL(s.host_name, N'') AS client_addr,
                              ISNULL(r.status, s.status) AS state,
                              r.wait_type AS wait_event,
                              CONVERT(VARCHAR(30), r.start_time, 127) AS query_start,
                              CAST(r.total_elapsed_time AS BIGINT) AS duration_ms,
                              ISNULL(t.text, N'') AS query_text,
                              CAST(CASE WHEN s.session_id = @@SPID THEN 1 ELSE 0 END AS BIT) AS is_current
                       FROM sys.dm_exec_sessions s
                       LEFT JOIN sys.dm_exec_requests r ON s.session_id = r.session_id
                       OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) t
                       WHERE s.is_user_process = 1
                       ORDER BY CASE WHEN r.session_id IS NOT NULL THEN 0 ELSE 1 END, s.session_id ASC";

            let stream = conn
                .client
                .simple_query(sql)
                .await
                .map_err(map_tiberius_error)?;
            let rows = stream.into_first_result().await.map_err(map_tiberius_error)?;

            Ok::<Vec<ActivitySession>, DbError>(
                rows.into_iter()
                    .map(|r| ActivitySession {
                        pid: r.try_get::<i32, _>(0).ok().flatten().unwrap_or(0),
                        username: r.try_get::<&str, _>(1).ok().flatten().unwrap_or_default().to_string(),
                        database: r.try_get::<&str, _>(2).ok().flatten().unwrap_or_default().to_string(),
                        application_name: r.try_get::<&str, _>(3).ok().flatten().unwrap_or_default().to_string(),
                        client_addr: r.try_get::<&str, _>(4).ok().flatten().unwrap_or_default().to_string(),
                        state: r.try_get::<&str, _>(5).ok().flatten().unwrap_or("sleeping").to_string(),
                        wait_event: r.try_get::<&str, _>(6).ok().flatten().map(str::to_string),
                        query_start: r.try_get::<&str, _>(7).ok().flatten().map(str::to_string),
                        duration_ms: r.try_get::<i64, _>(8).ok().flatten(),
                        query: r.try_get::<&str, _>(9).ok().flatten().unwrap_or_default().to_string(),
                        is_current: r.try_get::<bool, _>(10).ok().flatten().unwrap_or(false),
                    })
                    .collect(),
            )
        }
        .await;

        if res.is_err() {
            conn.broken = true;
        }
        res
    }

    async fn cancel_backend_session(&self, _pid: i32) -> Result<bool, DbError> {
        Err(DbError::Unsupported(
            "SQL Server does not support soft query cancel by SPID; use Terminate Session (KILL <spid>)".to_string(),
        ))
    }

    async fn terminate_backend_session(&self, pid: i32) -> Result<bool, DbError> {
        if pid <= 50 {
            return Err(DbError::InvalidConfig(format!(
                "Refusing to KILL system SQL Server SPID {pid}"
            )));
        }
        let pool = self.acquire_pool().await?;
        let mut conn = pool.get().await.map_err(map_bb8_error)?;
        let sql = format!("KILL {pid}");
        let res = async {
            conn.client
                .simple_query(sql)
                .await
                .map_err(map_tiberius_error)?
                .into_results()
                .await
                .map_err(map_tiberius_error)?;
            Ok::<bool, DbError>(true)
        }
        .await;
        if res.is_err() {
            conn.broken = true;
        }
        res
    }

    async fn execute_admin_steps(
        &self,
        statements: &[String],
    ) -> Result<Vec<StudentSetupStepResult>, DbError> {
        let pool = self.acquire_pool().await?;
        let mut conn = pool.get().await.map_err(map_bb8_error)?;
        if let Err(e) = self.switch_database(&mut conn, Some("master")).await {
            conn.broken = true;
            return Err(e);
        }

        let mut results = Vec::with_capacity(statements.len());
        for stmt in statements {
            let step_res = match conn.client.simple_query(stmt).await {
                Ok(stream) => stream
                    .into_results()
                    .await
                    .map(|_| ())
                    .map_err(map_tiberius_error),
                Err(e) => Err(map_tiberius_error(e)),
            };
            match step_res {
                Ok(()) => results.push(StudentSetupStepResult {
                    sql: stmt.clone(),
                    ok: true,
                    error: None,
                }),
                Err(err) => {
                    let is_transport = matches!(
                        err,
                        DbError::ConnectionFailed(_) | DbError::Timeout(_) | DbError::PoolError(_)
                    );
                    results.push(StudentSetupStepResult {
                        sql: stmt.clone(),
                        ok: false,
                        error: Some(err.to_string()),
                    });
                    if is_transport {
                        conn.broken = true;
                        break;
                    }
                }
            }
        }
        Ok(results)
    }

    async fn execute_secret_ddl(&self, statements: &[String]) -> Result<(), DbError> {
        let pool = self.acquire_pool().await?;
        let mut conn = pool.get().await.map_err(map_bb8_error)?;
        let res = async {
            self.switch_database(&mut conn, Some("master")).await?;
            for stmt in statements {
                conn.client
                    .simple_query(stmt)
                    .await
                    .map_err(map_tiberius_error)?
                    .into_results()
                    .await
                    .map_err(map_tiberius_error)?;
            }
            Ok::<(), DbError>(())
        }
        .await;
        if res.is_err() {
            conn.broken = true;
        }
        res
    }

    async fn update_session_password(&self, new_password: &SecretString) -> Result<(), DbError> {
        let updated_cfg = {
            let mut cfg = self.base_config.write().await;
            if cfg.mssql_auth != MssqlAuthMode::SqlLogin {
                return Ok(());
            }
            cfg.password = Some(new_password.clone());
            cfg.clone()
        };

        let tiberius_cfg = build_tiberius_config(&updated_cfg)?;
        let connect_timeout = Duration::from_secs(updated_cfg.connect_timeout_secs.max(1));
        let manager = MssqlManager {
            config: tiberius_cfg,
            connect_timeout,
        };

        let new_pool = Pool::builder()
            .max_size(8)
            .connection_timeout(connect_timeout)
            .build(manager)
            .await
            .map_err(|e| DbError::PoolError(e.to_string()))?;

        let mut pool_guard = self.pool.write().await;
        *pool_guard = Some(new_pool);
        Ok(())
    }
}

async fn execute_mssql_multi_insert(
    client: &mut Client<Compat<TcpStream>>,
    qualified: &str,
    col_list: &str,
    columns: &[ColumnInfo],
    rows: &[Vec<CellValue>],
) -> Result<usize, DbError> {
    if rows.is_empty() {
        return Ok(0);
    }

    let mut params: Vec<Box<dyn ToSql>> = Vec::new();
    let mut row_tuples: Vec<String> = Vec::with_capacity(rows.len());

    for row in rows {
        let mut placeholders = Vec::with_capacity(columns.len());
        for (col_idx, col) in columns.iter().enumerate() {
            let val = row.get(col_idx).unwrap_or(&CellValue::Null);
            if matches!(val, CellValue::Null) {
                placeholders.push("NULL".to_string());
            } else {
                let p_idx = params.len() + 1;
                placeholders.push(format!("@P{p_idx}"));
                let sql_param = SqlParam {
                    column_name: col.name.clone(),
                    value: val.clone(),
                    data_type: col.data_type.clone(),
                };
                params.push(to_mssql_param(&sql_param)?);
            }
        }
        row_tuples.push(format!("({})", placeholders.join(", ")));
    }

    let sql = format!(
        "INSERT INTO {qualified} ({col_list}) VALUES {}",
        row_tuples.join(", ")
    );
    let param_refs: Vec<&dyn ToSql> = params.iter().map(|b| &**b).collect();

    let res = client
        .execute(&sql, &param_refs)
        .await
        .map_err(map_tiberius_error)?;
    Ok(res.total() as usize)
}
