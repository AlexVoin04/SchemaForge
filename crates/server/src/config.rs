use std::net::SocketAddr;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use schemaforge_db_core::{AllowedHosts, DbEngine, DbError, MssqlAuthMode, SslMode};

#[derive(Debug, Clone)]
pub enum ServerMode {
    Web,
    Desktop { desktop_token: String },
}

impl ServerMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            ServerMode::Web => "web",
            ServerMode::Desktop { .. } => "desktop",
        }
    }

    pub fn is_desktop(&self) -> bool {
        matches!(self, ServerMode::Desktop { .. })
    }

    pub fn desktop_token(&self) -> Option<&str> {
        match self {
            ServerMode::Desktop { desktop_token } => Some(desktop_token.as_str()),
            ServerMode::Web => None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct ServerConfig {
    pub bind_addr: SocketAddr,
    pub mode: ServerMode,
    pub allowed_hosts: AllowedHosts,
    pub presets_path: PathBuf,
    pub presets: PresetsConfig,
    pub session_ttl_secs: u64,
    pub cookie_secure: bool,
    pub cors_origins: Vec<String>,
}

impl ServerConfig {
    pub fn from_env() -> Result<Self, DbError> {
        let bind_str = std::env::var("BIND_ADDR").unwrap_or_else(|_| "0.0.0.0:8080".to_string());
        let bind_addr: SocketAddr = bind_str
            .parse()
            .map_err(|e| DbError::InvalidConfig(format!("invalid BIND_ADDR '{bind_str}': {e}")))?;

        let allowed_hosts = AllowedHosts::from_env()?;

        let presets_path = std::env::var("PRESETS_PATH")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from("presets.json"));
        let presets = load_presets(&presets_path)?;

        let session_ttl_secs = std::env::var("SESSION_TTL_SECS")
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .filter(|&v| v > 0)
            .unwrap_or(3600);

        let cookie_secure = std::env::var("COOKIE_SECURE")
            .map(|v| matches!(v.to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
            .unwrap_or(false);

        let cors_origins = std::env::var("CORS_ORIGINS")
            .map(|raw| {
                raw.split(',')
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && *s != "*")
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();

        Ok(Self {
            bind_addr,
            mode: ServerMode::Web,
            allowed_hosts,
            presets_path,
            presets,
            session_ttl_secs,
            cookie_secure,
            cors_origins,
        })
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresetsConfig {
    #[serde(default)]
    pub lock_custom_hosts: bool,
    #[serde(default)]
    pub servers: Vec<PresetServer>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresetServer {
    pub id: String,
    pub name: String,
    pub engine: DbEngine,
    pub host: String,
    pub port: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_database: Option<String>,
    #[serde(default)]
    pub trust_server_certificate: bool,
    #[serde(default)]
    pub ssl_mode: SslMode,
    #[serde(default)]
    pub mssql_auth: MssqlAuthMode,
}

/// Loads `presets.json` from `path`.
/// If the file does not exist, returns an unlocked empty configuration.
/// If the file exists but contains invalid JSON, returns an error so
/// misconfigured deployments fail fast rather than silently disabling locks.
pub fn load_presets(path: &Path) -> Result<PresetsConfig, DbError> {
    if !path.exists() {
        tracing::info!(path = %path.display(), "presets file not found, using empty unlocked defaults");
        return Ok(PresetsConfig::default());
    }

    let raw = std::fs::read_to_string(path).map_err(|e| {
        DbError::InvalidConfig(format!("failed to read presets file '{}': {e}", path.display()))
    })?;

    let parsed: PresetsConfig = serde_json::from_str(&raw).map_err(|e| {
        DbError::InvalidConfig(format!("invalid JSON in presets file '{}': {e}", path.display()))
    })?;

    tracing::info!(
        path = %path.display(),
        lock_custom_hosts = parsed.lock_custom_hosts,
        server_count = parsed.servers.len(),
        "loaded server presets"
    );

    Ok(parsed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_prompt_example_presets_json() {
        let json = r#"{
          "lockCustomHosts": false,
          "servers": [
            { "id": "college-mssql", "name": "Учебный SQL Server", "engine": "mssql", "host": "127.0.0.1", "port": 1433, "trustServerCertificate": true },
            { "id": "college-pg", "name": "Учебный PostgreSQL", "engine": "postgres", "host": "127.0.0.1", "port": 5432, "sslMode": "prefer" }
          ]
        }"#;

        let parsed: PresetsConfig = serde_json::from_str(json).unwrap();
        assert!(!parsed.lock_custom_hosts);
        assert_eq!(parsed.servers.len(), 2);
        assert_eq!(parsed.servers[0].id, "college-mssql");
        assert_eq!(parsed.servers[0].engine, DbEngine::Mssql);
        assert!(parsed.servers[0].trust_server_certificate);
        assert_eq!(parsed.servers[1].id, "college-pg");
        assert_eq!(parsed.servers[1].engine, DbEngine::Postgres);
        assert_eq!(parsed.servers[1].ssl_mode, SslMode::Prefer);
    }

    #[test]
    fn missing_presets_file_returns_unlocked_default() {
        let cfg = load_presets(Path::new("nonexistent_presets_file_xyz.json")).unwrap();
        assert!(!cfg.lock_custom_hosts);
        assert!(cfg.servers.is_empty());
    }
}
