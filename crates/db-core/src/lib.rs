pub mod driver;
pub mod drivers;
pub mod error;
pub mod models;
pub mod security;

use std::sync::{Arc, Once};

pub use driver::DatabaseDriver;
pub use drivers::{MssqlDriver, PostgresDriver};
pub use error::DbError;
pub use models::{
    CellValue, ColumnInfo, ColumnMeta, ConnectionConfig, DatabaseInfo, DbEngine, ForeignKeyInfo,
    IndexInfo, MssqlAuthMode, QueryOptions, QueryResult, SchemaInfo, SecretString, ServerInfo,
    SslMode, TableDefinition, TableInfo,
};
pub use security::{quote_identifier, quote_qualified_name, AllowedHosts};

static CRYPTO_INIT: Once = Once::new();

/// Returns the `ring`-backed `rustls` crypto provider.
/// Allowed deprecated warning because we intentionally avoid `aws-lc-rs`
/// (CMake/NASM C dependency) for clean cross-platform pure-Rust builds.
#[allow(deprecated)]
pub(crate) fn ring_crypto_provider() -> rustls::crypto::CryptoProvider {
    rustls::crypto::ring::default_provider()
}

/// Ensures the process-wide `rustls` crypto provider (`ring`) is installed once.
pub fn ensure_crypto_provider() {
    CRYPTO_INIT.call_once(|| {
        let _ = ring_crypto_provider().install_default();
    });
}

/// Validates target host against `allowed_hosts` (including DNS checks when applicable)
/// and instantiates the corresponding pure-Rust database driver.
pub async fn create_driver(
    config: ConnectionConfig,
    allowed_hosts: &AllowedHosts,
) -> Result<Arc<dyn DatabaseDriver>, DbError> {
    allowed_hosts
        .validate_host_and_dns(&config.host, config.port)
        .await?;

    match config.engine {
        DbEngine::Postgres => Ok(Arc::new(PostgresDriver::new(config)?)),
        DbEngine::Mssql => Ok(Arc::new(MssqlDriver::new(config).await?)),
    }
}
