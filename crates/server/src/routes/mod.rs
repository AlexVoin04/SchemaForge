pub mod connections;
pub mod ddl;
pub mod grid;
pub mod metadata;
pub mod presets;
pub mod session;
pub mod ws;

use axum::extract::State;
use axum::middleware;
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use serde::Serialize;

use crate::auth::desktop_token_middleware;
use crate::AppState;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct HealthResponse {
    status: &'static str,
    version: &'static str,
    mode: &'static str,
}

async fn health(State(state): State<AppState>) -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok",
        version: env!("CARGO_PKG_VERSION"),
        mode: state.config.mode.as_str(),
    })
}

pub fn api_router(state: AppState) -> Router<AppState> {
    Router::new()
        .route("/health", get(health))
        .route("/presets", get(presets::list_presets))
        .route("/session", get(session::get_session))
        .route("/session/logout", post(session::logout_session))
        .route("/query/cancel", post(connections::cancel_query_global))
        .route("/connections/test", post(connections::test_connection))
        .route(
            "/connections",
            get(connections::list_connections).post(connections::create_connection),
        )
        .route("/connections/{id}", delete(connections::delete_connection))
        .route("/connections/{id}/query", post(connections::execute_query))
        .route("/connections/{id}/cancel", post(connections::cancel_query))
        .route("/connections/{id}/explain", post(connections::explain_query))
        // Metadata introspection (lazy levels)
        .route(
            "/connections/{id}/databases",
            get(metadata::list_databases),
        )
        .route("/connections/{id}/schemas", get(metadata::list_schemas))
        .route(
            "/connections/{id}/schemas/{schema}/tables",
            get(metadata::list_tables),
        )
        .route(
            "/connections/{id}/schemas/{schema}/tables/{table}",
            get(metadata::get_table_details),
        )
        .route(
            "/connections/{id}/schemas/{schema}/views",
            get(metadata::list_views),
        )
        .route(
            "/connections/{id}/schemas/{schema}/routines",
            get(metadata::list_routines),
        )
        .route(
            "/connections/{id}/scripts/generate",
            post(metadata::generate_script),
        )
        // Editable Data Grid
        .route(
            "/connections/{id}/schemas/{schema}/tables/{table}/rows/query",
            post(grid::query_table_rows),
        )
        .route(
            "/connections/{id}/schemas/{schema}/tables/{table}/rows/preview",
            post(grid::preview_table_mutations),
        )
        .route(
            "/connections/{id}/schemas/{schema}/tables/{table}/rows/apply",
            post(grid::apply_table_mutations),
        )
        // Stage 3: DDL Diff Engine & ERD
        .route("/ddl/preview", post(ddl::preview_ddl))
        .route("/ddl/apply", post(ddl::apply_ddl))
        .route(
            "/connections/{id}/ddl/preview",
            post(ddl::preview_ddl_for_connection),
        )
        .route(
            "/connections/{id}/ddl/apply",
            post(ddl::apply_ddl_for_connection),
        )
        .route(
            "/connections/{id}/schemas/{schema}/erd",
            get(ddl::get_schema_erd),
        )
        .route("/ws", get(ws::ws_handler))
        .route_layer(middleware::from_fn_with_state(
            state,
            desktop_token_middleware,
        ))
}
