use std::collections::HashSet;
use std::io::Write;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};

use schemaforge_db_core::{
    AllowedHosts, DbEngine, DbError, MssqlAuthMode, PgAutoRevokePolicy, SslMode,
};
use serde::{Deserialize, Serialize};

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
    pub presets_store: Option<PresetsStore>,
    pub session_ttl_secs: u64,
    pub cookie_secure: bool,
    pub cors_origins: Vec<String>,
    pub pg_auto_revoke_public_connect: PgAutoRevokePolicy,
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
        let presets_store = PresetsStore::for_web(presets.clone());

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

        let pg_auto_revoke_public_connect = match std::env::var("PG_AUTO_REVOKE_PUBLIC_CONNECT") {
            Ok(raw) => match PgAutoRevokePolicy::try_parse(&raw) {
                Some(policy) => policy,
                None => {
                    tracing::warn!(
                        value = %raw,
                        fallback = "all",
                        "invalid PG_AUTO_REVOKE_PUBLIC_CONNECT value; falling back safely to 'all'"
                    );
                    PgAutoRevokePolicy::All
                }
            },
            Err(_) => PgAutoRevokePolicy::All,
        };

        Ok(Self {
            bind_addr,
            mode: ServerMode::Web,
            allowed_hosts,
            presets_path,
            presets,
            presets_store: Some(presets_store),
            session_ttl_secs,
            cookie_secure,
            cors_origins,
            pg_auto_revoke_public_connect,
        })
    }

    pub fn build_presets_store(&self) -> PresetsStore {
        if let Some(store) = &self.presets_store {
            return store.clone();
        }
        if self.mode.is_desktop() {
            PresetsStore::for_desktop_single_file(self.presets_path.clone(), self.presets.clone())
        } else {
            PresetsStore::for_web(self.presets.clone())
        }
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

/// Server preset stored in `presets.json` / `user-presets.json`.
/// Passwords are NEVER accepted, stored, or serialized here.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PresetServer {
    pub id: String,
    pub name: String,
    pub engine: DbEngine,
    pub host: String,
    pub port: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_database: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_username: Option<String>,
    #[serde(default)]
    pub trust_server_certificate: bool,
    #[serde(default)]
    pub ssl_mode: SslMode,
    #[serde(default)]
    pub mssql_auth: MssqlAuthMode,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PresetSource {
    System,
    User,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PresetServerView {
    #[serde(flatten)]
    pub server: PresetServer,
    pub editable: bool,
    pub source: PresetSource,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum ImportPresetsMode {
    #[default]
    Merge,
    Replace,
}

#[derive(Debug, Clone)]
pub struct NormalizedPresetInput {
    pub id: Option<String>,
    pub name: String,
    pub engine: DbEngine,
    pub host: String,
    pub port: u16,
    pub default_database: Option<String>,
    pub default_username: Option<String>,
    pub trust_server_certificate: bool,
    pub ssl_mode: SslMode,
    pub mssql_auth: MssqlAuthMode,
}

#[derive(Debug, Clone)]
pub struct ImportPresetsOutcome {
    pub added: usize,
    pub updated: usize,
    pub skipped: usize,
}

#[derive(Debug)]
pub enum PresetStoreError {
    NotWritable(String),
    NotFound(String),
    SystemPresetImmutable(String),
    InvalidInput(String),
    Io(DbError),
}

#[derive(Debug, Clone)]
pub struct PresetsStore {
    pub system_presets: PresetsConfig,
    pub user_presets: PresetsConfig,
    pub writable_path: Option<PathBuf>,
    pub single_file_mode: bool,
}

impl PresetsStore {
    pub fn for_web(presets: PresetsConfig) -> Self {
        Self {
            system_presets: presets,
            user_presets: PresetsConfig::default(),
            writable_path: None,
            single_file_mode: false,
        }
    }

    pub fn for_desktop_single_file(writable_path: PathBuf, presets: PresetsConfig) -> Self {
        Self {
            system_presets: PresetsConfig::default(),
            user_presets: presets,
            writable_path: Some(writable_path),
            single_file_mode: true,
        }
    }

    /// Resolves presets storage for Desktop mode:
    /// - If `PRESETS_PATH` is explicitly set and differs from `<exe_dir>/presets.json`,
    ///   it is treated as read-only system config (`source: "system", editable: false`),
    ///   and user edits are persisted to `user_fallback_path`.
    /// - Otherwise, if `<exe_dir>/presets.json` (and its directory) is writable,
    ///   single-file mode is used and `<exe_dir>/presets.json` is auto-created on first write.
    /// - If `<exe_dir>` or `<exe_dir>/presets.json` is read-only, `<exe_dir>/presets.json`
    ///   is treated as read-only system config and user edits fall back to `user_fallback_path`.
    pub fn resolve_for_desktop(
        exe_presets_path: PathBuf,
        env_presets_path: Option<PathBuf>,
        user_fallback_path: PathBuf,
    ) -> Self {
        let env_is_separate = env_presets_path
            .as_ref()
            .is_some_and(|env_p| !paths_refer_to_same_file(env_p, &exe_presets_path));

        if env_is_separate {
            let system_path = env_presets_path.expect("checked above");
            let system_presets = load_presets_or_empty(&system_path);
            let user_presets = load_presets_or_empty(&user_fallback_path);
            tracing::info!(
                system_path = %system_path.display(),
                user_path = %user_fallback_path.display(),
                "desktop presets initialized in split mode (PRESETS_PATH)"
            );
            return Self {
                system_presets,
                user_presets,
                writable_path: Some(user_fallback_path),
                single_file_mode: false,
            };
        }

        if is_path_writable(&exe_presets_path) {
            let user_presets = load_presets_or_empty(&exe_presets_path);
            tracing::info!(
                presets_path = %exe_presets_path.display(),
                "desktop presets initialized in writable single-file mode"
            );
            Self {
                system_presets: PresetsConfig::default(),
                user_presets,
                writable_path: Some(exe_presets_path),
                single_file_mode: true,
            }
        } else {
            let system_presets = load_presets_or_empty(&exe_presets_path);
            let user_presets = load_presets_or_empty(&user_fallback_path);
            tracing::info!(
                system_path = %exe_presets_path.display(),
                user_path = %user_fallback_path.display(),
                "desktop presets directory/file is read-only; using split fallback mode"
            );
            Self {
                system_presets,
                user_presets,
                writable_path: Some(user_fallback_path),
                single_file_mode: false,
            }
        }
    }

    pub fn lock_custom_hosts(&self) -> bool {
        self.system_presets.lock_custom_hosts || self.user_presets.lock_custom_hosts
    }

    pub fn can_manage(&self, is_desktop: bool) -> bool {
        is_desktop && !self.lock_custom_hosts() && self.writable_path.is_some()
    }

    pub fn presets_file_path(&self, is_desktop: bool) -> Option<String> {
        if is_desktop {
            self.writable_path
                .as_ref()
                .map(|p| p.display().to_string())
        } else {
            None
        }
    }

    /// Returns the merged effective `PresetsConfig` used when resolving connections.
    /// If `system_presets.lock_custom_hosts` is true, user presets cannot extend or bypass
    /// the administrator-locked list.
    pub fn effective_config(&self) -> PresetsConfig {
        if self.system_presets.lock_custom_hosts {
            return self.system_presets.clone();
        }

        let mut servers = Vec::with_capacity(
            self.system_presets.servers.len() + self.user_presets.servers.len(),
        );
        let mut seen = HashSet::new();

        for s in &self.system_presets.servers {
            if seen.insert(s.id.clone()) {
                servers.push(s.clone());
            }
        }
        for s in &self.user_presets.servers {
            if seen.insert(s.id.clone()) {
                servers.push(s.clone());
            }
        }

        PresetsConfig {
            lock_custom_hosts: self.user_presets.lock_custom_hosts,
            servers,
        }
    }

    pub fn views(&self, is_desktop: bool) -> Vec<PresetServerView> {
        let locked = self.lock_custom_hosts();
        if self.system_presets.lock_custom_hosts {
            return self
                .system_presets
                .servers
                .iter()
                .cloned()
                .map(|server| PresetServerView {
                    server,
                    editable: false,
                    source: PresetSource::System,
                })
                .collect();
        }

        let mut out = Vec::with_capacity(
            self.system_presets.servers.len() + self.user_presets.servers.len(),
        );
        let mut seen = HashSet::new();

        for s in &self.system_presets.servers {
            if seen.insert(s.id.clone()) {
                out.push(PresetServerView {
                    server: s.clone(),
                    editable: false,
                    source: PresetSource::System,
                });
            }
        }

        let user_editable = is_desktop && !locked && self.writable_path.is_some();
        for s in &self.user_presets.servers {
            if seen.insert(s.id.clone()) {
                out.push(PresetServerView {
                    server: s.clone(),
                    editable: user_editable,
                    source: PresetSource::User,
                });
            }
        }

        out
    }

    fn all_taken_ids(&self) -> HashSet<String> {
        self.system_presets
            .servers
            .iter()
            .chain(self.user_presets.servers.iter())
            .map(|s| s.id.clone())
            .collect()
    }

    fn system_ids(&self) -> HashSet<String> {
        self.system_presets
            .servers
            .iter()
            .map(|s| s.id.clone())
            .collect()
    }

    pub fn add_server(
        &mut self,
        input: NormalizedPresetInput,
    ) -> Result<PresetServerView, PresetStoreError> {
        let writable_path = self.writable_path.clone().ok_or_else(|| {
            PresetStoreError::NotWritable("No writable presets file configured".to_string())
        })?;

        let taken = self.all_taken_ids();
        let id = ensure_unique_preset_id(
            input.id.as_deref(),
            &input.name,
            input.engine,
            &input.host,
            &taken,
        );

        let server = PresetServer {
            id,
            name: input.name,
            engine: input.engine,
            host: input.host,
            port: input.port,
            default_database: input.default_database,
            default_username: input.default_username,
            trust_server_certificate: input.trust_server_certificate,
            ssl_mode: input.ssl_mode,
            mssql_auth: input.mssql_auth,
        };

        let mut next = self.user_presets.clone();
        next.servers.push(server.clone());
        atomic_write_presets(&writable_path, &next).map_err(PresetStoreError::Io)?;
        self.user_presets = next;

        Ok(PresetServerView {
            server,
            editable: true,
            source: PresetSource::User,
        })
    }

    pub fn update_server(
        &mut self,
        id: &str,
        input: NormalizedPresetInput,
    ) -> Result<PresetServerView, PresetStoreError> {
        let writable_path = self.writable_path.clone().ok_or_else(|| {
            PresetStoreError::NotWritable("No writable presets file configured".to_string())
        })?;

        if self.system_presets.servers.iter().any(|s| s.id == id) {
            return Err(PresetStoreError::SystemPresetImmutable(format!(
                "Server preset '{id}' is defined by read-only system configuration and cannot be modified"
            )));
        }

        let mut next = self.user_presets.clone();
        let existing = next
            .servers
            .iter_mut()
            .find(|s| s.id == id)
            .ok_or_else(|| PresetStoreError::NotFound(format!("Server preset '{id}' not found")))?;

        existing.name = input.name;
        existing.engine = input.engine;
        existing.host = input.host;
        existing.port = input.port;
        existing.default_database = input.default_database;
        existing.default_username = input.default_username;
        existing.trust_server_certificate = input.trust_server_certificate;
        existing.ssl_mode = input.ssl_mode;
        existing.mssql_auth = input.mssql_auth;

        let updated = existing.clone();
        atomic_write_presets(&writable_path, &next).map_err(PresetStoreError::Io)?;
        self.user_presets = next;

        Ok(PresetServerView {
            server: updated,
            editable: true,
            source: PresetSource::User,
        })
    }

    pub fn delete_server(&mut self, id: &str) -> Result<(), PresetStoreError> {
        let writable_path = self.writable_path.clone().ok_or_else(|| {
            PresetStoreError::NotWritable("No writable presets file configured".to_string())
        })?;

        if self.system_presets.servers.iter().any(|s| s.id == id) {
            return Err(PresetStoreError::SystemPresetImmutable(format!(
                "Server preset '{id}' is defined by read-only system configuration and cannot be deleted"
            )));
        }

        let mut next = self.user_presets.clone();
        let before = next.servers.len();
        next.servers.retain(|s| s.id != id);
        if next.servers.len() == before {
            return Err(PresetStoreError::NotFound(format!(
                "Server preset '{id}' not found"
            )));
        }

        atomic_write_presets(&writable_path, &next).map_err(PresetStoreError::Io)?;
        self.user_presets = next;
        Ok(())
    }

    pub fn import_servers(
        &mut self,
        inputs: Vec<NormalizedPresetInput>,
        mode: ImportPresetsMode,
    ) -> Result<ImportPresetsOutcome, PresetStoreError> {
        let writable_path = self.writable_path.clone().ok_or_else(|| {
            PresetStoreError::NotWritable("No writable presets file configured".to_string())
        })?;

        let system_ids = self.system_ids();
        let mut next = self.user_presets.clone();
        let mut added = 0usize;
        let mut updated = 0usize;
        let mut skipped = 0usize;

        match mode {
            ImportPresetsMode::Replace => {
                next.servers.clear();
                let mut taken = system_ids.clone();
                for input in inputs {
                    if let Some(ref raw_id) = input.id {
                        let slug = slugify_preset_id(raw_id);
                        if !slug.is_empty() && system_ids.contains(&slug) {
                            skipped += 1;
                            continue;
                        }
                    }

                    let id = ensure_unique_preset_id(
                        input.id.as_deref(),
                        &input.name,
                        input.engine,
                        &input.host,
                        &taken,
                    );
                    taken.insert(id.clone());
                    next.servers.push(PresetServer {
                        id,
                        name: input.name,
                        engine: input.engine,
                        host: input.host,
                        port: input.port,
                        default_database: input.default_database,
                        default_username: input.default_username,
                        trust_server_certificate: input.trust_server_certificate,
                        ssl_mode: input.ssl_mode,
                        mssql_auth: input.mssql_auth,
                    });
                    added += 1;
                }
            }
            ImportPresetsMode::Merge => {
                let mut taken: HashSet<String> = system_ids
                    .iter()
                    .cloned()
                    .chain(next.servers.iter().map(|s| s.id.clone()))
                    .collect();

                for input in inputs {
                    let candidate_id = input
                        .id
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(slugify_preset_id)
                        .filter(|s| !s.is_empty());

                    if let Some(ref cid) = candidate_id {
                        if system_ids.contains(cid) {
                            skipped += 1;
                            continue;
                        }
                        if let Some(existing) = next.servers.iter_mut().find(|s| s.id == *cid) {
                            existing.name = input.name;
                            existing.engine = input.engine;
                            existing.host = input.host;
                            existing.port = input.port;
                            existing.default_database = input.default_database;
                            existing.default_username = input.default_username;
                            existing.trust_server_certificate = input.trust_server_certificate;
                            existing.ssl_mode = input.ssl_mode;
                            existing.mssql_auth = input.mssql_auth;
                            updated += 1;
                            continue;
                        }
                    }

                    let id = ensure_unique_preset_id(
                        candidate_id.as_deref(),
                        &input.name,
                        input.engine,
                        &input.host,
                        &taken,
                    );
                    taken.insert(id.clone());
                    next.servers.push(PresetServer {
                        id,
                        name: input.name,
                        engine: input.engine,
                        host: input.host,
                        port: input.port,
                        default_database: input.default_database,
                        default_username: input.default_username,
                        trust_server_certificate: input.trust_server_certificate,
                        ssl_mode: input.ssl_mode,
                        mssql_auth: input.mssql_auth,
                    });
                    added += 1;
                }
            }
        }

        atomic_write_presets(&writable_path, &next).map_err(PresetStoreError::Io)?;
        self.user_presets = next;

        Ok(ImportPresetsOutcome {
            added,
            updated,
            skipped,
        })
    }
}

/// Returns the per-user fallback presets path:
/// - Windows: `%LOCALAPPDATA%\SchemaForge\user-presets.json`
/// - macOS/Linux: `$XDG_CONFIG_HOME/SchemaForge/user-presets.json` or `$HOME/.config/SchemaForge/user-presets.json`
pub fn default_user_presets_path() -> PathBuf {
    #[cfg(windows)]
    {
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            if !local.is_empty() {
                return PathBuf::from(local)
                    .join("SchemaForge")
                    .join("user-presets.json");
            }
        }
        if let Some(app_data) = std::env::var_os("APPDATA") {
            if !app_data.is_empty() {
                return PathBuf::from(app_data)
                    .join("SchemaForge")
                    .join("user-presets.json");
            }
        }
        if let Some(profile) = std::env::var_os("USERPROFILE") {
            if !profile.is_empty() {
                return PathBuf::from(profile)
                    .join("AppData")
                    .join("Local")
                    .join("SchemaForge")
                    .join("user-presets.json");
            }
        }
        PathBuf::from("user-presets.json")
    }

    #[cfg(not(windows))]
    {
        if let Some(xdg) = std::env::var_os("XDG_CONFIG_HOME") {
            if !xdg.is_empty() {
                return PathBuf::from(xdg)
                    .join("SchemaForge")
                    .join("user-presets.json");
            }
        }
        if let Some(home) = std::env::var_os("HOME") {
            if !home.is_empty() {
                return PathBuf::from(home)
                    .join(".config")
                    .join("SchemaForge")
                    .join("user-presets.json");
            }
        }
        PathBuf::from("user-presets.json")
    }
}

fn paths_refer_to_same_file(a: &Path, b: &Path) -> bool {
    if a == b {
        return true;
    }
    if let (Ok(ca), Ok(cb)) = (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        return ca == cb;
    }
    let a_norm = normalize_parent_and_name(a);
    let b_norm = normalize_parent_and_name(b);
    match (a_norm, b_norm) {
        (Some((pa, na)), Some((pb, nb))) => {
            #[cfg(windows)]
            {
                pa.to_string_lossy().eq_ignore_ascii_case(&pb.to_string_lossy())
                    && na.to_string_lossy().eq_ignore_ascii_case(&nb.to_string_lossy())
            }
            #[cfg(not(windows))]
            {
                pa == pb && na == nb
            }
        }
        _ => false,
    }
}

fn normalize_parent_and_name(path: &Path) -> Option<(PathBuf, std::ffi::OsString)> {
    let name = path.file_name()?.to_os_string();
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let canon_parent = std::fs::canonicalize(parent).unwrap_or_else(|_| parent.to_path_buf());
    Some((canon_parent, name))
}

/// Checks whether `file_path` and its parent directory are writable by creating
/// and immediately removing a temporary probe file.
pub fn is_path_writable(file_path: &Path) -> bool {
    if file_path.exists() {
        let Ok(meta) = std::fs::metadata(file_path) else {
            return false;
        };
        if meta.is_dir() || meta.permissions().readonly() {
            return false;
        }
        if std::fs::OpenOptions::new()
            .append(true)
            .open(file_path)
            .is_err()
        {
            return false;
        }
    }

    let parent = file_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));

    // Find the nearest existing directory to probe write access without creating directories eagerly.
    let mut probe_dir = parent;
    while !probe_dir.exists() {
        match probe_dir.parent() {
            Some(p) if !p.as_os_str().is_empty() => probe_dir = p,
            _ => return false,
        }
    }

    let probe_path = probe_dir.join(format!(".schemaforge-probe-{}.tmp", uuid::Uuid::new_v4()));
    match std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe_path)
    {
        Ok(file) => {
            drop(file);
            let _ = std::fs::remove_file(&probe_path);
            true
        }
        Err(_) => false,
    }
}

