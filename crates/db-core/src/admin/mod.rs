pub mod credentials;

pub use credentials::*;

use std::fmt;

use serde::{Deserialize, Serialize};

use crate::error::DbError;
use crate::models::{DbEngine, SecretString};
use crate::security::{quote_identifier, quote_qualified_name};

// --- Database management ---

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateDatabaseRequest {
    pub name: String,
    #[serde(default)]
    pub encoding: Option<String>,
    #[serde(default)]
    pub collation: Option<String>,
    #[serde(default)]
    pub owner: Option<String>,
    /// PostgreSQL only: when true, executes `REVOKE CONNECT ON DATABASE "<db>" FROM PUBLIC;`
    /// immediately after `CREATE DATABASE` (outside a transaction).
    #[serde(default)]
    pub restrict_public_connect: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DropDatabaseRequest {
    pub name: String,
    pub confirm_name: String,
    #[serde(default)]
    pub force_disconnect: bool,
}

// --- Roles & Users ---

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoleInfo {
    pub name: String,
    pub is_login: bool,
    pub is_superuser: bool,
    pub can_create_db: bool,
    #[serde(default)]
    pub is_db_creator: bool,
    pub can_create_role: bool,
    pub is_disabled: bool,
    pub role_type: String,
    #[serde(default)]
    pub member_of: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_database: Option<String>,
    #[serde(default)]
    pub is_system: bool,
    #[serde(default = "default_true")]
    pub is_deletable: bool,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateRoleRequest {
    pub name: String,
    #[serde(default)]
    pub password: Option<SecretString>,
    #[serde(default = "default_true")]
    pub can_login: bool,
    #[serde(default)]
    pub is_superuser: bool,
    /// PostgreSQL: `CREATEDB`. SQL Server: safe `GRANT CREATE ANY DATABASE TO [login]`.
    #[serde(default)]
    pub can_create_db: bool,
    /// SQL Server only: dangerous `dbcreator` server role (allows altering/dropping ANY database).
    #[serde(default)]
    pub is_db_creator: bool,
    /// SQL Server only: `DENY VIEW ANY DATABASE TO [login]`.
    #[serde(default)]
    pub deny_view_any_db: bool,
    /// SQL Server only: optional server role (e.g. `student_role`) to add this login to.
    #[serde(default)]
    pub add_to_role: Option<String>,
    #[serde(default)]
    pub can_create_role: bool,
    /// Optional target database for creating a DB user alongside a SQL Server login.
    #[serde(default)]
    pub database: Option<String>,
}

fn default_true() -> bool {
    true
}

impl fmt::Debug for CreateRoleRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CreateRoleRequest")
            .field("name", &self.name)
            .field("password", &self.password.as_ref().map(|_| "[REDACTED]"))
            .field("can_login", &self.can_login)
            .field("is_superuser", &self.is_superuser)
            .field("can_create_db", &self.can_create_db)
            .field("is_db_creator", &self.is_db_creator)
            .field("deny_view_any_db", &self.deny_view_any_db)
            .field("add_to_role", &self.add_to_role)
            .field("can_create_role", &self.can_create_role)
            .field("database", &self.database)
            .finish()
    }
}

