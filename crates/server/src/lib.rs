pub mod auth;
pub mod config;
pub mod error;
pub mod routes;
pub mod session;
pub mod static_files;
pub mod uploads;

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use axum::http::header::{AUTHORIZATION, CONTENT_DISPOSITION, CONTENT_TYPE};
use axum::http::{HeaderName, HeaderValue, Method};
use axum::Router;
use tokio::net::TcpListener;
use tokio::sync::{watch, RwLock};
use tower_http::compression::CompressionLayer;
use tower_http::cors::{AllowOrigin, CorsLayer};
use tower_http::trace::TraceLayer;

use crate::auth::DESKTOP_TOKEN_HEADER;
use crate::config::{PresetsStore, ServerConfig, ServerMode};
use crate::session::{spawn_cleanup_task, SessionManager};
use crate::uploads::UploadStore;

#[derive(Clone)]
pub struct AppState {
    pub config: Arc<ServerConfig>,
    pub presets: Arc<RwLock<PresetsStore>>,
    pub sessions: SessionManager,
    pub uploads: UploadStore,
}

pub struct ServerHandle {
    pub addr: SocketAddr,
    pub shutdown_tx: watch::Sender<bool>,
}

fn build_cors_layer(config: &ServerConfig) -> CorsLayer {
    let mut allowed: Vec<HeaderValue> = Vec::new();

    for origin in &config.cors_origins {
        if let Ok(val) = HeaderValue::from_str(origin) {
            allowed.push(val);
        }
    }

    if matches!(config.mode, ServerMode::Desktop { .. }) {
        for origin in [
            "http://tauri.localhost",
            "https://tauri.localhost",
            "tauri://localhost",
            "http://localhost:5173",
            "http://127.0.0.1:5173",
        ] {
            allowed.push(HeaderValue::from_static(origin));
        }
    } else if cfg!(debug_assertions) {
        for origin in ["http://localhost:5173", "http://127.0.0.1:5173"] {
            allowed.push(HeaderValue::from_static(origin));
        }
    }

    let allow_headers = [
        AUTHORIZATION,
        CONTENT_TYPE,
        HeaderName::from_static(DESKTOP_TOKEN_HEADER),
    ];

    let allow_methods = [
        Method::GET,
        Method::POST,
        Method::PUT,
        Method::PATCH,
        Method::DELETE,
        Method::OPTIONS,
    ];

    // Strict CORS: never uses wildcard `*` with `allow_credentials(true)`.
    CorsLayer::new()
        .allow_origin(AllowOrigin::list(allowed))
        .allow_credentials(true)
        .allow_methods(allow_methods)
        .allow_headers(allow_headers)
        .expose_headers([CONTENT_DISPOSITION])
}