/// Atomically writes `PresetsConfig` to `path` via `<tmp> -> sync_all() -> rename`.
pub fn atomic_write_presets(path: &Path, config: &PresetsConfig) -> Result<(), DbError> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));

    std::fs::create_dir_all(parent).map_err(|e| {
        DbError::Internal(format!(
            "failed to create presets directory '{}': {e}",
            parent.display()
        ))
    })?;

    let mut json = serde_json::to_string_pretty(config)
        .map_err(|e| DbError::Internal(format!("failed to serialize presets JSON: {e}")))?;
    json.push('\n');

    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("presets.json");
    let tmp_path = parent.join(format!(".{file_name}.{}.tmp", uuid::Uuid::new_v4()));

    {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)
            .map_err(|e| {
                DbError::Internal(format!(
                    "failed to create temporary presets file '{}': {e}",
                    tmp_path.display()
                ))
            })?;

        if let Err(e) = file.write_all(json.as_bytes()).and_then(|_| file.sync_all()) {
            drop(file);
            let _ = std::fs::remove_file(&tmp_path);
            return Err(DbError::Internal(format!(
                "failed to write temporary presets file '{}': {e}",
                tmp_path.display()
            )));
        }
    }

    if let Err(e) = std::fs::rename(&tmp_path, path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(DbError::Internal(format!(
            "failed to replace presets file '{}': {e}",
            path.display()
        )));
    }

    Ok(())
}

