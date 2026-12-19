pub mod auth;
pub mod config;
pub mod error;
pub mod routes;
pub mod session;
pub mod static_files;

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use axum::http::header::{AUTHORIZATION, CONTENT_TYPE};
use axum::http::{HeaderName, HeaderValue, Method};
use axum::Router;
use tokio::net::TcpListener;
use tokio::sync::watch;
use tower_http::compression::CompressionLayer;
use tower_http::cors::{AllowOrigin, CorsLayer};
use tower_http::trace::TraceLayer;

use crate::auth::DESKTOP_TOKEN_HEADER;
use crate::config::{ServerConfig, ServerMode};
use crate::session::{spawn_cleanup_task, SessionManager};

#[derive(Clone)]
pub struct AppState {
    pub config: Arc<ServerConfig>,
    pub sessions: SessionManager,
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
    let (shutdown_tx, mut shutdown_rx) = watch::channel(false);

    spawn_cleanup_task(sessions.clone(), shutdown_rx.clone());

    let state = AppState {
        config: Arc::new(config),
        sessions: sessions.clone(),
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
        tracing::info!("all database sessions closed on shutdown");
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
    use schemaforge_db_core::{AllowedHosts, DbEngine, MssqlAuthMode, SslMode};

    fn test_state(mode: ServerMode, presets: PresetsConfig) -> AppState {
        let config = ServerConfig {
            bind_addr: "127.0.0.1:0".parse().unwrap(),
            mode,
            allowed_hosts: AllowedHosts::unrestricted(),
            presets_path: PathBuf::from("presets.json"),
            presets,
            session_ttl_secs: 3600,
            cookie_secure: false,
            cors_origins: vec![],
        };
        AppState {
            config: Arc::new(config),
            sessions: SessionManager::new(Duration::from_secs(3600)),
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
}
