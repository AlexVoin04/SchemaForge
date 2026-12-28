use std::fmt;

use axum::extract::{Path, State};
use axum::http::header::SET_COOKIE;
use axum::http::{HeaderMap, HeaderValue};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::{Deserialize, Serialize};

use schemaforge_db_core::{
    create_driver_with_pg_policy, ConnectionConfig, DbEngine, ExplainOptions, ExplainResult,
    MssqlAuthMode, QueryOptions, QueryResult, SecretString, ServerInfo, SslMode,
};

use crate::auth::{build_session_cookie, extract_session_token};
use crate::config::PresetsConfig;
use crate::error::ApiError;
use crate::session::ConnectionSummary;
use crate::AppState;

/// Connection request DTO. Deliberately implements a redacted `Debug` so
/// passwords can never appear in logs.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectRequest {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub preset_id: Option<String>,
    #[serde(default)]
    pub engine: Option<DbEngine>,
    #[serde(default)]
    pub host: Option<String>,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    pub database: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: Option<SecretString>,
    #[serde(default)]
    pub ssl_mode: Option<SslMode>,
    #[serde(default)]
    pub trust_server_certificate: Option<bool>,
    #[serde(default)]
    pub mssql_auth: Option<MssqlAuthMode>,
    #[serde(default)]
    pub connect_timeout_secs: Option<u64>,
}

impl fmt::Debug for ConnectRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ConnectRequest")
            .field("name", &self.name)
            .field("preset_id", &self.preset_id)
            .field("engine", &self.engine)
            .field("host", &self.host)
            .field("port", &self.port)
            .field("database", &self.database)
            .field("username", &self.username)
            .field("password", &self.password.as_ref().map(|_| "[REDACTED]"))
            .field("ssl_mode", &self.ssl_mode)
            .field("trust_server_certificate", &self.trust_server_certificate)
            .field("mssql_auth", &self.mssql_auth)
            .finish()
    }
}

pub struct ResolvedConnection {
    pub display_name: String,
    pub preset_id: Option<String>,
    pub config: ConnectionConfig,
}

/// Resolves a client `ConnectRequest` against `presets.json`.
/// When `lock_custom_hosts` is enabled, the client MUST supply a valid `preset_id`
/// and host/port/engine/TLS parameters are taken strictly from the server-side preset.
pub fn resolve_connection_config(
    req: ConnectRequest,
    presets: &PresetsConfig,
) -> Result<ResolvedConnection, ApiError> {
    if presets.lock_custom_hosts {
        let preset_id = req.preset_id.as_deref().ok_or_else(|| {
            ApiError::forbidden(
                "CUSTOM_HOSTS_LOCKED",
                "Custom hosts are disabled by presets.json; select a predefined server preset",
            )
        })?;

        let preset = presets
            .servers
            .iter()
            .find(|p| p.id == preset_id)
            .ok_or_else(|| {
                ApiError::forbidden(
                    "CUSTOM_HOSTS_LOCKED",
                    format!("Unknown server preset '{preset_id}'"),
                )
            })?;

        let database = if req.database.trim().is_empty() {
            preset.default_database.clone().unwrap_or_default()
        } else {
            req.database.trim().to_string()
        };

        let config = ConnectionConfig {
            engine: preset.engine,
            host: preset.host.clone(),
            port: preset.port,
            database,
            username: req.username.trim().to_string(),
            password: req.password,
            ssl_mode: preset.ssl_mode,
            trust_server_certificate: preset.trust_server_certificate,
            mssql_auth: req.mssql_auth.unwrap_or(preset.mssql_auth),
            connect_timeout_secs: req.connect_timeout_secs.unwrap_or(15).clamp(2, 120),
            application_name: "SchemaForge".to_string(),
        };

        let display_name = req
            .name
            .filter(|n| !n.trim().is_empty())
            .unwrap_or_else(|| preset.name.clone());

        return Ok(ResolvedConnection {
            display_name,
            preset_id: Some(preset.id.clone()),
            config,
        });
    }

    // Unlocked mode: preset may optionally prefill host/port/engine/TLS.
    let preset = req
        .preset_id
        .as_deref()
        .and_then(|id| presets.servers.iter().find(|p| p.id == id));

    if req.preset_id.is_some() && preset.is_none() {
        return Err(ApiError::bad_request("Referenced server preset was not found"));
    }

    let engine = req
        .engine
        .or_else(|| preset.map(|p| p.engine))
        .ok_or_else(|| ApiError::bad_request("Database engine is required"))?;

    let host = req
        .host
        .filter(|h| !h.trim().is_empty())
        .or_else(|| preset.map(|p| p.host.clone()))
        .ok_or_else(|| ApiError::bad_request("Server host is required"))?;

    let port = req
        .port
        .filter(|&p| p > 0)
        .or_else(|| preset.map(|p| p.port))
        .unwrap_or_else(|| engine.default_port());

    let database = if req.database.trim().is_empty() {
        preset
            .and_then(|p| p.default_database.clone())
            .unwrap_or_default()
    } else {
        req.database.trim().to_string()
    };

    let ssl_mode = req
        .ssl_mode
        .or_else(|| preset.map(|p| p.ssl_mode))
        .unwrap_or_default();

    let trust_server_certificate = req
        .trust_server_certificate
        .or_else(|| preset.map(|p| p.trust_server_certificate))
        .unwrap_or(false);

    let mssql_auth = req
        .mssql_auth
        .or_else(|| preset.map(|p| p.mssql_auth))
        .unwrap_or_default();

    let display_name = req
        .name
        .filter(|n| !n.trim().is_empty())
        .or_else(|| preset.map(|p| p.name.clone()))
        .unwrap_or_else(|| format!("{host}:{port}"));

    Ok(ResolvedConnection {
        display_name,
        preset_id: preset.map(|p| p.id.clone()),
        config: ConnectionConfig {
            engine,
            host: host.trim().to_string(),
            port,
            database,
            username: req.username.trim().to_string(),
            password: req.password,
            ssl_mode,
            trust_server_certificate,
            mssql_auth,
            connect_timeout_secs: req.connect_timeout_secs.unwrap_or(15).clamp(2, 120),
            application_name: "SchemaForge".to_string(),
        },
    })
}