pub fn build_router(state: AppState) -> Router {
    let cors = build_cors_layer(&state.config);
    let api = routes::api_router(state.clone());

    Router::new()
        .nest("/api", api)
        .fallback(static_files::static_handler)
        .layer(cors)
        .layer(CompressionLayer::new())
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

/// Starts the Axum server bound to `config.bind_addr` (supports `127.0.0.1:0`).
pub async fn start_server(config: ServerConfig) -> std::io::Result<ServerHandle> {
    schemaforge_db_core::ensure_crypto_provider();

    let listener = TcpListener::bind(config.bind_addr).await?;
    let addr = listener.local_addr()?;

    let sessions = SessionManager::new(Duration::from_secs(config.session_ttl_secs));
    let uploads = UploadStore::new();
    let (shutdown_tx, mut shutdown_rx) = watch::channel(false);

    spawn_cleanup_task(sessions.clone(), shutdown_rx.clone());

    let uploads_cleanup = uploads.clone();
    let upload_ttl = Duration::from_secs(config.session_ttl_secs);
    let mut upload_shutdown_rx = shutdown_rx.clone();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(300));
        interval.tick().await;
        loop {
            tokio::select! {
                _ = interval.tick() => {
                    uploads_cleanup.evict_older_than(upload_ttl).await;
                }
                _ = upload_shutdown_rx.changed() => {
                    if *upload_shutdown_rx.borrow() {
                        break;
                    }
                }
            }
        }
    });

    let presets_store = config.build_presets_store();
    let state = AppState {
        config: Arc::new(config),
        presets: Arc::new(RwLock::new(presets_store)),
        sessions: sessions.clone(),
        uploads: uploads.clone(),
    };

    let router = build_router(state);

    tokio::spawn(async move {
        let serve_res = axum::serve(listener, router)
            .with_graceful_shutdown(async move {
                let _ = shutdown_rx.changed().await;
            })
            .await;

        if let Err(e) = serve_res {
            tracing::error!(error = %e, "axum server exited with error");
        }

        sessions.close_all().await;
        uploads.clear_all().await;
        tracing::info!("all database sessions and temporary uploads closed on shutdown");
    });

    Ok(ServerHandle { addr, shutdown_tx })
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use http_body_util::BodyExt;
    use std::path::PathBuf;
    use tower::ServiceExt;

    use crate::config::{PresetServer, PresetsConfig};
    use schemaforge_db_core::{
        AllowedHosts, DbEngine, MssqlAuthMode, PgAutoRevokePolicy, SslMode,
    };

    fn test_state(mode: ServerMode, presets: PresetsConfig) -> AppState {
        let config = ServerConfig {
            bind_addr: "127.0.0.1:0".parse().unwrap(),
            mode,
            allowed_hosts: AllowedHosts::unrestricted(),
            presets_path: PathBuf::from("presets.json"),
            presets,
            presets_store: None,
            session_ttl_secs: 3600,
            cookie_secure: false,
            cors_origins: vec![],
            pg_auto_revoke_public_connect: PgAutoRevokePolicy::All,
        };
        let presets_store = config.build_presets_store();
        AppState {
            config: Arc::new(config),
            presets: Arc::new(RwLock::new(presets_store)),
            sessions: SessionManager::new(Duration::from_secs(3600)),
            uploads: UploadStore::new(),
        }
    }

    #[tokio::test]
    async fn desktop_mode_requires_launch_token_except_health() {
        let state = test_state(
            ServerMode::Desktop {
                desktop_token: "super-secret-desktop-token".to_string(),
            },
            PresetsConfig::default(),
        );
        let app = build_router(state);

        // /api/health works without token
        let health_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(health_res.status(), StatusCode::OK);

        // /api/presets rejected without token
        let no_token_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/presets")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(no_token_res.status(), StatusCode::UNAUTHORIZED);

        // /api/presets rejected with wrong token
        let bad_token_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/presets")
                    .header(DESKTOP_TOKEN_HEADER, "wrong-token")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_token_res.status(), StatusCode::UNAUTHORIZED);

        // /api/presets accepted with matching token
        let ok_res = app
            .oneshot(
                Request::builder()
                    .uri("/api/presets")
                    .header(DESKTOP_TOKEN_HEADER, "super-secret-desktop-token")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ok_res.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn lock_custom_hosts_rejects_unlisted_host_with_403() {
        let presets = PresetsConfig {
            lock_custom_hosts: true,
            servers: vec![PresetServer {
                id: "college-pg".to_string(),
                name: "College PG".to_string(),
                engine: DbEngine::Postgres,
                host: "10.0.0.10".to_string(),
                port: 5432,
                default_database: Some("college".to_string()),
                default_username: None,
                trust_server_certificate: false,
                ssl_mode: SslMode::Prefer,
                mssql_auth: MssqlAuthMode::SqlLogin,
            }],
        };
        let app = build_router(test_state(ServerMode::Web, presets));

        let payload = serde_json::json!({
            "engine": "postgres",
            "host": "evil.example.com",
            "port": 5432,
            "database": "postgres",
            "username": "student",
            "password": "secret"
        });

        let res = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/connections/test")
                    .header("content-type", "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(res.status(), StatusCode::FORBIDDEN);
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        let text = String::from_utf8_lossy(&bytes);
        assert!(text.contains("CUSTOM_HOSTS_LOCKED"));
    }

    #[tokio::test]
    async fn resolve_connection_config_enforces_preset_fields_when_locked() {
        let presets = PresetsConfig {
            lock_custom_hosts: true,
            servers: vec![PresetServer {
                id: "college-mssql".to_string(),
                name: "Учебный SQL Server".to_string(),
                engine: DbEngine::Mssql,
                host: "10.0.0.20".to_string(),
                port: 1433,
                default_database: Some("edu_db".to_string()),
                default_username: None,
                trust_server_certificate: true,
                ssl_mode: SslMode::Require,
                mssql_auth: MssqlAuthMode::SqlLogin,
            }],
        };

        let req: routes::connections::ConnectRequest = serde_json::from_value(serde_json::json!({
            "presetId": "college-mssql",
            "engine": "postgres",
            "host": "attacker.local",
            "port": 9999,
            "database": "",
            "username": "student",
            "password": "pw"
        }))
        .unwrap();

        let resolved = routes::connections::resolve_connection_config(req, &presets).unwrap();
        assert_eq!(resolved.config.engine, DbEngine::Mssql);
        assert_eq!(resolved.config.host, "10.0.0.20");
        assert_eq!(resolved.config.port, 1433);
        assert_eq!(resolved.config.database, "edu_db");
        assert!(resolved.config.trust_server_certificate);
    }

    #[tokio::test]
    async fn logout_clears_cookie_in_web_mode() {
        let state = test_state(ServerMode::Web, PresetsConfig::default());
        let app = build_router(state);

        let res = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/session/logout")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let set_cookie = res
            .headers()
            .get(axum::http::header::SET_COOKIE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default();
        assert!(set_cookie.contains("sf_session="));
        assert!(set_cookie.contains("HttpOnly"));
        assert!(set_cookie.contains("Max-Age=0"));
    }

    #[tokio::test]
    async fn stage2_endpoints_require_active_session() {
        let state = test_state(ServerMode::Web, PresetsConfig::default());
        let app = build_router(state);

        let cancel_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/query/cancel")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"queryId":"q-1"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(cancel_res.status(), StatusCode::UNAUTHORIZED);

        let dbs_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/connections/conn-1/databases")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(dbs_res.status(), StatusCode::UNAUTHORIZED);

        let grid_res = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/connections/conn-1/schemas/public/tables/students/rows/preview")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"inserts":[],"updates":[],"deletes":[]}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(grid_res.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn stage3_ddl_and_erd_endpoints_require_active_session() {
        let state = test_state(ServerMode::Web, PresetsConfig::default());
        let app = build_router(state);

        let preview_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ddl/preview")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"connectionId":"conn-1"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(preview_res.status(), StatusCode::UNAUTHORIZED);

        let apply_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ddl/apply")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"connectionId":"conn-1"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(apply_res.status(), StatusCode::UNAUTHORIZED);

        let erd_res = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/connections/conn-1/schemas/public/erd")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(erd_res.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn stage3_ddl_preview_and_apply_execute_in_transaction_and_return_metadata() {
        use async_trait::async_trait;
        use schemaforge_db_core::{
            ColumnInfo, DatabaseDriver, DbError, QueryOptions, QueryResult, ServerInfo,
            TableDefinition, TableInfo,
        };
        use tokio::sync::Mutex;

        struct DdlMockDriver {
            engine: DbEngine,
            tables: Arc<Mutex<Vec<TableDefinition>>>,
            executed: Arc<Mutex<Vec<Vec<String>>>>,
            fail_ddl: bool,
        }

        #[async_trait]
        impl DatabaseDriver for DdlMockDriver {
            fn engine(&self) -> DbEngine {
                self.engine
            }

            async fn test_connection(&self) -> Result<ServerInfo, DbError> {
                Ok(ServerInfo {
                    engine: self.engine,
                    version: "mock".to_string(),
                    database: "edu".to_string(),
                    current_user: "student".to_string(),
                    latency_ms: 1,
                })
            }

            async fn execute_query(
                &self,
                _sql: &str,
                _options: QueryOptions,
            ) -> Result<QueryResult, DbError> {
                Err(DbError::Unsupported("mock".to_string()))
            }

            async fn cancel_query(&self, _query_id: &str) -> Result<bool, DbError> {
                Ok(false)
            }

            async fn close(&self) -> Result<(), DbError> {
                Ok(())
            }

            async fn list_tables(
                &self,
                _database: Option<&str>,
                schema: &str,
            ) -> Result<Vec<TableInfo>, DbError> {
                let tables = self.tables.lock().await;
                Ok(tables
                    .iter()
                    .filter(|t| t.schema == schema)
                    .map(|t| TableInfo {
                        schema: t.schema.clone(),
                        name: t.name.clone(),
                        table_type: "BASE TABLE".to_string(),
                        estimated_rows: Some(0),
                    })
                    .collect())
            }

            async fn get_table_details(
                &self,
                _database: Option<&str>,
                schema: &str,
                table: &str,
            ) -> Result<TableDefinition, DbError> {
                let tables = self.tables.lock().await;
                tables
                    .iter()
                    .find(|t| t.schema == schema && t.name == table)
                    .cloned()
                    .ok_or_else(|| {
                        DbError::InvalidIdentifier(format!("Table '{schema}.{table}' not found"))
                    })
            }

            async fn execute_ddl_transaction(
                &self,
                _database: Option<&str>,
                statements: &[String],
            ) -> Result<u64, DbError> {
                if self.fail_ddl {
                    return Err(DbError::QueryFailed {
                        message: "Simulated rollback failure".to_string(),
                        code: Some("42P01".to_string()),
                        detail: None,
                        hint: None,
                        position: None,
                        line: None,
                        column: None,
                    });
                }
                self.executed.lock().await.push(statements.to_vec());
                let mut tables = self.tables.lock().await;
                if let Some(existing) = tables.iter_mut().find(|t| t.name == "students") {
                    if !existing.columns.iter().any(|c| c.name == "phone") {
                        existing.columns.push(ColumnInfo {
                            name: "phone".to_string(),
                            data_type: "varchar(32)".to_string(),
                            is_nullable: true,
                            default_value: None,
                            is_primary_key: false,
                            is_identity: false,
                            identity_generation: None,
                            max_length: Some(32),
                            numeric_precision: None,
                            numeric_scale: None,
                            ordinal_position: 2,
                            comment: None,
                            default_constraint_name: None,
                        });
                    }
                }
                Ok(statements.len() as u64)
            }
        }

        let initial_table = TableDefinition {
            schema: "public".to_string(),
            name: "students".to_string(),
            columns: vec![ColumnInfo {
                name: "id".to_string(),
                data_type: "integer".to_string(),
                is_nullable: false,
                default_value: None,
                is_primary_key: true,
                is_identity: true,
                identity_generation: Some("always".to_string()),
                max_length: None,
                numeric_precision: None,
                numeric_scale: None,
                ordinal_position: 1,
                comment: None,
                default_constraint_name: None,
            }],
            primary_key: vec!["id".to_string()],
            foreign_keys: vec![],
            indexes: vec![],
            constraints: vec![],
            triggers: vec![],
            comment: None,
        };

        let state = test_state(ServerMode::Web, PresetsConfig::default());
        let session_token = state.sessions.create_session().await;
        let executed = Arc::new(Mutex::new(Vec::new()));
        let pg_conn = state
            .sessions
            .add_connection(
                &session_token,
                "PG".into(),
                None,
                DbEngine::Postgres,
                "127.0.0.1".into(),
                5432,
                "edu".into(),
                "student".into(),
                "16".into(),
                Arc::new(DdlMockDriver {
                    engine: DbEngine::Postgres,
                    tables: Arc::new(Mutex::new(vec![initial_table.clone()])),
                    executed: Arc::clone(&executed),
                    fail_ddl: false,
                }),
            )
            .await;

        let failing_conn = state
            .sessions
            .add_connection(
                &session_token,
                "MSSQL Fail".into(),
                None,
                DbEngine::Mssql,
                "127.0.0.1".into(),
                1433,
                "edu".into(),
                "sa".into(),
                "2022".into(),
                Arc::new(DdlMockDriver {
                    engine: DbEngine::Mssql,
                    tables: Arc::new(Mutex::new(vec![TableDefinition {
                        schema: "dbo".to_string(),
                        ..initial_table
                    }])),
                    executed: Arc::new(Mutex::new(Vec::new())),
                    fail_ddl: true,
                }),
            )
            .await;

        let app = build_router(state);

        let payload = serde_json::json!({
            "connectionId": pg_conn.id,
            "database": "edu",
            "table": {
                "schema": "public",
                "name": "students",
                "originalSchema": "public",
                "originalName": "students",
                "columns": [
                    {
                        "name": "id",
                        "originalName": "id",
                        "dataType": "integer",
                        "isNullable": false,
                        "isPrimaryKey": true,
                        "isIdentity": true,
                        "isUnique": false,
                        "ordinalPosition": 1
                    },
                    {
                        "name": "phone",
                        "dataType": "varchar(32)",
                        "isNullable": false,
                        "isPrimaryKey": false,
                        "isIdentity": false,
                        "isUnique": false,
                        "ordinalPosition": 2
                    }
                ],
                "primaryKey": ["id"],
                "foreignKeys": [],
                "indexes": [],
                "checkConstraints": [],
                "uniqueConstraints": []
            }
        });

        let preview_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ddl/preview")
                    .header("content-type", "application/json")
                    .header("authorization", format!("Bearer {session_token}"))
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(preview_res.status(), StatusCode::OK);
        let preview_bytes = preview_res.into_body().collect().await.unwrap().to_bytes();
        let preview_json: serde_json::Value = serde_json::from_slice(&preview_bytes).unwrap();
        assert!(preview_json["sql"]
            .as_str()
            .unwrap()
            .contains("ADD COLUMN \"phone\" varchar(32) NOT NULL"));
        assert_eq!(preview_json["warnings"][0]["code"], "NOT_NULL_NO_DEFAULT");

        let apply_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ddl/apply")
                    .header("content-type", "application/json")
                    .header("authorization", format!("Bearer {session_token}"))
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(apply_res.status(), StatusCode::OK);
        let apply_bytes = apply_res.into_body().collect().await.unwrap().to_bytes();
        let apply_json: serde_json::Value = serde_json::from_slice(&apply_bytes).unwrap();
        assert_eq!(apply_json["applied"], true);
        assert_eq!(apply_json["statementsExecuted"], 1);
        assert_eq!(
            apply_json["updatedTables"][0]["columns"].as_array().unwrap().len(),
            2
        );
        assert_eq!(executed.lock().await.len(), 1);

        // ERD endpoint returns schema tables
        let erd_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(format!("/api/connections/{}/schemas/public/erd", pg_conn.id))
                    .header("authorization", format!("Bearer {session_token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(erd_res.status(), StatusCode::OK);
        let erd_bytes = erd_res.into_body().collect().await.unwrap().to_bytes();
        let erd_json: serde_json::Value = serde_json::from_slice(&erd_bytes).unwrap();
        assert_eq!(erd_json["tables"].as_array().unwrap().len(), 1);

        // Failed MSSQL transaction propagates error cleanly
        let fail_payload = serde_json::json!({
            "connectionId": failing_conn.id,
            "database": "edu",
            "table": {
                "schema": "dbo",
                "name": "courses",
                "columns": [
                    {
                        "name": "id",
                        "dataType": "int",
                        "isNullable": false,
                        "isPrimaryKey": true,
                        "isIdentity": true,
                        "isUnique": false,
                        "ordinalPosition": 1
                    }
                ],
                "primaryKey": ["id"],
                "foreignKeys": [],
                "indexes": [],
                "checkConstraints": [],
                "uniqueConstraints": []
            }
        });
        let fail_res = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ddl/apply")
                    .header("content-type", "application/json")
                    .header("authorization", format!("Bearer {session_token}"))
                    .body(Body::from(fail_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(fail_res.status(), StatusCode::BAD_REQUEST);
        let fail_bytes = fail_res.into_body().collect().await.unwrap().to_bytes();
        assert!(String::from_utf8_lossy(&fail_bytes).contains("Simulated rollback failure"));
    }

    #[tokio::test]
    async fn stage4_transfer_and_admin_endpoints_require_session() {
        let state = test_state(ServerMode::Web, PresetsConfig::default());
        let app = build_router(state);

        let exp_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/connections/c1/export")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"source":{"kind":"query","sql":"SELECT 1"},"format":"csv"}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(exp_res.status(), StatusCode::UNAUTHORIZED);

        let act_res = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/connections/c1/admin/activity")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(act_res.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn stage4_streaming_export_import_script_and_admin_flow() {
        use async_trait::async_trait;
        use schemaforge_db_core::{
            ActivitySession, BulkInsertError, BulkInsertOutcome, BulkInsertProgress, CellValue,
            ColumnInfo, ColumnMeta, DatabaseDriver, DbError, PermissionEntry, QueryOptions,
            QueryResult, RoleInfo, RowStreamEvent, ServerInfo, TableDefinition, TableInfo,
        };
        use tokio::sync::mpsc;

        struct Stage4MockDriver;

        #[async_trait]
        impl DatabaseDriver for Stage4MockDriver {
            fn engine(&self) -> DbEngine {
                DbEngine::Postgres
            }

            async fn test_connection(&self) -> Result<ServerInfo, DbError> {
                Ok(ServerInfo {
                    engine: DbEngine::Postgres,
                    version: "PG 16 Mock".into(),
                    database: "college".into(),
                    current_user: "postgres".into(),
                    latency_ms: 1,
                })
            }

            async fn execute_query(
                &self,
                sql: &str,
                _options: QueryOptions,
            ) -> Result<QueryResult, DbError> {
                if sql.contains("FAIL_ME") {
                    return Err(DbError::QueryFailed {
                        message: "syntax error at FAIL_ME".into(),
                        code: Some("42601".into()),
                        detail: None,
                        hint: None,
                        position: None,
                        line: Some(1),
                        column: Some(1),
                    });
                }
                Ok(QueryResult {
                    query_id: "q1".into(),
                    result_sets: vec![],
                    messages: vec![],
                    total_rows_affected: 2,
                    execution_time_ms: 3,
                })
            }

            async fn cancel_query(&self, _query_id: &str) -> Result<bool, DbError> {
                Ok(false)
            }

            async fn close(&self) -> Result<(), DbError> {
                Ok(())
            }

            async fn list_tables(
                &self,
                _database: Option<&str>,
                schema: &str,
            ) -> Result<Vec<TableInfo>, DbError> {
                Ok(vec![TableInfo {
                    schema: schema.to_string(),
                    name: "users".to_string(),
                    table_type: "BASE TABLE".to_string(),
                    estimated_rows: Some(2),
                }])
            }

            async fn get_table_details(
                &self,
                _database: Option<&str>,
                schema: &str,
                table: &str,
            ) -> Result<TableDefinition, DbError> {
                Ok(TableDefinition {
                    schema: schema.to_string(),
                    name: table.to_string(),
                    columns: vec![
                        ColumnInfo {
                            name: "id".into(),
                            data_type: "integer".into(),
                            is_nullable: false,
                            default_value: None,
                            is_primary_key: true,
                            is_identity: false,
                            identity_generation: None,
                            max_length: None,
                            numeric_precision: None,
                            numeric_scale: None,
                            ordinal_position: 1,
                            comment: None,
                            default_constraint_name: None,
                        },
                        ColumnInfo {
                            name: "name".into(),
                            data_type: "varchar(100)".into(),
                            is_nullable: true,
                            default_value: None,
                            is_primary_key: false,
                            is_identity: false,
                            identity_generation: None,
                            max_length: Some(100),
                            numeric_precision: None,
                            numeric_scale: None,
                            ordinal_position: 2,
                            comment: None,
                            default_constraint_name: None,
                        },
                    ],
                    primary_key: vec!["id".into()],
                    foreign_keys: vec![],
                    indexes: vec![],
                    constraints: vec![],
                    triggers: vec![],
                    comment: None,
                })
            }

            async fn stream_query_rows(
                &self,
                _sql: &str,
                _database: Option<&str>,
                tx: mpsc::Sender<Result<RowStreamEvent, DbError>>,
            ) -> Result<(), DbError> {
                let _ = tx
                    .send(Ok(RowStreamEvent::Columns(vec![
                        ColumnMeta { name: "id".into(), data_type: "int4".into() },
                        ColumnMeta { name: "name".into(), data_type: "varchar".into() },
                    ])))
                    .await;
                let _ = tx
                    .send(Ok(RowStreamEvent::Rows(vec![
                        vec![CellValue::Int(1), CellValue::Text("Иван".into())],
                        vec![CellValue::Int(2), CellValue::Text("Мария".into())],
                    ])))
                    .await;
                Ok(())
            }

            async fn bulk_insert_rows(
                &self,
                _database: Option<&str>,
                _schema: &str,
                _table: &str,
                _columns: &[ColumnInfo],
                rows: &[Vec<CellValue>],
                _pre_create_statements: &[String],
                progress_tx: Option<mpsc::Sender<BulkInsertProgress>>,
            ) -> Result<Result<BulkInsertOutcome, BulkInsertError>, DbError> {
                if let Some(tx) = progress_tx {
                    let _ = tx
                        .send(BulkInsertProgress {
                            processed_rows: rows.len(),
                            inserted_rows: rows.len(),
                            total_rows: rows.len(),
                        })
                        .await;
                }
                Ok(Ok(BulkInsertOutcome {
                    inserted_rows: rows.len(),
                    execution_time_ms: 5,
                }))
            }

            async fn list_roles(&self, _database: Option<&str>) -> Result<Vec<RoleInfo>, DbError> {
                Ok(vec![RoleInfo {
                    name: "student".into(),
                    is_login: true,
                    is_superuser: false,
                    can_create_db: false,
                    is_db_creator: false,
                    can_create_role: false,
                    is_disabled: false,
                    role_type: "LOGIN ROLE".into(),
                    member_of: vec![],
                    default_database: None,
                    is_system: false,
                    is_deletable: true,
                }])
            }

            async fn list_permissions(
                &self,
                _database: Option<&str>,
                _schema: Option<&str>,
                _table: Option<&str>,
            ) -> Result<Vec<PermissionEntry>, DbError> {
                Ok(vec![PermissionEntry {
                    grantee: "student".into(),
                    object_type: "TABLE".into(),
                    schema: "public".into(),
                    object_name: Some("users".into()),
                    privilege: "SELECT".into(),
                    is_grantable: false,
                }])
            }

            async fn list_activity(&self) -> Result<Vec<ActivitySession>, DbError> {
                Ok(vec![ActivitySession {
                    pid: 4242,
                    username: "student".into(),
                    database: "college".into(),
                    application_name: "SchemaForge".into(),
                    client_addr: "127.0.0.1".into(),
                    state: "active".into(),
                    wait_event: None,
                    query_start: Some("2026-12-19T12:00:00Z".into()),
                    duration_ms: Some(120),
                    query: "SELECT * FROM users".into(),
                    is_current: false,
                }])
            }

            async fn cancel_backend_session(&self, _pid: i32) -> Result<bool, DbError> {
                Ok(true)
            }

            async fn terminate_backend_session(&self, _pid: i32) -> Result<bool, DbError> {
                Ok(true)
            }
        }

        let state = test_state(ServerMode::Web, PresetsConfig::default());
        let token = state.sessions.create_session().await;
        let conn = state
            .sessions
            .add_connection(
                &token,
                "Mock PG".into(),
                None,
                DbEngine::Postgres,
                "127.0.0.1".into(),
                5432,
                "college".into(),
                "postgres".into(),
                "16".into(),
                Arc::new(Stage4MockDriver),
            )
            .await;

        let app = build_router(state);

        // 1. Streaming CSV with UTF-8 BOM + Content-Disposition timestamp
        let csv_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/connections/{}/export", conn.id))
                    .header("content-type", "application/json")
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::from(
                        serde_json::json!({
                            "source": { "kind": "table", "schema": "public", "table": "users" },
                            "format": "csv",
                            "csvDelimiter": ";",
                            "csvIncludeHeaders": true,
                            "csvUtf8Bom": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(csv_res.status(), StatusCode::OK);
        let disp = csv_res
            .headers()
            .get(CONTENT_DISPOSITION)
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default();
        assert!(disp.contains("users_") && disp.contains(".csv"));
        let csv_bytes = csv_res.into_body().collect().await.unwrap().to_bytes();
        assert!(csv_bytes.starts_with(b"\xEF\xBB\xBF"));
        let csv_text = String::from_utf8_lossy(&csv_bytes[3..]);
        assert!(csv_text.contains("id;name"));
        assert!(csv_text.contains("1;Иван"));

        // 2. Streaming XLSX export returns valid ZIP archive
        let xlsx_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/connections/{}/export", conn.id))
                    .header("content-type", "application/json")
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::from(
                        serde_json::json!({
                            "source": { "kind": "table", "schema": "public", "table": "users" },
                            "format": "xlsx"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(xlsx_res.status(), StatusCode::OK);
        let xlsx_bytes = xlsx_res.into_body().collect().await.unwrap().to_bytes();
        assert!(xlsx_bytes.starts_with(b"PK"));

        // 3. Streaming SQL DDL+Data export
        let sql_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/connections/{}/export", conn.id))
                    .header("content-type", "application/json")
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::from(
                        serde_json::json!({
                            "source": { "kind": "schema", "schema": "public" },
                            "format": "sql",
                            "sqlMode": "ddlAndData"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(sql_res.status(), StatusCode::OK);
        let sql_bytes = sql_res.into_body().collect().await.unwrap().to_bytes();
        let sql_text = String::from_utf8_lossy(&sql_bytes);
        assert!(sql_text.contains("CREATE TABLE \"public\".\"users\""));
        assert!(sql_text.contains("INSERT INTO \"public\".\"users\""));

        // 4. Multipart CSV import preview + streaming execute
        let boundary = "----SFTestBoundary123";
        let mp_body = format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"data.csv\"\r\nContent-Type: text/csv\r\n\r\nid;name\n10;Алексей\n11;Ольга\n\r\n--{boundary}--\r\n"
        );
        let prev_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/connections/{}/import/preview", conn.id))
                    .header(
                        "content-type",
                        format!("multipart/form-data; boundary={boundary}"),
                    )
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::from(mp_body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(prev_res.status(), StatusCode::OK);
        let prev_json: serde_json::Value =
            serde_json::from_slice(&prev_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        let upload_id = prev_json["uploadId"].as_str().unwrap().to_string();
        assert_eq!(prev_json["totalRows"], 2);

        let exec_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/connections/{}/import/execute", conn.id))
                    .header("content-type", "application/json")
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::from(
                        serde_json::json!({
                            "uploadId": upload_id,
                            "mode": "existing",
                            "schema": "public",
                            "table": "users",
                            "parseOptions": { "format": "csv", "encoding": "auto", "hasHeader": true },
                            "mapping": [
                                { "sourceIndex": 0, "targetColumn": "id" },
                                { "sourceIndex": 1, "targetColumn": "name" }
                            ]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(exec_res.status(), StatusCode::OK);
        let ndjson_text =
            String::from_utf8_lossy(&exec_res.into_body().collect().await.unwrap().to_bytes())
                .to_string();
        assert!(ndjson_text.contains("\"type\":\"completed\""));
        assert!(ndjson_text.contains("\"insertedRows\":2"));

        // 5. Execute .sql file via batch parser
        let sql_mp = format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"init.sql\"\r\nContent-Type: text/plain\r\n\r\nSELECT 1;\nINSERT INTO users VALUES (1, 'ok');\r\n--{boundary}--\r\n"
        );
        let script_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/connections/{}/scripts/execute", conn.id))
                    .header(
                        "content-type",
                        format!("multipart/form-data; boundary={boundary}"),
                    )
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::from(sql_mp))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(script_res.status(), StatusCode::OK);
        let script_log =
            String::from_utf8_lossy(&script_res.into_body().collect().await.unwrap().to_bytes())
                .to_string();
        assert!(script_log.contains("\"totalBatches\":2"));
        assert!(script_log.contains("\"succeededBatches\":2"));

        // 6. Admin endpoints: roles, permissions preview, activity monitor & cancel
        let roles_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(format!("/api/connections/{}/admin/roles", conn.id))
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(roles_res.status(), StatusCode::OK);

        let perm_prev = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/connections/{}/admin/permissions/preview", conn.id))
                    .header("content-type", "application/json")
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::from(
                        serde_json::json!({
                            "action": "grant",
                            "targetKind": "table",
                            "schema": "public",
                            "table": "users",
                            "grantee": "student",
                            "privileges": ["SELECT"]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(perm_prev.status(), StatusCode::OK);
        let perm_body = String::from_utf8_lossy(
            &perm_prev.into_body().collect().await.unwrap().to_bytes(),
        )
        .to_string();
        assert!(perm_body.contains("GRANT SELECT ON TABLE"));

        let act_res = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(format!("/api/connections/{}/admin/activity", conn.id))
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(act_res.status(), StatusCode::OK);
        let act_json: serde_json::Value =
            serde_json::from_slice(&act_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(act_json["sessions"][0]["pid"], 4242);
    }

    #[tokio::test]
    async fn capabilities_and_student_setup_enforce_permissions() {
        use async_trait::async_trait;
        use schemaforge_db_core::{
            ConnectionCapabilities, DatabaseDriver, DbError, DropDatabaseRequest, QueryOptions,
            QueryResult, RoleInfo, ServerInfo, StudentSetupStepResult,
        };

        struct RbacMockDriver {
            caps: ConnectionCapabilities,
            roles: Vec<RoleInfo>,
        }

        #[async_trait]
        impl DatabaseDriver for RbacMockDriver {
            fn engine(&self) -> DbEngine {
                self.caps.engine
            }

            async fn test_connection(&self) -> Result<ServerInfo, DbError> {
                Ok(ServerInfo {
                    engine: self.caps.engine,
                    version: "MSSQL 2022 Mock".into(),
                    database: "master".into(),
                    current_user: self.caps.current_user.clone(),
                    latency_ms: 1,
                })
            }

            async fn execute_query(
                &self,
                _sql: &str,
                _options: QueryOptions,
            ) -> Result<QueryResult, DbError> {
                Err(DbError::Unsupported("mock".into()))
            }

            async fn cancel_query(&self, _query_id: &str) -> Result<bool, DbError> {
                Ok(false)
            }

            async fn close(&self) -> Result<(), DbError> {
                Ok(())
            }

            async fn get_capabilities(&self) -> Result<ConnectionCapabilities, DbError> {
                Ok(self.caps.clone())
            }

            async fn list_roles(&self, _database: Option<&str>) -> Result<Vec<RoleInfo>, DbError> {
                Ok(self.roles.clone())
            }

            async fn drop_database(&self, req: &DropDatabaseRequest) -> Result<String, DbError> {
                Ok(format!("DROP DATABASE [{}];", req.name))
            }

            async fn execute_admin_steps(
                &self,
                statements: &[String],
            ) -> Result<Vec<StudentSetupStepResult>, DbError> {
                Ok(statements
                    .iter()
                    .map(|sql| StudentSetupStepResult {
                        sql: sql.clone(),
                        ok: true,
                        error: None,
                    })
                    .collect())
            }
        }

        let state = test_state(ServerMode::Web, PresetsConfig::default());
        let token = state.sessions.create_session().await;

        let student_conn = state
            .sessions
            .add_connection(
                &token,
                "Student MSSQL".into(),
                None,
                DbEngine::Mssql,
                "127.0.0.1".into(),
                1433,
                "master".into(),
                "test".into(),
                "2022".into(),
                Arc::new(RbacMockDriver {
                    caps: ConnectionCapabilities {
                        engine: DbEngine::Mssql,
                        current_user: "test".into(),
                        is_admin: false,
                        can_create_db: true,
                        can_drop_any_db: false,
                        can_manage_roles: false,
                        can_view_activity: false,
                        owned_databases: vec!["test-db".into()],
                        accessible_databases: vec!["master".into(), "test-db".into()],
                    },
                    roles: vec![],
                }),
            )
            .await;

        let admin_conn = state
            .sessions
            .add_connection(
                &token,
                "Admin MSSQL".into(),
                None,
                DbEngine::Mssql,
                "127.0.0.1".into(),
                1433,
                "master".into(),
                "sa".into(),
                "2022".into(),
                Arc::new(RbacMockDriver {
                    caps: ConnectionCapabilities {
                        engine: DbEngine::Mssql,
                        current_user: "sa".into(),
                        is_admin: true,
                        can_create_db: true,
                        can_drop_any_db: true,
                        can_manage_roles: true,
                        can_view_activity: true,
                        owned_databases: vec![],
                        accessible_databases: vec!["master".into(), "test-db".into()],
                    },
                    roles: vec![
                        RoleInfo {
                            name: "sa".into(),
                            is_login: true,
                            is_superuser: true,
                            can_create_db: true,
                            is_db_creator: false,
                            can_create_role: true,
                            is_disabled: false,
                            role_type: "SQL_LOGIN".into(),
                            member_of: vec!["sysadmin".into()],
                            default_database: Some("master".into()),
                            is_system: true,
                            is_deletable: false,
                        },
                        RoleInfo {
                            name: "test".into(),
                            is_login: true,
                            is_superuser: false,
                            can_create_db: true,
                            is_db_creator: true,
                            can_create_role: false,
                            is_disabled: false,
                            role_type: "SQL_LOGIN".into(),
                            member_of: vec!["dbcreator".into()],
                            default_database: Some("master".into()),
                            is_system: false,
                            is_deletable: true,
                        },
                    ],
                }),
            )
            .await;

        let app = build_router(state);

        // 1. Capabilities endpoint works for student
        let caps_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(format!("/api/connections/{}/capabilities", student_conn.id))
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(caps_res.status(), StatusCode::OK);
        let caps_json: serde_json::Value =
            serde_json::from_slice(&caps_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(caps_json["isAdmin"], false);
        assert_eq!(caps_json["canCreateDb"], true);
        assert_eq!(caps_json["canDropAnyDb"], false);

        // 2. Student cannot drop someone else's DB -> 403
        let drop_other = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!(
                        "/api/connections/{}/admin/databases/drop",
                        student_conn.id
                    ))
                    .header("content-type", "application/json")
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::from(
                        r#"{"name":"test2","confirmName":"test2","forceDisconnect":false}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(drop_other.status(), StatusCode::FORBIDDEN);

        // 3. Student CAN drop own DB -> 200
        let drop_own = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!(
                        "/api/connections/{}/admin/databases/drop",
                        student_conn.id
                    ))
                    .header("content-type", "application/json")
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::from(
                        r#"{"name":"test-db","confirmName":"test-db","forceDisconnect":false}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(drop_own.status(), StatusCode::OK);

        // 4. Student cannot access student-setup preview -> 403
        let student_setup_denied = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!(
                        "/api/connections/{}/admin/student-setup/preview",
                        student_conn.id
                    ))
                    .header("content-type", "application/json")
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::from(r#"{"targetLogins":["test"]}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(student_setup_denied.status(), StatusCode::FORBIDDEN);

        // 5. Admin can preview & apply student-setup; `sa` is skipped, `test` gets dbcreator removed + added to student_role
        let setup_body = serde_json::json!({
            "roleName": "student_role",
            "targetLogins": ["sa", "test"],
            "removeDbCreator": true,
            "grantCreateAnyDb": true,
            "denyViewAnyDb": false
        })
        .to_string();

        let preview_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!(
                        "/api/connections/{}/admin/student-setup/preview",
                        admin_conn.id
                    ))
                    .header("content-type", "application/json")
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::from(setup_body.clone()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(preview_res.status(), StatusCode::OK);
        let preview_json: serde_json::Value =
            serde_json::from_slice(&preview_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(preview_json["affectedLogins"], serde_json::json!(["test"]));
        assert_eq!(
            preview_json["dbcreatorRemovals"],
            serde_json::json!(["test"])
        );
        assert_eq!(preview_json["skippedLogins"].as_array().unwrap().len(), 1);

        let apply_res = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!(
                        "/api/connections/{}/admin/student-setup/apply",
                        admin_conn.id
                    ))
                    .header("content-type", "application/json")
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::from(setup_body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(apply_res.status(), StatusCode::OK);
        let apply_json: serde_json::Value =
            serde_json::from_slice(&apply_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(apply_json["ok"], true);
        assert_eq!(apply_json["failedSteps"], 0);
        assert!(apply_json["succeededSteps"].as_u64().unwrap() >= 4);
    }

    #[tokio::test]
    async fn presets_desktop_crud_autocreates_file_strips_password_and_updates_rwlock() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "schemaforge-presets-crud-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let presets_file = tmp_dir.join("presets.json");
        let fallback_file = tmp_dir.join("user-presets.json");
        let desktop_token = "desktop-test-token-123".to_string();

        let store = PresetsStore::resolve_for_desktop(
            presets_file.clone(),
            None,
            fallback_file,
        );
        let config = ServerConfig {
            bind_addr: "127.0.0.1:0".parse().unwrap(),
            mode: ServerMode::Desktop {
                desktop_token: desktop_token.clone(),
            },
            allowed_hosts: AllowedHosts::unrestricted(),
            presets_path: presets_file.clone(),
            presets: store.effective_config(),
            presets_store: Some(store),
            session_ttl_secs: 3600,
            cookie_secure: false,
            cors_origins: vec![],
            pg_auto_revoke_public_connect: PgAutoRevokePolicy::All,
        };
        let presets_arc = Arc::new(RwLock::new(config.build_presets_store()));
        let state = AppState {
            config: Arc::new(config),
            presets: Arc::clone(&presets_arc),
            sessions: SessionManager::new(Duration::from_secs(3600)),
            uploads: UploadStore::new(),
        };
        let app = build_router(state);

        // Initially file does not exist yet
        assert!(!presets_file.exists());
        let list_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/presets")
                    .header(DESKTOP_TOKEN_HEADER, &desktop_token)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(list_res.status(), StatusCode::OK);
        let list_json: serde_json::Value =
            serde_json::from_slice(&list_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(list_json["canManageServerPresets"], true);
        assert_eq!(
            list_json["presetsFilePath"].as_str().unwrap(),
            presets_file.display().to_string()
        );
        assert_eq!(list_json["servers"].as_array().unwrap().len(), 0);

        // POST /api/presets/servers auto-creates presets.json and strips password
        let create_payload = serde_json::json!({
            "name": "Lab PostgreSQL",
            "engine": "postgres",
            "host": "10.20.0.10",
            "port": 5432,
            "defaultDatabase": "college",
            "defaultUsername": "24.101-01",
            "sslMode": "prefer",
            "password": "TOP-SECRET-DO-NOT-SAVE"
        });
        let create_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/presets/servers")
                    .header(DESKTOP_TOKEN_HEADER, &desktop_token)
                    .header("content-type", "application/json")
                    .body(Body::from(create_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(create_res.status(), StatusCode::CREATED);
        let create_json: serde_json::Value =
            serde_json::from_slice(&create_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        let created_id = create_json["server"]["id"].as_str().unwrap().to_string();
        assert_eq!(created_id, "lab-postgresql");
        assert_eq!(create_json["server"]["defaultUsername"], "24.101-01");
        assert_eq!(create_json["server"]["editable"], true);
        assert_eq!(create_json["server"]["source"], "user");
        assert!(create_json["server"].get("password").is_none());

        assert!(presets_file.exists());
        let file_text = std::fs::read_to_string(&presets_file).unwrap();
        assert!(!file_text.contains("TOP-SECRET-DO-NOT-SAVE"));
        assert!(!file_text.contains("\"password\""));
        assert!(file_text.contains("24.101-01"));

        // Live RwLock immediately resolves newly created presetId for connections
        let snapshot = presets_arc.read().await.effective_config();
        let connect_req: routes::connections::ConnectRequest =
            serde_json::from_value(serde_json::json!({
                "presetId": created_id,
                "database": "",
                "username": "24.101-01",
                "password": "pw"
            }))
            .unwrap();
        let resolved =
            routes::connections::resolve_connection_config(connect_req, &snapshot).unwrap();
        assert_eq!(resolved.config.host, "10.20.0.10");
        assert_eq!(resolved.config.port, 5432);
        assert_eq!(resolved.config.database, "college");

        // PUT /api/presets/servers/{id}
        let update_payload = serde_json::json!({
            "name": "Lab PostgreSQL Updated",
            "engine": "postgres",
            "host": "10.20.0.99",
            "port": 5433,
            "defaultDatabase": "edu2",
            "defaultUsername": "24.101-02",
            "sslMode": "require",
            "password": "STILL-IGNORED"
        });
        let update_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(format!("/api/presets/servers/{created_id}"))
                    .header(DESKTOP_TOKEN_HEADER, &desktop_token)
                    .header("content-type", "application/json")
                    .body(Body::from(update_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(update_res.status(), StatusCode::OK);
        let update_json: serde_json::Value =
            serde_json::from_slice(&update_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(update_json["server"]["host"], "10.20.0.99");
        assert_eq!(update_json["server"]["port"], 5433);
        assert_eq!(update_json["server"]["defaultUsername"], "24.101-02");

        // POST /api/presets/import (merge)
        let import_merge = serde_json::json!({
            "mode": "merge",
            "servers": [
                {
                    "id": created_id,
                    "name": "Lab PG Merged",
                    "engine": "postgres",
                    "host": "10.20.0.100",
                    "port": 5432,
                    "password": "DROP-THIS"
                },
                {
                    "id": "lab-mssql",
                    "name": "Lab MSSQL",
                    "engine": "mssql",
                    "host": "10.20.0.11",
                    "port": 1433,
                    "trustServerCertificate": true
                }
            ]
        });
        let merge_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/presets/import")
                    .header(DESKTOP_TOKEN_HEADER, &desktop_token)
                    .header("content-type", "application/json")
                    .body(Body::from(import_merge.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(merge_res.status(), StatusCode::OK);
        let merge_json: serde_json::Value =
            serde_json::from_slice(&merge_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(merge_json["added"], 1);
        assert_eq!(merge_json["updated"], 1);
        assert_eq!(merge_json["skipped"], 0);
        assert_eq!(merge_json["servers"].as_array().unwrap().len(), 2);

        // POST /api/presets/import (replace)
        let import_replace = serde_json::json!({
            "mode": "replace",
            "servers": [
                {
                    "name": "Fresh Only Server",
                    "engine": "mssql",
                    "host": "10.30.0.1",
                    "port": 1433,
                    "trustServerCertificate": true,
                    "password": "NEVER-STORED"
                }
            ]
        });
        let replace_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/presets/import")
                    .header(DESKTOP_TOKEN_HEADER, &desktop_token)
                    .header("content-type", "application/json")
                    .body(Body::from(import_replace.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(replace_res.status(), StatusCode::OK);
        let replace_json: serde_json::Value =
            serde_json::from_slice(&replace_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(replace_json["added"], 1);
        assert_eq!(replace_json["servers"].as_array().unwrap().len(), 1);
        let replaced_id = replace_json["servers"][0]["id"]
            .as_str()
            .unwrap()
            .to_string();

        // DELETE /api/presets/servers/{id}
        let del_res = app
            .oneshot(
                Request::builder()
                    .method("DELETE")
                    .uri(format!("/api/presets/servers/{replaced_id}"))
                    .header(DESKTOP_TOKEN_HEADER, &desktop_token)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(del_res.status(), StatusCode::OK);
        let del_json: serde_json::Value =
            serde_json::from_slice(&del_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(del_json["presets"]["servers"].as_array().unwrap().len(), 0);

        let final_file_text = std::fs::read_to_string(&presets_file).unwrap();
        assert!(!final_file_text.contains("NEVER-STORED"));
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn presets_web_mode_blocks_mutations_and_hides_file_path() {
        let presets = PresetsConfig {
            lock_custom_hosts: false,
            servers: vec![PresetServer {
                id: "org-pg".to_string(),
                name: "Org PG".to_string(),
                engine: DbEngine::Postgres,
                host: "10.0.0.5".to_string(),
                port: 5432,
                default_database: Some("edu".to_string()),
                default_username: None,
                trust_server_certificate: false,
                ssl_mode: SslMode::Prefer,
                mssql_auth: MssqlAuthMode::SqlLogin,
            }],
        };
        let app = build_router(test_state(ServerMode::Web, presets));

        let get_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/presets")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(get_res.status(), StatusCode::OK);
        let get_json: serde_json::Value =
            serde_json::from_slice(&get_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(get_json["canManageServerPresets"], false);
        assert!(get_json.get("presetsFilePath").is_none());
        assert_eq!(get_json["servers"][0]["editable"], false);
        assert_eq!(get_json["servers"][0]["source"], "system");

        let server_body = serde_json::json!({
            "name": "Hacker",
            "engine": "postgres",
            "host": "127.0.0.1",
            "port": 5432
        })
        .to_string();

        let post_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/presets/servers")
                    .header("content-type", "application/json")
                    .body(Body::from(server_body.clone()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(post_res.status(), StatusCode::FORBIDDEN);

        let put_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri("/api/presets/servers/org-pg")
                    .header("content-type", "application/json")
                    .body(Body::from(server_body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(put_res.status(), StatusCode::FORBIDDEN);

        let del_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("DELETE")
                    .uri("/api/presets/servers/org-pg")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(del_res.status(), StatusCode::FORBIDDEN);

        let import_res = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/presets/import")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"mode":"merge","servers":[]}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(import_res.status(), StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn presets_desktop_locked_custom_hosts_blocks_mutations_with_403() {
        let desktop_token = "locked-desktop-token".to_string();
        let presets = PresetsConfig {
            lock_custom_hosts: true,
            servers: vec![PresetServer {
                id: "locked-mssql".to_string(),
                name: "Locked SQL".to_string(),
                engine: DbEngine::Mssql,
                host: "10.0.0.20".to_string(),
                port: 1433,
                default_database: Some("master".to_string()),
                default_username: None,
                trust_server_certificate: true,
                ssl_mode: SslMode::Prefer,
                mssql_auth: MssqlAuthMode::SqlLogin,
            }],
        };
        let app = build_router(test_state(
            ServerMode::Desktop {
                desktop_token: desktop_token.clone(),
            },
            presets,
        ));

        let get_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/presets")
                    .header(DESKTOP_TOKEN_HEADER, &desktop_token)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let get_json: serde_json::Value =
            serde_json::from_slice(&get_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(get_json["canManageServerPresets"], false);
        assert_eq!(get_json["servers"][0]["editable"], false);

        let post_res = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/presets/servers")
                    .header(DESKTOP_TOKEN_HEADER, &desktop_token)
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "name": "Extra",
                            "engine": "postgres",
                            "host": "127.0.0.1",
                            "port": 5432
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(post_res.status(), StatusCode::FORBIDDEN);
        let body = post_res.into_body().collect().await.unwrap().to_bytes();
        assert!(String::from_utf8_lossy(&body).contains("CUSTOM_HOSTS_LOCKED"));
    }

    #[tokio::test]
    async fn presets_readonly_file_falls_back_to_user_presets_and_protects_system_servers() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "schemaforge-presets-ro-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let ro_presets_file = tmp_dir.join("presets.json");
        let user_fallback_file = tmp_dir.join("fallback").join("user-presets.json");

        std::fs::write(
            &ro_presets_file,
            r#"{
              "lockCustomHosts": false,
              "servers": [
                {
                  "id": "sys-pg",
                  "name": "System PG",
                  "engine": "postgres",
                  "host": "10.0.0.10",
                  "port": 5432
                }
              ]
            }"#,
        )
        .unwrap();

        let mut perms = std::fs::metadata(&ro_presets_file).unwrap().permissions();
        perms.set_readonly(true);
        std::fs::set_permissions(&ro_presets_file, perms).unwrap();

        let desktop_token = "ro-fallback-token".to_string();
        let store = PresetsStore::resolve_for_desktop(
            ro_presets_file.clone(),
            None,
            user_fallback_file.clone(),
        );
        assert!(!store.single_file_mode);
        assert_eq!(store.writable_path.as_deref(), Some(user_fallback_file.as_path()));

        let config = ServerConfig {
            bind_addr: "127.0.0.1:0".parse().unwrap(),
            mode: ServerMode::Desktop {
                desktop_token: desktop_token.clone(),
            },
            allowed_hosts: AllowedHosts::unrestricted(),
            presets_path: user_fallback_file.clone(),
            presets: store.effective_config(),
            presets_store: Some(store),
            session_ttl_secs: 3600,
            cookie_secure: false,
            cors_origins: vec![],
            pg_auto_revoke_public_connect: PgAutoRevokePolicy::All,
        };
        let state = AppState {
            presets: Arc::new(RwLock::new(config.build_presets_store())),
            config: Arc::new(config),
            sessions: SessionManager::new(Duration::from_secs(3600)),
            uploads: UploadStore::new(),
        };
        let app = build_router(state);

        // Adding a user server writes to user-presets.json and merges with system preset
        let post_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/presets/servers")
                    .header(DESKTOP_TOKEN_HEADER, &desktop_token)
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "name": "My Local DB",
                            "engine": "mssql",
                            "host": "127.0.0.1",
                            "port": 1433,
                            "trustServerCertificate": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(post_res.status(), StatusCode::CREATED);
        assert!(user_fallback_file.exists());
        let post_json: serde_json::Value =
            serde_json::from_slice(&post_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        let servers = post_json["presets"]["servers"].as_array().unwrap();
        assert_eq!(servers.len(), 2);
        assert_eq!(servers[0]["id"], "sys-pg");
        assert_eq!(servers[0]["source"], "system");
        assert_eq!(servers[0]["editable"], false);
        assert_eq!(servers[1]["source"], "user");
        assert_eq!(servers[1]["editable"], true);

        // Editing or deleting system preset is forbidden (403)
        let del_sys_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("DELETE")
                    .uri("/api/presets/servers/sys-pg")
                    .header(DESKTOP_TOKEN_HEADER, &desktop_token)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(del_sys_res.status(), StatusCode::FORBIDDEN);

        // Importing a server colliding with system id skips it
        let import_res = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/presets/import")
                    .header(DESKTOP_TOKEN_HEADER, &desktop_token)
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "mode": "merge",
                            "servers": [
                                {
                                    "id": "sys-pg",
                                    "name": "Attempt Overwrite",
                                    "engine": "postgres",
                                    "host": "9.9.9.9",
                                    "port": 5432
                                }
                            ]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(import_res.status(), StatusCode::OK);
        let import_json: serde_json::Value =
            serde_json::from_slice(&import_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(import_json["skipped"], 1);
        assert_eq!(import_json["added"], 0);

        // Cleanup (restore writable permission first on Windows)
        #[allow(clippy::permissions_set_readonly_false)]
        {
            let mut cleanup_perms = std::fs::metadata(&ro_presets_file).unwrap().permissions();
            cleanup_perms.set_readonly(false);
            let _ = std::fs::set_permissions(&ro_presets_file, cleanup_perms);
        }
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn change_own_password_enforces_pg_reauth_mssql_old_password_and_redacts_secrets() {
        use async_trait::async_trait;
        use schemaforge_db_core::{
            ConnectionCapabilities, DatabaseDriver, DbError, QueryOptions, QueryResult,
            SecretString, ServerInfo,
        };
        use tokio::sync::Mutex;

        struct PasswordChangeMockDriver {
            engine: DbEngine,
            current_user: String,
            expected_password: Arc<Mutex<String>>,
            verify_attempts: Arc<Mutex<Vec<String>>>,
            executed_ddl: Arc<Mutex<Vec<String>>>,
            updated_passwords: Arc<Mutex<Vec<String>>>,
        }

        #[async_trait]
        impl DatabaseDriver for PasswordChangeMockDriver {
            fn engine(&self) -> DbEngine {
                self.engine
            }

            async fn test_connection(&self) -> Result<ServerInfo, DbError> {
                Ok(ServerInfo {
                    engine: self.engine,
                    version: "mock".into(),
                    database: "edu".into(),
                    current_user: self.current_user.clone(),
                    latency_ms: 1,
                })
            }

            async fn execute_query(
                &self,
                _sql: &str,
                _options: QueryOptions,
            ) -> Result<QueryResult, DbError> {
                Err(DbError::Unsupported("mock".into()))
            }

            async fn cancel_query(&self, _query_id: &str) -> Result<bool, DbError> {
                Ok(false)
            }

            async fn close(&self) -> Result<(), DbError> {
                Ok(())
            }

            async fn get_capabilities(&self) -> Result<ConnectionCapabilities, DbError> {
                Ok(ConnectionCapabilities {
                    engine: self.engine,
                    current_user: self.current_user.clone(),
                    is_admin: false,
                    can_create_db: true,
                    can_drop_any_db: false,
                    can_manage_roles: false,
                    can_view_activity: false,
                    owned_databases: vec![],
                    accessible_databases: vec![],
                })
            }

            async fn verify_current_password(
                &self,
                _username: &str,
                current_password: &SecretString,
            ) -> Result<(), DbError> {
                let candidate = current_password.expose_secret().to_string();
                self.verify_attempts.lock().await.push(candidate.clone());
                let expected = self.expected_password.lock().await.clone();
                if candidate == expected {
                    Ok(())
                } else {
                    Err(DbError::AuthenticationFailed(format!(
                        "password authentication failed for user \"{}\" with {candidate}",
                        self.current_user
                    )))
                }
            }

            async fn execute_secret_ddl(&self, statements: &[String]) -> Result<(), DbError> {
                for stmt in statements {
                    self.executed_ddl.lock().await.push(stmt.clone());
                    if self.engine == DbEngine::Mssql {
                        let expected = self.expected_password.lock().await.clone();
                        let expected_old_clause =
                            format!("OLD_PASSWORD = N'{}'", expected.replace('\'', "''"));
                        if !stmt.contains(&expected_old_clause) {
                            return Err(DbError::QueryFailed {
                                message: format!(
                                    "Incorrect old password while executing statement: {stmt}"
                                ),
                                code: Some("15121".to_string()),
                                detail: None,
                                hint: None,
                                position: None,
                                line: None,
                                column: None,
                            });
                        }
                    }
                }
                Ok(())
            }

            async fn update_session_password(
                &self,
                new_password: &SecretString,
            ) -> Result<(), DbError> {
                let next = new_password.expose_secret().to_string();
                self.updated_passwords.lock().await.push(next.clone());
                *self.expected_password.lock().await = next;
                Ok(())
            }
        }

        let state = test_state(ServerMode::Web, PresetsConfig::default());
        let token = state.sessions.create_session().await;

        let pg_verify = Arc::new(Mutex::new(Vec::new()));
        let pg_ddl = Arc::new(Mutex::new(Vec::new()));
        let pg_updated = Arc::new(Mutex::new(Vec::new()));
        let pg_conn = state
            .sessions
            .add_connection(
                &token,
                "PG Student".into(),
                None,
                DbEngine::Postgres,
                "127.0.0.1".into(),
                5432,
                "edu".into(),
                "student_pg".into(),
                "16".into(),
                Arc::new(PasswordChangeMockDriver {
                    engine: DbEngine::Postgres,
                    current_user: "student_pg".into(),
                    expected_password: Arc::new(Mutex::new("RealOldPg#1".into())),
                    verify_attempts: Arc::clone(&pg_verify),
                    executed_ddl: Arc::clone(&pg_ddl),
                    updated_passwords: Arc::clone(&pg_updated),
                }),
            )
            .await;

        let mssql_ddl = Arc::new(Mutex::new(Vec::new()));
        let mssql_updated = Arc::new(Mutex::new(Vec::new()));
        let mssql_conn = state
            .sessions
            .add_connection(
                &token,
                "MSSQL Student".into(),
                None,
                DbEngine::Mssql,
                "127.0.0.1".into(),
                1433,
                "master".into(),
                "student_ms".into(),
                "2022".into(),
                Arc::new(PasswordChangeMockDriver {
                    engine: DbEngine::Mssql,
                    current_user: "student_ms".into(),
                    expected_password: Arc::new(Mutex::new("RealOldMs#1".into())),
                    verify_attempts: Arc::new(Mutex::new(Vec::new())),
                    executed_ddl: Arc::clone(&mssql_ddl),
                    updated_passwords: Arc::clone(&mssql_updated),
                }),
            )
            .await;

        let app = build_router(state);

        // 1. Empty current password is rejected with 400 and never calls verify/DDL
        let empty_pg_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/connections/{}/change-password", pg_conn.id))
                    .header("content-type", "application/json")
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::from(
                        serde_json::json!({
                            "oldPassword": "",
                            "newPassword": "BrandNewPg#2"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(empty_pg_res.status(), StatusCode::BAD_REQUEST);
        assert!(pg_verify.lock().await.is_empty());
        assert!(pg_ddl.lock().await.is_empty());

        // 2. PostgreSQL wrong current password -> 401 INVALID_CURRENT_PASSWORD, ALTER ROLE NOT executed, no secret leaked
        let wrong_pg_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/connections/{}/change-password", pg_conn.id))
                    .header("content-type", "application/json")
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::from(
                        serde_json::json!({
                            "oldPassword": "WrongSecretPg#99",
                            "newPassword": "BrandNewPg#2"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(wrong_pg_res.status(), StatusCode::UNAUTHORIZED);
        let wrong_pg_text =
            String::from_utf8_lossy(&wrong_pg_res.into_body().collect().await.unwrap().to_bytes())
                .to_string();
        assert!(wrong_pg_text.contains("INVALID_CURRENT_PASSWORD"));
        assert!(!wrong_pg_text.contains("WrongSecretPg#99"));
        assert!(!wrong_pg_text.contains("BrandNewPg#2"));
        assert_eq!(pg_verify.lock().await.len(), 1);
        assert!(pg_ddl.lock().await.is_empty());
        assert!(pg_updated.lock().await.is_empty());

        // 3. PostgreSQL correct current password -> re-auth passes, ALTER ROLE runs, session password updated
        let ok_pg_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/connections/{}/change-password", pg_conn.id))
                    .header("content-type", "application/json")
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::from(
                        serde_json::json!({
                            "oldPassword": "RealOldPg#1",
                            "newPassword": "BrandNewPg#2"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ok_pg_res.status(), StatusCode::OK);
        let ok_pg_text =
            String::from_utf8_lossy(&ok_pg_res.into_body().collect().await.unwrap().to_bytes())
                .to_string();
        assert!(!ok_pg_text.contains("RealOldPg#1"));
        assert!(!ok_pg_text.contains("BrandNewPg#2"));
        assert_eq!(pg_ddl.lock().await.len(), 1);
        assert!(pg_ddl.lock().await[0].contains("ALTER ROLE \"student_pg\" WITH PASSWORD"));
        assert_eq!(*pg_updated.lock().await, vec!["BrandNewPg#2".to_string()]);

        // 4. SQL Server wrong old password -> 401 INVALID_CURRENT_PASSWORD, OLD_PASSWORD clause used, secrets sanitized
        let wrong_ms_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/connections/{}/change-password", mssql_conn.id))
                    .header("content-type", "application/json")
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::from(
                        serde_json::json!({
                            "oldPassword": "WrongSecretMs#99",
                            "newPassword": "BrandNewMs#2"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(wrong_ms_res.status(), StatusCode::UNAUTHORIZED);
        let wrong_ms_text =
            String::from_utf8_lossy(&wrong_ms_res.into_body().collect().await.unwrap().to_bytes())
                .to_string();
        assert!(wrong_ms_text.contains("INVALID_CURRENT_PASSWORD"));
        assert!(!wrong_ms_text.contains("WrongSecretMs#99"));
        assert!(!wrong_ms_text.contains("BrandNewMs#2"));
        assert!(mssql_ddl.lock().await[0].contains("OLD_PASSWORD = N'WrongSecretMs#99'"));
        assert!(mssql_updated.lock().await.is_empty());

        // 5. SQL Server correct old password -> 200 OK, session password refreshed
        let ok_ms_res = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/connections/{}/change-password", mssql_conn.id))
                    .header("content-type", "application/json")
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::from(
                        serde_json::json!({
                            "oldPassword": "RealOldMs#1",
                            "newPassword": "BrandNewMs#2"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ok_ms_res.status(), StatusCode::OK);
        let ok_ms_text =
            String::from_utf8_lossy(&ok_ms_res.into_body().collect().await.unwrap().to_bytes())
                .to_string();
        assert!(!ok_ms_text.contains("RealOldMs#1"));
        assert!(!ok_ms_text.contains("BrandNewMs#2"));
        assert_eq!(*mssql_updated.lock().await, vec!["BrandNewMs#2".to_string()]);
    }

    #[tokio::test]
    async fn pg_student_setup_empty_logins_and_erd_permission_filtering() {
        use async_trait::async_trait;
        use schemaforge_db_core::{
            ColumnInfo, ConnectionCapabilities, DatabaseDriver, DatabaseInfo, DbError,
            ForeignKeyInfo, QueryOptions, QueryResult, SchemaInfo, ServerInfo,
            StudentSetupStepResult, TableDefinition, TableInfo,
        };

        struct PgSecurityMockDriver;

        #[async_trait]
        impl DatabaseDriver for PgSecurityMockDriver {
            fn engine(&self) -> DbEngine {
                DbEngine::Postgres
            }

            async fn test_connection(&self) -> Result<ServerInfo, DbError> {
                Ok(ServerInfo {
                    engine: DbEngine::Postgres,
                    version: "PostgreSQL 16 Mock".into(),
                    database: "college_db".into(),
                    current_user: "postgres".into(),
                    latency_ms: 1,
                })
            }

            async fn execute_query(
                &self,
                _sql: &str,
                _options: QueryOptions,
            ) -> Result<QueryResult, DbError> {
                Err(DbError::Unsupported("mock".into()))
            }

            async fn cancel_query(&self, _query_id: &str) -> Result<bool, DbError> {
                Ok(false)
            }

            async fn close(&self) -> Result<(), DbError> {
                Ok(())
            }

            async fn get_capabilities(&self) -> Result<ConnectionCapabilities, DbError> {
                Ok(ConnectionCapabilities {
                    engine: DbEngine::Postgres,
                    current_user: "postgres".into(),
                    is_admin: true,
                    can_create_db: true,
                    can_drop_any_db: true,
                    can_manage_roles: true,
                    can_view_activity: true,
                    owned_databases: vec![],
                    accessible_databases: vec!["postgres".into(), "shopdb".into()],
                })
            }

            async fn list_databases(&self) -> Result<Vec<DatabaseInfo>, DbError> {
                Ok(vec![DatabaseInfo {
                    name: "shopdb".into(),
                    is_system: false,
                    has_access: true,
                    is_owner: false,
                    owner_name: Some("stud1".into()),
                    public_connect_allowed: Some(true),
                    only_public_connect: Some(true),
                }])
            }

            async fn list_schemas(
                &self,
                _database: Option<&str>,
            ) -> Result<Vec<SchemaInfo>, DbError> {
                Ok(vec![SchemaInfo {
                    name: "public".into(),
                    is_system: false,
                    can_create: Some(false),
                }])
            }

            async fn list_tables(
                &self,
                _database: Option<&str>,
                schema: &str,
            ) -> Result<Vec<TableInfo>, DbError> {
                Ok(vec![
                    TableInfo {
                        schema: schema.into(),
                        name: "orders".into(),
                        table_type: "BASE TABLE".into(),
                        estimated_rows: Some(10),
                    },
                    TableInfo {
                        schema: schema.into(),
                        name: "items".into(),
                        table_type: "BASE TABLE".into(),
                        estimated_rows: Some(20),
                    },
                ])
            }

            async fn get_table_details(
                &self,
                _database: Option<&str>,
                schema: &str,
                table: &str,
            ) -> Result<TableDefinition, DbError> {
                if table == "secret_students" {
                    return Err(DbError::PermissionDenied(
                        "Insufficient privileges to access table 'public.secret_students'".into(),
                    ));
                }
                let fks = if table == "orders" {
                    vec![
                        ForeignKeyInfo {
                            name: "fk_orders_items".into(),
                            source_schema: schema.into(),
                            source_table: "orders".into(),
                            source_column: "item_id".into(),
                            target_schema: schema.into(),
                            target_table: "items".into(),
                            target_column: "id".into(),
                            on_delete: Some("NO ACTION".into()),
                            on_update: Some("NO ACTION".into()),
                        },
                        ForeignKeyInfo {
                            name: "fk_orders_secret".into(),
                            source_schema: schema.into(),
                            source_table: "orders".into(),
                            source_column: "student_id".into(),
                            target_schema: schema.into(),
                            target_table: "secret_students".into(),
                            target_column: "id".into(),
                            on_delete: Some("NO ACTION".into()),
                            on_update: Some("NO ACTION".into()),
                        },
                    ]
                } else {
                    vec![]
                };
                Ok(TableDefinition {
                    schema: schema.into(),
                    name: table.into(),
                    columns: vec![ColumnInfo {
                        name: "id".into(),
                        data_type: "integer".into(),
                        is_nullable: false,
                        default_value: None,
                        is_primary_key: true,
                        is_identity: true,
                        identity_generation: Some("always".into()),
                        max_length: None,
                        numeric_precision: None,
                        numeric_scale: None,
                        ordinal_position: 1,
                        comment: None,
                        default_constraint_name: None,
                    }],
                    primary_key: vec!["id".into()],
                    foreign_keys: fks,
                    indexes: vec![],
                    constraints: vec![],
                    triggers: vec![],
                    comment: None,
                })
            }

            async fn execute_admin_steps(
                &self,
                statements: &[String],
            ) -> Result<Vec<StudentSetupStepResult>, DbError> {
                Ok(statements
                    .iter()
                    .map(|sql| StudentSetupStepResult {
                        sql: sql.clone(),
                        ok: true,
                        error: None,
                    })
                    .collect())
            }
        }

        let state = test_state(ServerMode::Web, PresetsConfig::default());
        let token = state.sessions.create_session().await;
        let conn = state
            .sessions
            .add_connection(
                &token,
                "PG Security".into(),
                None,
                DbEngine::Postgres,
                "127.0.0.1".into(),
                5432,
                "college_db".into(),
                "postgres".into(),
                "16".into(),
                Arc::new(PgSecurityMockDriver),
            )
            .await;

        let app = build_router(state);

        // 1. list_databases returns publicConnectAllowed & onlyPublicConnect
        let db_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(format!("/api/connections/{}/databases", conn.id))
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(db_res.status(), StatusCode::OK);
        let db_json: serde_json::Value =
            serde_json::from_slice(&db_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(db_json["databases"][0]["publicConnectAllowed"], true);
        assert_eq!(db_json["databases"][0]["onlyPublicConnect"], true);

        // 2. list_schemas returns canCreate
        let schema_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(format!("/api/connections/{}/schemas", conn.id))
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(schema_res.status(), StatusCode::OK);
        let schema_json: serde_json::Value =
            serde_json::from_slice(&schema_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(schema_json["schemas"][0]["canCreate"], false);

        // 3. get_table_details on inaccessible table returns 403 Forbidden
        let denied_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(format!(
                        "/api/connections/{}/schemas/public/tables/secret_students",
                        conn.id
                    ))
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(denied_res.status(), StatusCode::FORBIDDEN);

        // 4. get_erd strips FKs targeting tables outside the accessible set
        let erd_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(format!("/api/connections/{}/schemas/public/erd", conn.id))
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(erd_res.status(), StatusCode::OK);
        let erd_json: serde_json::Value =
            serde_json::from_slice(&erd_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        let orders = &erd_json["tables"][0];
        assert_eq!(orders["name"], "orders");
        let fks = orders["foreignKeys"].as_array().unwrap();
        assert_eq!(fks.len(), 1);
        assert_eq!(fks[0]["name"], "fk_orders_items");

        // 5. student-setup preview with empty logins + empty DBs -> 400 Bad Request
        let empty_setup_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!(
                        "/api/connections/{}/admin/student-setup/preview",
                        conn.id
                    ))
                    .header("content-type", "application/json")
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::from(
                        r#"{"targetLogins":[],"revokePublicConnectDatabases":[]}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(empty_setup_res.status(), StatusCode::BAD_REQUEST);

        // 6. student-setup preview & apply with empty logins + revokePublicConnectDatabases -> 200 OK
        let close_only_body =
            r#"{"targetLogins":[],"revokePublicConnectDatabases":["shopdb","lab2"]}"#;
        let preview_ok = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!(
                        "/api/connections/{}/admin/student-setup/preview",
                        conn.id
                    ))
                    .header("content-type", "application/json")
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::from(close_only_body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(preview_ok.status(), StatusCode::OK);
        let preview_json: serde_json::Value =
            serde_json::from_slice(&preview_ok.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(preview_json["affectedLoginsCount"], 0);
        assert_eq!(preview_json["revokedDatabasesCount"], 2);
        assert_eq!(preview_json["totalStatementsCount"], 2);
        assert_eq!(
            preview_json["revokedDatabases"],
            serde_json::json!(["shopdb", "lab2"])
        );

        let apply_ok = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!(
                        "/api/connections/{}/admin/student-setup/apply",
                        conn.id
                    ))
                    .header("content-type", "application/json")
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::from(close_only_body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(apply_ok.status(), StatusCode::OK);
        let apply_json: serde_json::Value =
            serde_json::from_slice(&apply_ok.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(apply_json["ok"], true);
        assert_eq!(apply_json["revokedDatabasesCount"], 2);
        assert_eq!(apply_json["succeededSteps"], 2);
        assert_eq!(apply_json["failedSteps"], 0);
    }
}
