use thiserror::Error;

#[derive(Debug, Error)]
pub enum DbError {
    #[error("Connection failed: {0}")]
    ConnectionFailed(String),

    #[error("Authentication failed: {0}")]
    AuthenticationFailed(String),

    #[error("Permission denied: {0}")]
    PermissionDenied(String),

    #[error("Host is not allowed by ALLOWED_DB_HOSTS policy: {0}")]
    HostNotAllowed(String),

    #[error("Invalid identifier: {0}")]
    InvalidIdentifier(String),

    #[error("Invalid configuration: {0}")]
    InvalidConfig(String),

    #[error("Query failed: {message}")]
    QueryFailed {
        message: String,
        code: Option<String>,
        detail: Option<String>,
        hint: Option<String>,
        position: Option<u32>,
        line: Option<u32>,
        column: Option<u32>,
    },

    #[error("Query was cancelled")]
    QueryCancelled,

    #[error("Operation timed out after {0} ms")]
    Timeout(u64),

    #[error("Unsupported operation: {0}")]
    Unsupported(String),

    #[error("Connection pool error: {0}")]
    PoolError(String),

    #[error("Internal error: {0}")]
    Internal(String),
}

impl DbError {
    pub fn code(&self) -> &'static str {
        match self {
            DbError::ConnectionFailed(_) => "CONNECTION_FAILED",
            DbError::AuthenticationFailed(_) => "AUTHENTICATION_FAILED",
            DbError::PermissionDenied(_) => "PERMISSION_DENIED",
            DbError::HostNotAllowed(_) => "HOST_NOT_ALLOWED",
            DbError::InvalidIdentifier(_) => "INVALID_IDENTIFIER",
            DbError::InvalidConfig(_) => "INVALID_CONFIG",
            DbError::QueryFailed { .. } => "QUERY_FAILED",
            DbError::QueryCancelled => "QUERY_CANCELLED",
            DbError::Timeout(_) => "TIMEOUT",
            DbError::Unsupported(_) => "UNSUPPORTED",
            DbError::PoolError(_) => "POOL_ERROR",
            DbError::Internal(_) => "INTERNAL_ERROR",
        }
    }
}