pub fn slugify_preset_id(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut prev_dash = false;
    for ch in raw.trim().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if (ch == '-' || ch == '_' || ch == '.' || ch.is_whitespace())
            && !prev_dash
            && !out.is_empty()
        {
            out.push('-');
            prev_dash = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    if out.len() > 64 {
        out.truncate(64);
        while out.ends_with('-') {
            out.pop();
        }
    }
    out
}

pub fn ensure_unique_preset_id(
    desired: Option<&str>,
    name: &str,
    engine: DbEngine,
    host: &str,
    taken: &HashSet<String>,
) -> String {
    let base = desired
        .map(slugify_preset_id)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            let from_name = slugify_preset_id(name);
            if !from_name.is_empty() {
                Some(from_name)
            } else {
                None
            }
        })
        .unwrap_or_else(|| {
            let from_host = slugify_preset_id(&format!("{}-{host}", engine.as_str()));
            if !from_host.is_empty() {
                from_host
            } else {
                format!("{}-server", engine.as_str())
            }
        });

    if !taken.contains(&base) {
        return base;
    }

    let mut suffix = 2usize;
    loop {
        let candidate = format!("{base}-{suffix}");
        if !taken.contains(&candidate) {
            return candidate;
        }
        suffix += 1;
    }
}

/// Validates and normalizes an untrusted JSON object into a `NormalizedPresetInput`.
/// Deliberately extracts ONLY the permitted fields and discards unknown fields (such as `password`).
pub fn validate_preset_value(value: &serde_json::Value) -> Result<NormalizedPresetInput, String> {
    let obj = value
        .as_object()
        .ok_or_else(|| "Server preset entry must be a JSON object".to_string())?;

    let id = obj
        .get("id")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let name = obj
        .get("name")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Server preset 'name' is required and must be a non-empty string".to_string())?;
    if name.chars().count() > 120 {
        return Err("Server preset 'name' must be at most 120 characters".to_string());
    }

    let engine_val = obj
        .get("engine")
        .ok_or_else(|| "Server preset 'engine' is required ('postgres' or 'mssql')".to_string())?;
    let engine: DbEngine = serde_json::from_value(engine_val.clone())
        .map_err(|_| "Server preset 'engine' must be 'postgres' or 'mssql'".to_string())?;

    let host = obj
        .get("host")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Server preset 'host' is required and must be a non-empty string".to_string())?;
    if host.len() > 255 || host.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("Server preset 'host' contains invalid characters or exceeds 255 bytes".to_string());
    }

    let port_raw = obj
        .get("port")
        .and_then(|v| v.as_i64())
        .ok_or_else(|| "Server preset 'port' is required and must be an integer (1..=65535)".to_string())?;
    if !(1..=65535).contains(&port_raw) {
        return Err(format!(
            "Server preset 'port' must be in range 1..=65535 (got {port_raw})"
        ));
    }
    let port = port_raw as u16;

    let default_database = match obj.get("defaultDatabase") {
        None | Some(serde_json::Value::Null) => None,
        Some(serde_json::Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else if trimmed.len() > 255 {
                return Err("Server preset 'defaultDatabase' exceeds 255 bytes".to_string());
            } else {
                Some(trimmed.to_string())
            }
        }
        _ => return Err("Server preset 'defaultDatabase' must be a string".to_string()),
    };

    let default_username = match obj.get("defaultUsername") {
        None | Some(serde_json::Value::Null) => None,
        Some(serde_json::Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else if trimmed.len() > 255 {
                return Err("Server preset 'defaultUsername' exceeds 255 bytes".to_string());
            } else {
                Some(trimmed.to_string())
            }
        }
        _ => return Err("Server preset 'defaultUsername' must be a string".to_string()),
    };

    let trust_server_certificate = match obj.get("trustServerCertificate") {
        None | Some(serde_json::Value::Null) => false,
        Some(serde_json::Value::Bool(b)) => *b,
        _ => return Err("Server preset 'trustServerCertificate' must be a boolean".to_string()),
    };

    let ssl_mode = match obj.get("sslMode") {
        None | Some(serde_json::Value::Null) => SslMode::default(),
        Some(v) => serde_json::from_value::<SslMode>(v.clone())
            .map_err(|_| "Server preset 'sslMode' has an invalid value".to_string())?,
    };

    let mssql_auth = match obj.get("mssqlAuth") {
        None | Some(serde_json::Value::Null) => MssqlAuthMode::default(),
        Some(v) => serde_json::from_value::<MssqlAuthMode>(v.clone())
            .map_err(|_| "Server preset 'mssqlAuth' has an invalid value".to_string())?,
    };

    Ok(NormalizedPresetInput {
        id,
        name: name.to_string(),
        engine,
        host: host.to_string(),
        port,
        default_database,
        default_username,
        trust_server_certificate,
        ssl_mode,
        mssql_auth,
    })
}