// --- Bulk Student Setup ---

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudentSetupRequest {
    #[serde(default)]
    pub role_name: Option<String>,
    #[serde(default, alias = "logins")]
    pub target_logins: Vec<String>,
    #[serde(default = "default_true")]
    pub remove_db_creator: bool,
    #[serde(default = "default_true")]
    pub grant_create_any_db: bool,
    #[serde(default)]
    pub deny_view_any_db: bool,
    #[serde(default)]
    pub revoke_public_connect_databases: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StudentSetupSkippedLogin {
    pub name: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudentSetupPreviewResponse {
    pub engine: DbEngine,
    pub role_name: String,
    pub sql: String,
    pub statements: Vec<String>,
    pub affected_logins: Vec<String>,
    pub dbcreator_removals: Vec<String>,
    pub skipped_logins: Vec<StudentSetupSkippedLogin>,
    pub revoked_databases: Vec<String>,
    #[serde(default)]
    pub affected_logins_count: usize,
    #[serde(default)]
    pub skipped_logins_count: usize,
    #[serde(default)]
    pub revoked_databases_count: usize,
    #[serde(default)]
    pub total_statements_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudentSetupStepResult {
    pub sql: String,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudentSetupApplyResponse {
    pub ok: bool,
    pub role_name: String,
    pub affected_logins: Vec<String>,
    pub skipped_logins: Vec<StudentSetupSkippedLogin>,
    #[serde(default)]
    pub revoked_databases: Vec<String>,
    #[serde(default)]
    pub revoked_databases_count: usize,
    pub succeeded_steps: usize,
    pub failed_steps: usize,
    pub steps: Vec<StudentSetupStepResult>,
    pub sql: String,
}

/// Returns true if the role/login name is a built-in system/service principal that must never be dropped or modified.
pub fn is_system_role(engine: DbEngine, name: &str, role_type: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return true;
    }
    if matches!(
        lower.as_str(),
        "public" | "dbo" | "guest" | "sys" | "information_schema"
    ) {
        return true;
    }
    match engine {
        DbEngine::Postgres => lower == "postgres" || lower.starts_with("pg_"),
        DbEngine::Mssql => {
            let _ = role_type;
            lower == "sa"
                || lower.starts_with("##ms_")
                || lower.starts_with("##")
                || lower.starts_with("nt service\\")
                || lower.starts_with("nt authority\\")
                || lower.starts_with("nt ")
                || lower.starts_with("db_")
                || matches!(
                    lower.as_str(),
                    "sysadmin"
                        | "securityadmin"
                        | "serveradmin"
                        | "setupadmin"
                        | "processadmin"
                        | "diskadmin"
                        | "dbcreator"
                        | "bulkadmin"
                )
        }
    }
}

/// Returns true if the role/login may be safely dropped (neither a system principal nor the currently connected user).
pub fn is_role_deletable(
    engine: DbEngine,
    name: &str,
    role_type: &str,
    current_user: &str,
) -> bool {
    if is_system_role(engine, name, role_type) {
        return false;
    }
    let cur = current_user.trim();
    if !cur.is_empty() && name.trim().eq_ignore_ascii_case(cur) {
        return false;
    }
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DropRoleRequest {
    pub name: String,
    #[serde(default)]
    pub database: Option<String>,
    #[serde(default)]
    pub is_login: bool,
}

// --- Permissions (GRANT / REVOKE) ---

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PermissionAction {
    Grant,
    Revoke,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PermissionTargetKind {
    Schema,
    Table,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionRequest {
    #[serde(default)]
    pub database: Option<String>,
    pub action: PermissionAction,
    pub target_kind: PermissionTargetKind,
    pub schema: String,
    #[serde(default)]
    pub table: Option<String>,
    pub grantee: String,
    pub privileges: Vec<String>,
    #[serde(default)]
    pub with_grant_option: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionEntry {
    pub grantee: String,
    pub object_type: String,
    pub schema: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub object_name: Option<String>,
    pub privilege: String,
    pub is_grantable: bool,
}

// --- Activity Monitor ---

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivitySession {
    pub pid: i32,
    pub username: String,
    pub database: String,
    pub application_name: String,
    pub client_addr: String,
    pub state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wait_event: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub query_start: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<i64>,
    pub query: String,
    pub is_current: bool,
}

// --- Safe SQL Builders ---

fn validate_safe_option_token(label: &str, value: &str) -> Result<String, DbError> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(DbError::InvalidConfig(format!("{label} must not be empty")));
    }
    if trimmed.len() > 128
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | '@' | ' '))
    {
        return Err(DbError::InvalidIdentifier(format!(
            "Invalid {label} value '{trimmed}'"
        )));
    }
    Ok(trimmed.to_string())
}

fn quote_sql_literal(engine: DbEngine, raw: &str) -> String {
    let escaped = raw.replace('\'', "''");
    match engine {
        DbEngine::Postgres => format!("'{escaped}'"),
        DbEngine::Mssql => format!("N'{escaped}'"),
    }
}

pub fn build_create_database_sql(
    engine: DbEngine,
    req: &CreateDatabaseRequest,
) -> Result<Vec<String>, DbError> {
    let q_name = quote_identifier(engine, req.name.trim())?;

    match engine {
        DbEngine::Postgres => {
            let mut opts: Vec<String> = Vec::new();
            if let Some(owner) = req.owner.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                let q_owner = quote_identifier(engine, owner)?;
                opts.push(format!("OWNER = {q_owner}"));
            }
            let has_custom_enc = req
                .encoding
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .is_some();
            let has_custom_col = req
                .collation
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .is_some();

            if has_custom_enc || has_custom_col {
                opts.push("TEMPLATE = template0".to_string());
            }
            if let Some(enc) = req.encoding.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                let safe = validate_safe_option_token("encoding", enc)?;
                opts.push(format!("ENCODING = {}", quote_sql_literal(engine, &safe)));
            }
            if let Some(col) = req
                .collation
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let safe = validate_safe_option_token("collation", col)?;
                let lit = quote_sql_literal(engine, &safe);
                opts.push(format!("LC_COLLATE = {lit}"));
                opts.push(format!("LC_CTYPE = {lit}"));
            }

            let stmt = if opts.is_empty() {
                format!("CREATE DATABASE {q_name};")
            } else {
                format!("CREATE DATABASE {q_name} WITH {};", opts.join(" "))
            };
            let mut stmts = vec![stmt];
            if req.restrict_public_connect {
                stmts.push(format!("REVOKE CONNECT ON DATABASE {q_name} FROM PUBLIC;"));
            }
            Ok(stmts)
        }
        DbEngine::Mssql => {
            let mut stmts = Vec::new();
            let create = if let Some(col) = req
                .collation
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let safe = validate_safe_option_token("collation", col)?;
                format!("CREATE DATABASE {q_name} COLLATE {safe};")
            } else {
                format!("CREATE DATABASE {q_name};")
            };
            stmts.push(create);

            if let Some(owner) = req.owner.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                let q_owner = quote_identifier(engine, owner)?;
                stmts.push(format!("ALTER AUTHORIZATION ON DATABASE::{q_name} TO {q_owner};"));
            }
            Ok(stmts)
        }
    }
}

pub fn build_drop_database_sql(
    engine: DbEngine,
    req: &DropDatabaseRequest,
) -> Result<Vec<String>, DbError> {
    let trimmed = req.name.trim();
    if trimmed.is_empty() {
        return Err(DbError::InvalidIdentifier(
            "Database name must not be empty".to_string(),
        ));
    }
    if trimmed != req.confirm_name.trim() {
        return Err(DbError::InvalidConfig(
            "Database name confirmation does not match".to_string(),
        ));
    }

    let q_name = quote_identifier(engine, trimmed)?;
    match engine {
        DbEngine::Postgres => {
            let mut stmts = Vec::new();
            if req.force_disconnect {
                let lit = quote_sql_literal(engine, trimmed);
                stmts.push(format!(
                    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = {lit} AND pid <> pg_backend_pid();"
                ));
            }
            stmts.push(format!("DROP DATABASE {q_name};"));
            Ok(stmts)
        }
        DbEngine::Mssql => {
            let mut stmts = Vec::new();
            if req.force_disconnect {
                stmts.push(format!(
                    "ALTER DATABASE {q_name} SET SINGLE_USER WITH ROLLBACK IMMEDIATE;"
                ));
            }
            stmts.push(format!("DROP DATABASE {q_name};"));
            Ok(stmts)
        }
    }
}

