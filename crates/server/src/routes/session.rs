use axum::extract::State;
use axum::http::header::SET_COOKIE;
use axum::http::{HeaderMap, HeaderValue};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Serialize;

use crate::auth::{build_logout_cookie, extract_session_token};
use crate::session::SessionSnapshot;
use crate::AppState;

pub async fn get_session(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Json<SessionSnapshot> {
    let token = extract_session_token(&headers);
    let snapshot = state.sessions.get_snapshot(token.as_deref()).await;
    Json(snapshot)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LogoutResponse {
    ok: bool,
    closed_connections: usize,
}

pub async fn logout_session(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Response {
    let closed_connections = if let Some(token) = extract_session_token(&headers) {
        state.uploads.remove_for_session(&token).await;
        state.sessions.destroy_session(&token).await
    } else {
        0
    };

    let mut resp = Json(LogoutResponse {
        ok: true,
        closed_connections,
    })
    .into_response();

    if !state.config.mode.is_desktop() {
        let cookie = build_logout_cookie(state.config.cookie_secure);
        if let Ok(val) = HeaderValue::from_str(&cookie.to_string()) {
            resp.headers_mut().append(SET_COOKIE, val);
        }
    }

    resp
}