pub async fn test_connection(
    State(state): State<AppState>,
    Json(req): Json<ConnectRequest>,
) -> Result<Json<ServerInfo>, ApiError> {
    let presets_snapshot = {
        let store = state.presets.read().await;
        store.effective_config()
    };
    let resolved = resolve_connection_config(req, &presets_snapshot)?;

    tracing::info!(
        engine = %resolved.config.engine,
        host = %resolved.config.host,
        port = resolved.config.port,
        "testing database connection"
    );

    let driver = create_driver_with_pg_policy(
        resolved.config,
        &state.config.allowed_hosts,
        state.config.pg_auto_revoke_public_connect,
    )
    .await?;
    let info_res = driver.test_connection().await;
    let _ = driver.close().await;

    Ok(Json(info_res?))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CreateConnectionResponse {
    connection: ConnectionSummary,
    server_info: ServerInfo,
    #[serde(skip_serializing_if = "Option::is_none")]
    session_token: Option<String>,
}

pub async fn create_connection(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<ConnectRequest>,
) -> Result<Response, ApiError> {
    let presets_snapshot = {
        let store = state.presets.read().await;
        store.effective_config()
    };
    let resolved = resolve_connection_config(req, &presets_snapshot)?;

    let engine = resolved.config.engine;
    let host = resolved.config.host.clone();
    let port = resolved.config.port;
    let requested_db = resolved.config.database.clone();
    let requested_user = resolved.config.username.clone();

    tracing::info!(
        engine = %engine,
        host = %host,
        port = port,
        "establishing database connection"
    );

    let driver = create_driver_with_pg_policy(
        resolved.config,
        &state.config.allowed_hosts,
        state.config.pg_auto_revoke_public_connect,
    )
    .await?;
    let server_info = match driver.test_connection().await {
        Ok(info) => info,
        Err(err) => {
            let _ = driver.close().await;
            return Err(err.into());
        }
    };

    let existing_token = extract_session_token(&headers);
    let session_id = state
        .sessions
        .ensure_session(existing_token.as_deref())
        .await;

    let effective_db = if server_info.database.is_empty() {
        requested_db
    } else {
        server_info.database.clone()
    };
    let effective_user = if server_info.current_user.is_empty() {
        requested_user
    } else {
        server_info.current_user.clone()
    };

    let connection = state
        .sessions
        .add_connection(
            &session_id,
            resolved.display_name,
            resolved.preset_id,
            engine,
            host,
            port,
            effective_db,
            effective_user,
            server_info.version.clone(),
            driver,
        )
        .await;

    let session_token = if state.config.mode.is_desktop() {
        Some(session_id.clone())
    } else {
        None
    };

    let mut resp = Json(CreateConnectionResponse {
        connection,
        server_info,
        session_token,
    })
    .into_response();

    if !state.config.mode.is_desktop() {
        let cookie = build_session_cookie(
            session_id,
            state.config.cookie_secure,
            state.config.session_ttl_secs,
        );
        if let Ok(val) = HeaderValue::from_str(&cookie.to_string()) {
            resp.headers_mut().append(SET_COOKIE, val);
        }
    }

    Ok(resp)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListConnectionsResponse {
    pub connections: Vec<ConnectionSummary>,
}

pub async fn list_connections(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Json<ListConnectionsResponse> {
    let connections = match extract_session_token(&headers) {
        Some(token) => state.sessions.list_connections(&token).await,
        None => Vec::new(),
    };
    Json(ListConnectionsResponse { connections })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteConnectionResponse {
    pub ok: bool,
}

pub async fn delete_connection(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<DeleteConnectionResponse>, ApiError> {
    let token = extract_session_token(&headers)
        .ok_or_else(|| ApiError::unauthorized("No active session"))?;

    if !state.sessions.remove_connection(&token, &id).await {
        return Err(ApiError::not_found("Connection not found in current session"));
    }

    Ok(Json(DeleteConnectionResponse { ok: true }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecuteQueryRequest {
    pub sql: String,
    #[serde(default)]
    pub database: Option<String>,
    #[serde(default)]
    pub query_id: Option<String>,
    #[serde(default)]
    pub max_rows: Option<usize>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
}

pub async fn execute_query(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<ExecuteQueryRequest>,
) -> Result<Json<QueryResult>, ApiError> {
    let token = extract_session_token(&headers)
        .ok_or_else(|| ApiError::unauthorized("No active session"))?;

    let driver = state
        .sessions
        .get_driver(&token, &id)
        .await
        .ok_or_else(|| ApiError::not_found("Connection not found in current session"))?;

    let options = QueryOptions {
        query_id: req.query_id,
        database: req.database,
        max_rows: req.max_rows.unwrap_or(1000),
        timeout_ms: req.timeout_ms.or(Some(30_000)),
    };

    let result = driver.execute_query(&req.sql, options).await?;
    Ok(Json(result))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelQueryRequest {
    pub query_id: String,
    #[serde(default)]
    pub connection_id: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelQueryResponse {
    pub cancelled: bool,
}

pub async fn cancel_query(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<CancelQueryRequest>,
) -> Result<Json<CancelQueryResponse>, ApiError> {
    let token = extract_session_token(&headers)
        .ok_or_else(|| ApiError::unauthorized("No active session"))?;

    let driver = state
        .sessions
        .get_driver(&token, &id)
        .await
        .ok_or_else(|| ApiError::not_found("Connection not found in current session"))?;

    let cancelled = driver.cancel_query(&req.query_id).await?;
    Ok(Json(CancelQueryResponse { cancelled }))
}

/// Global query cancellation endpoint (`POST /api/query/cancel`).
/// Cancels the query on the specified `connectionId`, or searches all connections in the current session.
pub async fn cancel_query_global(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<CancelQueryRequest>,
) -> Result<Json<CancelQueryResponse>, ApiError> {
    let token = extract_session_token(&headers)
        .ok_or_else(|| ApiError::unauthorized("No active session"))?;

    if let Some(conn_id) = req.connection_id.as_deref() {
        let driver = state
            .sessions
            .get_driver(&token, conn_id)
            .await
            .ok_or_else(|| ApiError::not_found("Connection not found in current session"))?;
        let cancelled = driver.cancel_query(&req.query_id).await?;
        return Ok(Json(CancelQueryResponse { cancelled }));
    }

    let drivers = state.sessions.list_drivers(&token).await;
    for driver in drivers {
        if driver.cancel_query(&req.query_id).await? {
            return Ok(Json(CancelQueryResponse { cancelled: true }));
        }
    }

    Ok(Json(CancelQueryResponse { cancelled: false }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExplainQueryRequest {
    pub sql: String,
    #[serde(default)]
    pub database: Option<String>,
    #[serde(default)]
    pub analyze: bool,
}

pub async fn explain_query(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<ExplainQueryRequest>,
) -> Result<Json<ExplainResult>, ApiError> {
    let token = extract_session_token(&headers)
        .ok_or_else(|| ApiError::unauthorized("No active session"))?;

    let driver = state
        .sessions
        .get_driver(&token, &id)
        .await
        .ok_or_else(|| ApiError::not_found("Connection not found in current session"))?;

    let result = driver
        .explain_query(
            &req.sql,
            ExplainOptions {
                database: req.database,
                analyze: req.analyze,
            },
        )
        .await?;
    Ok(Json(result))
}