/// Builds SQL statements for creating a role/login. When `redact_password` is true,
/// the password literal is replaced with `'********'` for safe UI preview.
pub fn build_create_role_sql(
    engine: DbEngine,
    req: &CreateRoleRequest,
    redact_password: bool,
) -> Result<Vec<String>, DbError> {
    let q_name = quote_identifier(engine, req.name.trim())?;
    let pwd_str = req
        .password
        .as_ref()
        .map(|s| s.expose_secret())
        .filter(|s| !s.is_empty());

    match engine {
        DbEngine::Postgres => {
            let mut opts: Vec<String> = Vec::new();
            opts.push(if req.can_login { "LOGIN" } else { "NOLOGIN" }.to_string());
            opts.push(if req.is_superuser { "SUPERUSER" } else { "NOSUPERUSER" }.to_string());
            opts.push(if req.can_create_db { "CREATEDB" } else { "NOCREATEDB" }.to_string());
            opts.push(
                if req.can_create_role {
                    "CREATEROLE"
                } else {
                    "NOCREATEROLE"
                }
                .to_string(),
            );
            if let Some(pwd) = pwd_str {
                let shown = if redact_password { "********" } else { pwd };
                opts.push(format!("PASSWORD {}", quote_sql_literal(engine, shown)));
            }
            Ok(vec![format!("CREATE ROLE {q_name} WITH {};", opts.join(" "))])
        }
        DbEngine::Mssql => {
            let mut stmts = Vec::new();
            if req.can_login {
                let pwd = pwd_str.ok_or_else(|| {
                    DbError::InvalidConfig(
                        "Password is required when creating a SQL Server LOGIN".to_string(),
                    )
                })?;
                let shown = if redact_password { "********" } else { pwd };
                let mut login_stmt = format!(
                    "CREATE LOGIN {q_name} WITH PASSWORD = {}",
                    quote_sql_literal(engine, shown)
                );
                if let Some(db) = req
                    .database
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    let q_db = quote_identifier(engine, db)?;
                    login_stmt.push_str(&format!(", DEFAULT_DATABASE = {q_db}"));
                }
                login_stmt.push(';');
                stmts.push(login_stmt);

                if req.is_superuser {
                    stmts.push(format!("ALTER SERVER ROLE [sysadmin] ADD MEMBER {q_name};"));
                } else {
                    if req.can_create_db {
                        stmts.push(format!("GRANT CREATE ANY DATABASE TO {q_name};"));
                    }
                    if req.is_db_creator {
                        stmts.push(format!("ALTER SERVER ROLE [dbcreator] ADD MEMBER {q_name};"));
                    }
                    if req.can_create_role {
                        stmts.push(format!(
                            "ALTER SERVER ROLE [securityadmin] ADD MEMBER {q_name};"
                        ));
                    }
                    if req.deny_view_any_db {
                        stmts.push(format!("DENY VIEW ANY DATABASE TO {q_name};"));
                    }
                }
                if let Some(role) = req
                    .add_to_role
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    let q_role = quote_identifier(engine, role)?;
                    stmts.push(format!("ALTER SERVER ROLE {q_role} ADD MEMBER {q_name};"));
                }
                if let Some(db) = req
                    .database
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    let q_db = quote_identifier(engine, db)?;
                    stmts.push(format!(
                        "USE {q_db}; CREATE USER {q_name} FOR LOGIN {q_name};"
                    ));
                }
            } else if let Some(db) = req
                .database
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let q_db = quote_identifier(engine, db)?;
                stmts.push(format!("USE {q_db}; CREATE ROLE {q_name};"));
            } else {
                stmts.push(format!("CREATE ROLE {q_name};"));
            }
            Ok(stmts)
        }
    }
}

pub fn build_drop_role_sql(
    engine: DbEngine,
    req: &DropRoleRequest,
) -> Result<Vec<String>, DbError> {
    let q_name = quote_identifier(engine, req.name.trim())?;
    match engine {
        DbEngine::Postgres => Ok(vec![format!("DROP ROLE {q_name};")]),
        DbEngine::Mssql => {
            let mut stmts = Vec::new();
            if req.is_login {
                if let Some(db) = req
                    .database
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    let q_db = quote_identifier(engine, db)?;
                    stmts.push(format!("USE {q_db}; DROP USER IF EXISTS {q_name};"));
                }
                stmts.push(format!("DROP LOGIN {q_name};"));
            } else if let Some(db) = req
                .database
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let q_db = quote_identifier(engine, db)?;
                stmts.push(format!("USE {q_db}; DROP ROLE {q_name};"));
            } else {
                stmts.push(format!("DROP ROLE {q_name};"));
            }
            Ok(stmts)
        }
    }
}

const ALLOWED_PRIVILEGES: &[&str] = &[
    "SELECT",
    "INSERT",
    "UPDATE",
    "DELETE",
    "TRUNCATE",
    "REFERENCES",
    "TRIGGER",
    "USAGE",
    "CREATE",
    "ALTER",
    "EXECUTE",
    "CONTROL",
    "ALL",
    "ALL PRIVILEGES",
];