fn load_presets_or_empty(path: &Path) -> PresetsConfig {
    match load_presets(path) {
        Ok(p) => p,
        Err(e) => {
            tracing::error!(
                path = %path.display(),
                error = %e,
                "failed to load presets file; falling back to empty unlocked defaults"
            );
            PresetsConfig::default()
        }
    }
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
            { "id": "college-mssql", "name": "Учебный SQL Server", "engine": "mssql", "host": "127.0.0.1", "port": 1433, "defaultUsername": "24.101-01", "trustServerCertificate": true },
            { "id": "college-pg", "name": "Учебный PostgreSQL", "engine": "postgres", "host": "127.0.0.1", "port": 5432, "sslMode": "prefer" }
          ]
        }"#;

        let parsed: PresetsConfig = serde_json::from_str(json).unwrap();
        assert!(!parsed.lock_custom_hosts);
        assert_eq!(parsed.servers.len(), 2);
        assert_eq!(parsed.servers[0].id, "college-mssql");
        assert_eq!(parsed.servers[0].engine, DbEngine::Mssql);
        assert_eq!(
            parsed.servers[0].default_username.as_deref(),
            Some("24.101-01")
        );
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

    #[test]
    fn validate_preset_value_strips_password_and_validates_fields() {
        let raw = serde_json::json!({
            "name": "Lab PG",
            "engine": "postgres",
            "host": "10.0.0.5",
            "port": 5432,
            "defaultDatabase": "college",
            "defaultUsername": "student1",
            "password": "super-secret-password",
            "extraField": true
        });
        let normalized = validate_preset_value(&raw).unwrap();
        assert_eq!(normalized.name, "Lab PG");
        assert_eq!(normalized.default_username.as_deref(), Some("student1"));

        let bad_port = serde_json::json!({
            "name": "Bad",
            "engine": "postgres",
            "host": "10.0.0.5",
            "port": 0
        });
        assert!(validate_preset_value(&bad_port).is_err());

        let bad_engine = serde_json::json!({
            "name": "Bad",
            "engine": "mysql",
            "host": "10.0.0.5",
            "port": 3306
        });
        assert!(validate_preset_value(&bad_engine).is_err());
    }
}
