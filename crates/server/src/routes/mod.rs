pub mod connections;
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
        .route("/connections/test", post(connections::test_connection))
        .route(
            "/connections",
            get(connections::list_connections).post(connections::create_connection),
        )
        .route("/connections/{id}", delete(connections::delete_connection))
        .route("/connections/{id}/query", post(connections::execute_query))
        .route("/connections/{id}/cancel", post(connections::cancel_query))
        .route("/ws", get(ws::ws_handler))
        .route_layer(middleware::from_fn_with_state(
            state,
            desktop_token_middleware,
        ))
}