pub fn build_permission_sql(
    engine: DbEngine,
    req: &PermissionRequest,
) -> Result<String, DbError> {
    if req.privileges.is_empty() {
        return Err(DbError::InvalidConfig(
            "Select at least one privilege".to_string(),
        ));
    }

    let mut clean_privs: Vec<String> = Vec::with_capacity(req.privileges.len());
    for raw in &req.privileges {
        let upper = raw.trim().to_ascii_uppercase();
        if !ALLOWED_PRIVILEGES.contains(&upper.as_str()) {
            return Err(DbError::InvalidConfig(format!(
                "Unsupported privilege '{raw}'"
            )));
        }
        // Normalize ALL PRIVILEGES for MSSQL -> CONTROL (or keep valid SQL)
        let mapped = match (engine, upper.as_str()) {
            (DbEngine::Mssql, "ALL" | "ALL PRIVILEGES") => "CONTROL".to_string(),
            (DbEngine::Mssql, "USAGE") => "SELECT".to_string(),
            (DbEngine::Postgres, "CONTROL") => "ALL PRIVILEGES".to_string(),
            _ => upper,
        };
        if !clean_privs.contains(&mapped) {
            clean_privs.push(mapped);
        }
    }

    let q_grantee = if req.grantee.trim().eq_ignore_ascii_case("PUBLIC") {
        "PUBLIC".to_string()
    } else {
        quote_identifier(engine, req.grantee.trim())?
    };

    let target = match req.target_kind {
        PermissionTargetKind::Schema => {
            let q_schema = quote_identifier(engine, req.schema.trim())?;
            match engine {
                DbEngine::Postgres => format!("SCHEMA {q_schema}"),
                DbEngine::Mssql => format!("SCHEMA::{q_schema}"),
            }
        }
        PermissionTargetKind::Table => {
            let table_name = req
                .table
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    DbError::InvalidConfig("Table name is required for table permissions".to_string())
                })?;
            let qualified = quote_qualified_name(engine, &[req.schema.trim(), table_name])?;
            match engine {
                DbEngine::Postgres => format!("TABLE {qualified}"),
                DbEngine::Mssql => format!("OBJECT::{qualified}"),
            }
        }
    };

    let priv_list = clean_privs.join(", ");
    let sql = match req.action {
        PermissionAction::Grant => {
            let opt = if req.with_grant_option {
                " WITH GRANT OPTION"
            } else {
                ""
            };
            format!("GRANT {priv_list} ON {target} TO {q_grantee}{opt};")
        }
        PermissionAction::Revoke => {
            format!("REVOKE {priv_list} ON {target} FROM {q_grantee};")
        }
    };

    Ok(sql)
}

/// Checks whether a login is protected from bulk student permission changes
/// (current user, built-in/system principals, or admin/role-manager accounts).
pub fn student_setup_skip_reason(
    engine: DbEngine,
    login: &str,
    current_user: &str,
    existing_roles: &[RoleInfo],
) -> Option<String> {
    let trimmed = login.trim();
    if trimmed.is_empty() {
        return Some("Empty login name".to_string());
    }
    if !current_user.trim().is_empty() && trimmed.eq_ignore_ascii_case(current_user.trim()) {
        return Some("Current connected user (protected from self-lockout)".to_string());
    }
    if is_system_role(engine, trimmed, "") {
        return Some("Built-in system or service principal".to_string());
    }
    if let Some(role) = existing_roles
        .iter()
        .find(|r| r.name.eq_ignore_ascii_case(trimmed))
    {
        if role.is_system {
            return Some("System principal".to_string());
        }
        if !role.is_login {
            return Some("Not a login principal".to_string());
        }
        if role.is_superuser {
            return Some(match engine {
                DbEngine::Mssql => "Member of sysadmin (protected)".to_string(),
                DbEngine::Postgres => "PostgreSQL SUPERUSER (protected)".to_string(),
            });
        }
        if role.can_create_role {
            return Some(match engine {
                DbEngine::Mssql => "Member of securityadmin (protected)".to_string(),
                DbEngine::Postgres => "PostgreSQL CREATEROLE (protected)".to_string(),
            });
        }
    }
    None
}

