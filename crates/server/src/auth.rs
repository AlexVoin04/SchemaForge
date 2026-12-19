use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::header::{AUTHORIZATION, COOKIE};
use axum::http::HeaderMap;
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

use crate::config::ServerMode;
use crate::error::ApiError;
use crate::session::constant_time_eq;
use crate::AppState;

pub const SESSION_COOKIE_NAME: &str = "sf_session";
pub const DESKTOP_TOKEN_HEADER: &str = "x-schemaforge-token";

/// Extracts the caller's session token from `Authorization: Bearer <token>` first,
/// falling back to the `HttpOnly` `sf_session` cookie.
pub fn extract_session_token(headers: &HeaderMap) -> Option<String> {
    if let Some(auth_val) = headers.get(AUTHORIZATION).and_then(|v| v.to_str().ok()) {
        if let Some(token) = auth_val.strip_prefix("Bearer ").map(str::trim) {
            if !token.is_empty() {
                return Some(token.to_string());
            }
        }
    }

    for cookie_header in headers.get_all(COOKIE) {
        if let Ok(raw) = cookie_header.to_str() {
            for part in raw.split(';') {
                let trimmed = part.trim();
                if let Some(value) = trimmed.strip_prefix(&format!("{SESSION_COOKIE_NAME}=")) {
                    if !value.is_empty() {
                        return Some(value.to_string());
                    }
                }
            }
        }
    }

    None
}

pub fn build_session_cookie(token: String, secure: bool, ttl_secs: u64) -> String {
    let secure_attr = if secure { "; Secure" } else { "" };
    format!(
        "{SESSION_COOKIE_NAME}={token}; HttpOnly; SameSite=Lax; Path=/; Max-Age={ttl_secs}{secure_attr}"
    )
}

pub fn build_logout_cookie(secure: bool) -> String {
    let secure_attr = if secure { "; Secure" } else { "" };
    format!("{SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0{secure_attr}")
}

/// In Desktop mode, verifies that every `/api/*` request (except `/api/health`)
/// presents the ephemeral `X-SchemaForge-Token` generated at app launch.
pub async fn desktop_token_middleware(
    State(state): State<AppState>,
    req: Request<Body>,
    next: Next,
) -> Response {
    if let ServerMode::Desktop { desktop_token } = &state.config.mode {
        // Inside `.nest("/api", ...)`, Axum strips the `/api` prefix so the path is `/health`.
        let path = req.uri().path();
        if path != "/health" && path != "/api/health" {
            let provided = req
                .headers()
                .get(DESKTOP_TOKEN_HEADER)
                .and_then(|v| v.to_str().ok());

            let valid = provided
                .map(|p| constant_time_eq(p.as_bytes(), desktop_token.as_bytes()))
                .unwrap_or(false);

            if !valid {
                return ApiError::unauthorized("Missing or invalid desktop launch token")
                    .into_response();
            }
        }
    }

    next.run(req).await
}
