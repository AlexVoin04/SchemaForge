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
    pub can_create_role: bool,
    pub is_disabled: bool,
    pub role_type: String,
    #[serde(default)]
    pub member_of: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_database: Option<String>,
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
    #[serde(default)]
    pub can_create_db: bool,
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
            .field("can_create_role", &self.can_create_role)
            .field("database", &self.database)
            .finish()
    }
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
            Ok(vec![stmt])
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
                } else if req.can_create_db {
                    stmts.push(format!("ALTER SERVER ROLE [dbcreator] ADD MEMBER {q_name};"));
                }
                if req.can_create_role && !req.is_superuser {
                    stmts.push(format!(
                        "ALTER SERVER ROLE [securityadmin] ADD MEMBER {q_name};"
                    ));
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_safe_create_and_drop_database_sql() {
        let pg_sql = build_create_database_sql(
            DbEngine::Postgres,
            &CreateDatabaseRequest {
                name: "lab_2026".to_string(),
                encoding: Some("UTF8".to_string()),
                collation: Some("C.UTF-8".to_string()),
                owner: Some("student".to_string()),
            },
        )
        .unwrap();
        assert_eq!(pg_sql.len(), 1);
        assert!(pg_sql[0].contains("CREATE DATABASE \"lab_2026\" WITH OWNER = \"student\""));
        assert!(pg_sql[0].contains("ENCODING = 'UTF8'"));
        assert!(pg_sql[0].contains("LC_COLLATE = 'C.UTF-8'"));

        let mssql_sql = build_create_database_sql(
            DbEngine::Mssql,
            &CreateDatabaseRequest {
                name: "lab_2026".to_string(),
                encoding: None,
                collation: Some("Cyrillic_General_CI_AS".to_string()),
                owner: Some("sa".to_string()),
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
            can_create_role: false,
            database: Some("college_db".to_string()),
        };

        let preview = build_create_role_sql(DbEngine::Postgres, &req, true).unwrap();
        assert!(preview[0].contains("PASSWORD '********'"));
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
}
