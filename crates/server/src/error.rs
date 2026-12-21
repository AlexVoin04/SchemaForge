use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Serialize;
use schemaforge_db_core::DbError;

#[derive(Debug, Serialize)]
struct ErrorEnvelope {
    error: ErrorBody,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ErrorBody {
    code: String,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    details: Option<Box<ErrorDetails>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ErrorDetails {
    #[serde(skip_serializing_if = "Option::is_none")]
    db_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    position: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    line: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    column: Option<u32>,
}

#[derive(Debug)]
pub struct ApiError {
    status: StatusCode,
    code: String,
    message: String,
    details: Option<Box<ErrorDetails>>,
}

impl ApiError {
    pub fn new(status: StatusCode, code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            status,
            code: code.into(),
            message: message.into(),
            details: None,
        }
    }

    pub fn bad_request(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, "BAD_REQUEST", message)
    }

    pub fn unauthorized(message: impl Into<String>) -> Self {
        Self::new(StatusCode::UNAUTHORIZED, "UNAUTHORIZED", message)
    }

    pub fn forbidden(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self::new(StatusCode::FORBIDDEN, code, message)
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new(StatusCode::NOT_FOUND, "NOT_FOUND", message)
    }

    /// Maps `DbError` from administrative endpoints so database-level permission
    /// failures consistently return HTTP `403 Forbidden` with a clear message.
    pub fn from_admin_db_error(err: DbError) -> Self {
        match err {
            DbError::PermissionDenied(msg) => Self::forbidden("PERMISSION_DENIED", msg),
            DbError::QueryFailed {
                message,
                code,
                detail,
                hint,
                position,
                line,
                column,
            } => {
                let is_perm_code = matches!(
                    code.as_deref(),
                    Some(
                        "42501"
                            | "229"
                            | "230"
                            | "262"
                            | "297"
                            | "300"
                            | "916"
                            | "3701"
                            | "5011"
                            | "15151"
                            | "15247"
                    )
                );
                let lower = message.to_ascii_lowercase();
                let is_perm_msg = lower.contains("permission")
                    || lower.contains("must be owner")
                    || lower.contains("must be superuser")
                    || lower.contains("not able to access")
                    || lower.contains("insufficient privilege")
                    || lower.contains("access is denied");

                if is_perm_code || is_perm_msg {
                    Self {
                        status: StatusCode::FORBIDDEN,
                        code: "PERMISSION_DENIED".to_string(),
                        message,
                        details: Some(Box::new(ErrorDetails {
                            db_code: code,
                            detail,
                            hint,
                            position,
                            line,
                            column,
                        })),
                    }
                } else {
                    Self {
                        status: StatusCode::BAD_REQUEST,
                        code: "QUERY_FAILED".to_string(),
                        message,
                        details: Some(Box::new(ErrorDetails {
                            db_code: code,
                            detail,
                            hint,
                            position,
                            line,
                            column,
                        })),
                    }
                }
            }
            other => Self::from(other),
        }
    }
}

impl From<DbError> for ApiError {
    fn from(err: DbError) -> Self {
        match err {
            DbError::HostNotAllowed(host) => Self::new(
                StatusCode::FORBIDDEN,
                "HOST_NOT_ALLOWED",
                format!("Host '{host}' is not permitted by ALLOWED_DB_HOSTS policy"),
            ),
            DbError::AuthenticationFailed(msg) => {
                Self::new(StatusCode::UNAUTHORIZED, "AUTHENTICATION_FAILED", msg)
            }
            DbError::PermissionDenied(msg) => {
                Self::new(StatusCode::FORBIDDEN, "PERMISSION_DENIED", msg)
            }
            DbError::InvalidConfig(msg) => {
                Self::new(StatusCode::BAD_REQUEST, "INVALID_CONFIG", msg)
            }
            DbError::InvalidIdentifier(msg) => {
                Self::new(StatusCode::BAD_REQUEST, "INVALID_IDENTIFIER", msg)
            }
            DbError::QueryCancelled => {
                Self::new(StatusCode::CONFLICT, "QUERY_CANCELLED", "Query was cancelled")
            }
            DbError::Timeout(ms) => Self::new(
                StatusCode::GATEWAY_TIMEOUT,
                "TIMEOUT",
                format!("Operation timed out after {ms} ms"),
            ),
            DbError::QueryFailed {
                message,
                code,
                detail,
                hint,
                position,
                line,
                column,
            } => Self {
                status: StatusCode::BAD_REQUEST,
                code: "QUERY_FAILED".to_string(),
                message,
                details: Some(Box::new(ErrorDetails {
                    db_code: code,
                    detail,
                    hint,
                    position,
                    line,
                    column,
                })),
            },
            DbError::ConnectionFailed(msg) => {
                Self::new(StatusCode::BAD_GATEWAY, "CONNECTION_FAILED", msg)
            }
            DbError::PoolError(msg) => {
                Self::new(StatusCode::SERVICE_UNAVAILABLE, "POOL_ERROR", msg)
            }
            DbError::Unsupported(msg) => {
                Self::new(StatusCode::NOT_IMPLEMENTED, "UNSUPPORTED", msg)
            }
            DbError::Internal(msg) => {
                Self::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR", msg)
            }
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let body = ErrorEnvelope {
            error: ErrorBody {
                code: self.code,
                message: self.message,
                details: self.details,
            },
        };
        (self.status, Json(body)).into_response()
    }
}