/// Generates a safe, idempotent SQL plan for bulk-configuring student permissions.
pub fn build_student_setup_plan(
    engine: DbEngine,
    req: &StudentSetupRequest,
    current_user: &str,
    existing_roles: &[RoleInfo],
) -> Result<StudentSetupPreviewResponse, DbError> {
    let role_name = req
        .role_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("student_role")
        .to_string();

    if engine == DbEngine::Mssql && is_system_role(DbEngine::Mssql, &role_name, "SERVER_ROLE") {
        return Err(DbError::InvalidConfig(format!(
            "Server role name '{role_name}' conflicts with a built-in SQL Server role"
        )));
    }

    let mut affected_logins: Vec<String> = Vec::new();
    let mut dbcreator_removals: Vec<String> = Vec::new();
    let mut skipped_logins: Vec<StudentSetupSkippedLogin> = Vec::new();
    let mut seen_lower: Vec<String> = Vec::new();

    for raw in &req.target_logins {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let lower = trimmed.to_ascii_lowercase();
        if seen_lower.contains(&lower) {
            continue;
        }
        seen_lower.push(lower);

        if let Some(reason) =
            student_setup_skip_reason(engine, trimmed, current_user, existing_roles)
        {
            skipped_logins.push(StudentSetupSkippedLogin {
                name: trimmed.to_string(),
                reason,
            });
            continue;
        }

        // Validate identifier early so any unsafe character returns InvalidIdentifier
        let _ = quote_identifier(engine, trimmed)?;

        if engine == DbEngine::Mssql && req.remove_db_creator {
            let has_dbcreator = existing_roles.iter().any(|r| {
                r.name.eq_ignore_ascii_case(trimmed)
                    && (r.is_db_creator
                        || r.member_of
                            .iter()
                            .any(|m| m.eq_ignore_ascii_case("dbcreator")))
            });
            if has_dbcreator {
                dbcreator_removals.push(trimmed.to_string());
            }
        }

        affected_logins.push(trimmed.to_string());
    }

    let mut statements: Vec<String> = Vec::new();
    let mut revoked_databases: Vec<String> = Vec::new();

    match engine {
        DbEngine::Mssql => {
            let q_role = quote_identifier(DbEngine::Mssql, &role_name)?;
            let lit_role = quote_sql_literal(DbEngine::Mssql, &role_name);

            statements.push(format!(
                "IF NOT EXISTS (SELECT 1 FROM sys.server_principals WHERE name = {lit_role} AND type = 'R')\n    CREATE SERVER ROLE {q_role};"
            ));

            if req.grant_create_any_db {
                statements.push(format!("GRANT CREATE ANY DATABASE TO {q_role};"));
            }

            if req.deny_view_any_db {
                statements.push(format!("DENY VIEW ANY DATABASE TO {q_role};"));
            } else {
                statements.push(format!("REVOKE VIEW ANY DATABASE FROM {q_role};"));
            }

            for login in &affected_logins {
                let q_login = quote_identifier(DbEngine::Mssql, login)?;
                let lit_login = quote_sql_literal(DbEngine::Mssql, login);

                if req.remove_db_creator {
                    statements.push(format!(
                        "IF IS_SRVROLEMEMBER('dbcreator', {lit_login}) = 1\n    ALTER SERVER ROLE [dbcreator] DROP MEMBER {q_login};"
                    ));
                }
                statements.push(format!(
                    "ALTER SERVER ROLE {q_role} ADD MEMBER {q_login};"
                ));
            }
        }
        DbEngine::Postgres => {
            let has_any_logins = req.target_logins.iter().any(|s| !s.trim().is_empty());
            let has_any_revoke_dbs = req
                .revoke_public_connect_databases
                .iter()
                .any(|s| !s.trim().is_empty());

            if !has_any_logins && !has_any_revoke_dbs {
                return Err(DbError::InvalidConfig(
                    "Select at least one student role or at least one database to revoke PUBLIC CONNECT"
                        .to_string(),
                ));
            }

            let create_db_clause = if req.grant_create_any_db {
                "CREATEDB"
            } else {
                "NOCREATEDB"
            };

            for login in &affected_logins {
                let q_login = quote_identifier(DbEngine::Postgres, login)?;
                statements.push(format!(
                    "ALTER ROLE {q_login} WITH LOGIN {create_db_clause} NOSUPERUSER NOCREATEROLE;"
                ));
            }

            let mut seen_dbs: Vec<String> = Vec::new();
            for raw_db in &req.revoke_public_connect_databases {
                let db = raw_db.trim();
                if db.is_empty() {
                    continue;
                }
                let lower = db.to_ascii_lowercase();
                if matches!(lower.as_str(), "postgres" | "template0" | "template1") {
                    continue;
                }
                if seen_dbs.iter().any(|s| s == db) {
                    continue;
                }
                seen_dbs.push(db.to_string());
                let q_db = quote_identifier(DbEngine::Postgres, db)?;
                statements.push(format!("REVOKE CONNECT ON DATABASE {q_db} FROM PUBLIC;"));
                revoked_databases.push(db.to_string());
            }

            if !has_any_logins && revoked_databases.is_empty() {
                return Err(DbError::InvalidConfig(
                    "No non-system databases selected to revoke PUBLIC CONNECT".to_string(),
                ));
            }
        }
    }

    let sql = statements.join("\n");
    let affected_logins_count = affected_logins.len();
    let skipped_logins_count = skipped_logins.len();
    let revoked_databases_count = revoked_databases.len();
    let total_statements_count = statements.len();

    Ok(StudentSetupPreviewResponse {
        engine,
        role_name,
        sql,
        statements,
        affected_logins,
        dbcreator_removals,
        skipped_logins,
        revoked_databases,
        affected_logins_count,
        skipped_logins_count,
        revoked_databases_count,
        total_statements_count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::ConnectionCapabilities;

    #[test]
    fn builds_safe_create_and_drop_database_sql() {
        let pg_sql = build_create_database_sql(
            DbEngine::Postgres,
            &CreateDatabaseRequest {
                name: "lab_2026".to_string(),
                encoding: Some("UTF8".to_string()),
                collation: Some("C.UTF-8".to_string()),
                owner: Some("student".to_string()),
                restrict_public_connect: false,
            },
        )
        .unwrap();
        assert_eq!(pg_sql.len(), 1);
        assert!(pg_sql[0].contains("CREATE DATABASE \"lab_2026\" WITH OWNER = \"student\""));
        assert!(pg_sql[0].contains("ENCODING = 'UTF8'"));
        assert!(pg_sql[0].contains("LC_COLLATE = 'C.UTF-8'"));

        // PostgreSQL with restrict_public_connect appends REVOKE CONNECT FROM PUBLIC
        let pg_restricted = build_create_database_sql(
            DbEngine::Postgres,
            &CreateDatabaseRequest {
                name: "student_db".to_string(),
                encoding: None,
                collation: None,
                owner: None,
                restrict_public_connect: true,
            },
        )
        .unwrap();
        assert_eq!(pg_restricted.len(), 2);
        assert_eq!(pg_restricted[0], "CREATE DATABASE \"student_db\";");
        assert_eq!(
            pg_restricted[1],
            "REVOKE CONNECT ON DATABASE \"student_db\" FROM PUBLIC;"
        );

        let mssql_sql = build_create_database_sql(
            DbEngine::Mssql,
            &CreateDatabaseRequest {
                name: "lab_2026".to_string(),
                encoding: None,
                collation: Some("Cyrillic_General_CI_AS".to_string()),
                owner: Some("sa".to_string()),
                restrict_public_connect: true,
            },
        )
        .unwrap();
        assert_eq!(mssql_sql.len(), 2);
        assert_eq!(
            mssql_sql[0],
            "CREATE DATABASE [lab_2026] COLLATE Cyrillic_General_CI_AS;"
        );
        assert_eq!(
            mssql_sql[1],
            "ALTER AUTHORIZATION ON DATABASE::[lab_2026] TO [sa];"
        );

        // SQL Server without owner omits ALTER AUTHORIZATION (works for student CREATE ANY DATABASE)
        let mssql_student = build_create_database_sql(
            DbEngine::Mssql,
            &CreateDatabaseRequest {
                name: "my_lab".to_string(),
                encoding: None,
                collation: None,
                owner: None,
                restrict_public_connect: false,
            },
        )
        .unwrap();
        assert_eq!(mssql_student, vec!["CREATE DATABASE [my_lab];"]);

        // Drop confirmation mismatch fails
        let bad = build_drop_database_sql(
            DbEngine::Postgres,
            &DropDatabaseRequest {
                name: "lab_2026".to_string(),
                confirm_name: "other".to_string(),
                force_disconnect: false,
            },
        );
        assert!(bad.is_err());

        let drop_ms = build_drop_database_sql(
            DbEngine::Mssql,
            &DropDatabaseRequest {
                name: "lab_2026".to_string(),
                confirm_name: "lab_2026".to_string(),
                force_disconnect: true,
            },
        )
        .unwrap();
        assert_eq!(drop_ms.len(), 2);
        assert!(drop_ms[0].contains("SINGLE_USER WITH ROLLBACK IMMEDIATE"));
        assert_eq!(drop_ms[1], "DROP DATABASE [lab_2026];");
    }

    #[test]
    fn builds_role_and_permission_sql_and_redacts_preview() {
        let req = CreateRoleRequest {
            name: "student_1".to_string(),
            password: Some(SecretString::new("S3cr3t'Pass")),
            can_login: true,
            is_superuser: false,
            can_create_db: true,
            is_db_creator: false,
            deny_view_any_db: false,
            add_to_role: None,
            can_create_role: false,
            database: Some("college_db".to_string()),
        };

        let preview = build_create_role_sql(DbEngine::Postgres, &req, true).unwrap();
        assert!(preview[0].contains("PASSWORD '********'"));
        assert!(preview[0].contains("CREATEDB"));
        assert!(!preview[0].contains("S3cr3t"));

        let actual = build_create_role_sql(DbEngine::Postgres, &req, false).unwrap();
        assert!(actual[0].contains("PASSWORD 'S3cr3t''Pass'"));

        let grant_pg = build_permission_sql(
            DbEngine::Postgres,
            &PermissionRequest {
                database: None,
                action: PermissionAction::Grant,
                target_kind: PermissionTargetKind::Table,
                schema: "public".to_string(),
                table: Some("students".to_string()),
                grantee: "student_1".to_string(),
                privileges: vec!["SELECT".to_string(), "INSERT".to_string()],
                with_grant_option: true,
            },
        )
        .unwrap();
        assert_eq!(
            grant_pg,
            "GRANT SELECT, INSERT ON TABLE \"public\".\"students\" TO \"student_1\" WITH GRANT OPTION;"
        );

        let revoke_ms = build_permission_sql(
            DbEngine::Mssql,
            &PermissionRequest {
                database: None,
                action: PermissionAction::Revoke,
                target_kind: PermissionTargetKind::Schema,
                schema: "dbo".to_string(),
                table: None,
                grantee: "student_1".to_string(),
                privileges: vec!["SELECT".to_string()],
                with_grant_option: false,
            },
        )
        .unwrap();
        assert_eq!(revoke_ms, "REVOKE SELECT ON SCHEMA::[dbo] FROM [student_1];");
    }

    #[test]
    fn mssql_create_role_separates_create_any_database_dbcreator_and_deny_view() {
        // Safe student login: CREATE ANY DATABASE (NOT dbcreator!), DENY VIEW ANY DATABASE, add to student_role
        let safe_student = CreateRoleRequest {
            name: "student_01".to_string(),
            password: Some(SecretString::new("Pass123!")),
            can_login: true,
            is_superuser: false,
            can_create_db: true,
            is_db_creator: false,
            deny_view_any_db: true,
            add_to_role: Some("student_role".to_string()),
            can_create_role: false,
            database: None,
        };
        let stmts = build_create_role_sql(DbEngine::Mssql, &safe_student, true).unwrap();
        assert!(stmts.iter().any(|s| s == "GRANT CREATE ANY DATABASE TO [student_01];"));
        assert!(!stmts.iter().any(|s| s.contains("dbcreator")));
        assert!(stmts.iter().any(|s| s == "DENY VIEW ANY DATABASE TO [student_01];"));
        assert!(stmts
            .iter()
            .any(|s| s == "ALTER SERVER ROLE [student_role] ADD MEMBER [student_01];"));

        // Explicit dangerous dbcreator flag adds [dbcreator]
        let dbcreator_login = CreateRoleRequest {
            name: "lab_admin".to_string(),
            password: Some(SecretString::new("Pass123!")),
            can_login: true,
            is_superuser: false,
            can_create_db: false,
            is_db_creator: true,
            deny_view_any_db: false,
            add_to_role: None,
            can_create_role: false,
            database: None,
        };
        let stmts_dbc = build_create_role_sql(DbEngine::Mssql, &dbcreator_login, true).unwrap();
        assert!(stmts_dbc
            .iter()
            .any(|s| s == "ALTER SERVER ROLE [dbcreator] ADD MEMBER [lab_admin];"));
        assert!(!stmts_dbc.iter().any(|s| s.contains("CREATE ANY DATABASE")));
        assert!(!stmts_dbc.iter().any(|s| s.contains("DENY VIEW ANY DATABASE")));
    }

    #[test]
    fn bulk_student_setup_mssql_protects_admins_and_generates_safe_script() {
        let existing_roles = vec![
            RoleInfo {
                name: "sa".into(),
                is_login: true,
                is_superuser: true,
                can_create_db: true,
                is_db_creator: false,
                can_create_role: true,
                is_disabled: false,
                role_type: "SQL_LOGIN".into(),
                member_of: vec!["sysadmin".into()],
                default_database: Some("master".into()),
                is_system: true,
                is_deletable: false,
            },
            RoleInfo {
                name: "teacher_admin".into(),
                is_login: true,
                is_superuser: true,
                can_create_db: true,
                is_db_creator: false,
                can_create_role: true,
                is_disabled: false,
                role_type: "SQL_LOGIN".into(),
                member_of: vec!["sysadmin".into()],
                default_database: Some("master".into()),
                is_system: false,
                is_deletable: false,
            },
            RoleInfo {
                name: "test".into(),
                is_login: true,
                is_superuser: false,
                can_create_db: true,
                is_db_creator: true,
                can_create_role: false,
                is_disabled: false,
                role_type: "SQL_LOGIN".into(),
                member_of: vec!["dbcreator".into()],
                default_database: Some("master".into()),
                is_system: false,
                is_deletable: true,
            },
            RoleInfo {
                name: "student_01".into(),
                is_login: true,
                is_superuser: false,
                can_create_db: false,
                is_db_creator: false,
                can_create_role: false,
                is_disabled: false,
                role_type: "SQL_LOGIN".into(),
                member_of: vec![],
                default_database: Some("master".into()),
                is_system: false,
                is_deletable: true,
            },
        ];

        let plan = build_student_setup_plan(
            DbEngine::Mssql,
            &StudentSetupRequest {
                role_name: None, // defaults to student_role
                target_logins: vec![
                    "sa".into(),
                    "teacher_admin".into(),
                    "current_op".into(),
                    "##MS_PolicyEventProcessingLogin##".into(),
                    "NT SERVICE\\MSSQLSERVER".into(),
                    "test".into(),
                    "student_01".into(),
                ],
                remove_db_creator: true,
                grant_create_any_db: true,
                deny_view_any_db: false,
                revoke_public_connect_databases: vec![],
            },
            "current_op",
            &existing_roles,
        )
        .unwrap();

        assert_eq!(plan.role_name, "student_role");
        assert_eq!(plan.affected_logins, vec!["test", "student_01"]);
        assert_eq!(plan.dbcreator_removals, vec!["test"]);
        assert_eq!(plan.skipped_logins.len(), 5);
        assert!(plan.sql.contains("CREATE SERVER ROLE [student_role];"));
        assert!(plan.sql.contains("GRANT CREATE ANY DATABASE TO [student_role];"));
        assert!(plan.sql.contains("REVOKE VIEW ANY DATABASE FROM [student_role];"));
        assert!(plan.sql.contains("ALTER SERVER ROLE [dbcreator] DROP MEMBER [test];"));
        assert!(plan.sql.contains("ALTER SERVER ROLE [student_role] ADD MEMBER [test];"));
        assert!(plan.sql.contains("ALTER SERVER ROLE [student_role] ADD MEMBER [student_01];"));
        assert!(!plan.sql.contains("[sa]"));
        assert!(!plan.sql.contains("[teacher_admin]"));
        assert!(!plan.sql.contains("[current_op]"));

        // With deny_view_any_db = true
        let deny_plan = build_student_setup_plan(
            DbEngine::Mssql,
            &StudentSetupRequest {
                role_name: Some("edu_students".into()),
                target_logins: vec!["student_01".into()],
                remove_db_creator: false,
                grant_create_any_db: true,
                deny_view_any_db: true,
                revoke_public_connect_databases: vec![],
            },
            "sa",
            &existing_roles,
        )
        .unwrap();
        assert!(deny_plan.sql.contains("DENY VIEW ANY DATABASE TO [edu_students];"));
        assert!(!deny_plan.sql.contains("DROP MEMBER"));
    }

    #[test]
    fn bulk_student_setup_postgres_protects_superusers_and_revokes_public_connect() {
        let existing_roles = vec![
            RoleInfo {
                name: "postgres".into(),
                is_login: true,
                is_superuser: true,
                can_create_db: true,
                is_db_creator: false,
                can_create_role: true,
                is_disabled: false,
                role_type: "LOGIN ROLE".into(),
                member_of: vec![],
                default_database: None,
                is_system: true,
                is_deletable: false,
            },
            RoleInfo {
                name: "role_mgr".into(),
                is_login: true,
                is_superuser: false,
                can_create_db: true,
                is_db_creator: false,
                can_create_role: true,
                is_disabled: false,
                role_type: "LOGIN ROLE".into(),
                member_of: vec![],
                default_database: None,
                is_system: false,
                is_deletable: true,
            },
            RoleInfo {
                name: "stud_a".into(),
                is_login: true,
                is_superuser: false,
                can_create_db: false,
                is_db_creator: false,
                can_create_role: false,
                is_disabled: false,
                role_type: "LOGIN ROLE".into(),
                member_of: vec![],
                default_database: None,
                is_system: false,
                is_deletable: true,
            },
        ];

        let plan = build_student_setup_plan(
            DbEngine::Postgres,
            &StudentSetupRequest {
                role_name: None,
                target_logins: vec![
                    "postgres".into(),
                    "role_mgr".into(),
                    "admin_me".into(),
                    "stud_a".into(),
                ],
                remove_db_creator: true,
                grant_create_any_db: true,
                deny_view_any_db: false,
                revoke_public_connect_databases: vec![
                    "postgres".into(),
                    "lab_db_1".into(),
                    "lab_db_2".into(),
                ],
            },
            "admin_me",
            &existing_roles,
        )
        .unwrap();

        assert_eq!(plan.affected_logins, vec!["stud_a"]);
        assert_eq!(plan.skipped_logins.len(), 3);
        assert_eq!(plan.revoked_databases, vec!["lab_db_1", "lab_db_2"]);
        assert_eq!(plan.affected_logins_count, 1);
        assert_eq!(plan.skipped_logins_count, 3);
        assert_eq!(plan.revoked_databases_count, 2);
        assert_eq!(plan.total_statements_count, 3);
        assert!(plan
            .sql
            .contains("ALTER ROLE \"stud_a\" WITH LOGIN CREATEDB NOSUPERUSER NOCREATEROLE;"));
        assert!(plan
            .sql
            .contains("REVOKE CONNECT ON DATABASE \"lab_db_1\" FROM PUBLIC;"));
        assert!(plan
            .sql
            .contains("REVOKE CONNECT ON DATABASE \"lab_db_2\" FROM PUBLIC;"));
        assert!(!plan.sql.contains("DATABASE \"postgres\""));
    }

    #[test]
    fn student_setup_postgres_allows_empty_logins_when_revoking_databases_and_rejects_both_empty() {
        // 1. Valid: empty logins + selected databases to close
        let req_only_dbs: StudentSetupRequest = serde_json::from_value(serde_json::json!({
            "logins": [],
            "revokePublicConnectDatabases": ["shopdb", "ShopDB", "shopdb", "postgres", "template1"]
        }))
        .unwrap();
        let plan = build_student_setup_plan(DbEngine::Postgres, &req_only_dbs, "postgres", &[])
            .unwrap();
        assert!(plan.affected_logins.is_empty());
        assert_eq!(plan.affected_logins_count, 0);
        assert_eq!(plan.skipped_logins_count, 0);
        assert_eq!(plan.revoked_databases, vec!["shopdb", "ShopDB"]);
        assert_eq!(plan.revoked_databases_count, 2);
        assert_eq!(plan.total_statements_count, 2);
        assert_eq!(
            plan.statements,
            vec![
                "REVOKE CONNECT ON DATABASE \"shopdb\" FROM PUBLIC;",
                "REVOKE CONNECT ON DATABASE \"ShopDB\" FROM PUBLIC;"
            ]
        );

        // 2. Invalid: both logins and revokePublicConnectDatabases empty -> InvalidConfig (400)
        let empty_err = build_student_setup_plan(
            DbEngine::Postgres,
            &StudentSetupRequest {
                role_name: None,
                target_logins: vec![],
                remove_db_creator: true,
                grant_create_any_db: true,
                deny_view_any_db: false,
                revoke_public_connect_databases: vec![],
            },
            "postgres",
            &[],
        )
        .expect_err("empty logins and empty databases must fail validation");
        assert!(matches!(empty_err, DbError::InvalidConfig(_)));

        // 3. Invalid: empty logins and only system databases -> InvalidConfig (400)
        let sys_only_err = build_student_setup_plan(
            DbEngine::Postgres,
            &StudentSetupRequest {
                role_name: None,
                target_logins: vec![],
                remove_db_creator: true,
                grant_create_any_db: true,
                deny_view_any_db: false,
                revoke_public_connect_databases: vec!["postgres".into(), "template1".into()],
            },
            "postgres",
            &[],
        )
        .expect_err("only system databases without logins must fail validation");
        assert!(matches!(sys_only_err, DbError::InvalidConfig(_)));
    }

    #[test]
    fn role_deletable_blocks_system_roles_and_current_user() {
        assert!(!is_role_deletable(DbEngine::Mssql, "sa", "SQL_LOGIN", "admin"));
        assert!(!is_role_deletable(DbEngine::Mssql, "sysadmin", "SERVER_ROLE", "sa"));
        assert!(!is_role_deletable(DbEngine::Mssql, "public", "SERVER_ROLE", "sa"));
        assert!(!is_role_deletable(DbEngine::Mssql, "db_accessadmin", "DATABASE_ROLE", "sa"));
        assert!(!is_role_deletable(DbEngine::Mssql, "dbo", "SQL_USER", "sa"));
        assert!(!is_role_deletable(DbEngine::Mssql, "guest", "SQL_USER", "sa"));
        assert!(!is_role_deletable(DbEngine::Mssql, "my_admin", "SQL_LOGIN", "MY_ADMIN"));
        assert!(is_role_deletable(DbEngine::Mssql, "student_01", "SQL_LOGIN", "sa"));

        assert!(!is_role_deletable(DbEngine::Postgres, "postgres", "LOGIN ROLE", "admin"));
        assert!(!is_role_deletable(DbEngine::Postgres, "pg_read_all_stats", "GROUP ROLE", "postgres"));
        assert!(!is_role_deletable(DbEngine::Postgres, "public", "GROUP ROLE", "postgres"));
        assert!(!is_role_deletable(DbEngine::Postgres, "teacher", "LOGIN ROLE", "teacher"));
        assert!(is_role_deletable(DbEngine::Postgres, "student_01", "LOGIN ROLE", "postgres"));
    }

    #[test]
    fn capabilities_compute_admin_visibility_and_drop_permissions() {
        let student_caps = ConnectionCapabilities {
            engine: DbEngine::Mssql,
            current_user: "test".into(),
            is_admin: false,
            can_create_db: true,
            can_drop_any_db: false,
            can_manage_roles: false,
            can_view_activity: false,
            owned_databases: vec!["test-test".into()],
            accessible_databases: vec!["master".into(), "test-test".into()],
        };
        assert!(!student_caps.can_access_admin_panel());
        assert!(student_caps.can_view_admin_databases());
        assert!(!student_caps.can_view_admin_roles());
        assert!(!student_caps.can_view_admin_activity());
        assert!(student_caps.can_drop_database("test-test", false));
        assert!(!student_caps.can_drop_database("test2", false));
        assert!(!student_caps.can_drop_database("master", true));

        let role_mgr_caps = ConnectionCapabilities {
            engine: DbEngine::Postgres,
            current_user: "teacher".into(),
            is_admin: false,
            can_create_db: false,
            can_drop_any_db: false,
            can_manage_roles: true,
            can_view_activity: false,
            owned_databases: vec![],
            accessible_databases: vec!["postgres".into()],
        };
        assert!(role_mgr_caps.can_access_admin_panel());
        assert!(!role_mgr_caps.can_view_admin_databases());
        assert!(role_mgr_caps.can_view_admin_roles());
        assert!(!role_mgr_caps.can_view_admin_activity());
    }
}
