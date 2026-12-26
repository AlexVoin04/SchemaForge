use std::fmt;

use rand::seq::SliceRandom;
use rand::Rng;
use rust_xlsxwriter::{Format, Workbook};
use serde::{Deserialize, Serialize};

use crate::error::DbError;
use crate::models::{DbEngine, SecretString};
use crate::security::quote_identifier;

pub const MAX_BULK_CREATE_COUNT: u32 = 200;
pub const DEFAULT_TEMP_PASSWORD: &str = "Passw0rd";
pub const MASKED_PASSWORD: &str = "********";

// Visually distinct alphabets (no 0, O, o, 1, l, I; no Excel formula prefix chars)
const PW_UPPER: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ";
const PW_LOWER: &[u8] = b"abcdefghijkmnpqrstuvwxyz";
const PW_DIGITS: &[u8] = b"23456789";
const PW_SYMBOLS: &[u8] = b"!#$%*_";

fn default_one() -> u32 {
    1
}

fn default_separator() -> String {
    "-".to_string()
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PasswordMode {
    #[default]
    Random,
    Fixed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ConflictPolicy {
    #[default]
    Skip,
    Stop,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkCreateRolesRequest {
    pub group_name: String,
    pub count: u32,
    #[serde(default = "default_one")]
    pub start_number: u32,
    #[serde(default)]
    pub pad_width: Option<u8>,
    #[serde(default = "default_separator")]
    pub separator: String,
    #[serde(default)]
    pub password_mode: PasswordMode,
    #[serde(default)]
    pub fixed_password: Option<SecretString>,
    #[serde(default)]
    pub password_length: Option<usize>,
    #[serde(default)]
    pub on_conflict: ConflictPolicy,
    /// SQL Server: add created logins to `student_role` (bootstrapping it if missing).
    #[serde(default = "default_true")]
    pub assign_student_role: bool,
    /// SQL Server: grant `CREATE ANY DATABASE` directly (or via `student_role`).
    #[serde(default = "default_true")]
    pub grant_create_any_db: bool,
    /// SQL Server: `DENY VIEW ANY DATABASE`.
    #[serde(default)]
    pub deny_view_any_db: bool,
    /// SQL Server: `CHECK_POLICY = ON/OFF`.
    #[serde(default = "default_true")]
    pub check_policy: bool,
    /// SQL Server: `MUST_CHANGE, CHECK_POLICY = ON, CHECK_EXPIRATION = ON`.
    #[serde(default)]
    pub must_change_on_first_login: bool,
    /// PostgreSQL: `CREATEDB NOSUPERUSER NOCREATEROLE`.
    #[serde(default = "default_true")]
    pub can_create_db: bool,
    /// PostgreSQL: optional `CONNECTION LIMIT`.
    #[serde(default)]
    pub connection_limit: Option<i32>,
    /// Optional default database for SQL Server logins.
    #[serde(default)]
    pub database: Option<String>,
}

impl fmt::Debug for BulkCreateRolesRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("BulkCreateRolesRequest")
            .field("group_name", &self.group_name)
            .field("count", &self.count)
            .field("start_number", &self.start_number)
            .field("pad_width", &self.pad_width)
            .field("separator", &self.separator)
            .field("password_mode", &self.password_mode)
            .field(
                "fixed_password",
                &self.fixed_password.as_ref().map(|_| "[REDACTED]"),
            )
            .field("password_length", &self.password_length)
            .field("on_conflict", &self.on_conflict)
            .field("assign_student_role", &self.assign_student_role)
            .field("grant_create_any_db", &self.grant_create_any_db)
            .field("deny_view_any_db", &self.deny_view_any_db)
            .field("check_policy", &self.check_policy)
            .field("must_change_on_first_login", &self.must_change_on_first_login)
            .field("can_create_db", &self.can_create_db)
            .field("connection_limit", &self.connection_limit)
            .field("database", &self.database)
            .finish()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BulkCreateItemStatus {
    Created,
    Skipped,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkCreateRoleResultItem {
    pub index: usize,
    pub number: u32,
    pub login: String,
    pub status: BulkCreateItemStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerMetadata {
    pub engine: DbEngine,
    pub host: String,
    pub port: u16,
    pub server_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkCreateRolesResponse {
    pub group_name: String,
    pub server: ServerMetadata,
    pub created_count: usize,
    pub skipped_count: usize,
    pub error_count: usize,
    pub results: Vec<BulkCreateRoleResultItem>,
    pub sql_preview: String,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResetPasswordRequest {
    pub logins: Vec<String>,
    pub new_password: SecretString,
    #[serde(default)]
    pub must_change_on_first_login: bool,
    #[serde(default)]
    pub unlock: bool,
    #[serde(default)]
    pub confirm_privileged: bool,
}

impl fmt::Debug for ResetPasswordRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ResetPasswordRequest")
            .field("logins", &self.logins)
            .field("new_password", &"[REDACTED]")
            .field("must_change_on_first_login", &self.must_change_on_first_login)
            .field("unlock", &self.unlock)
            .field("confirm_privileged", &self.confirm_privileged)
            .finish()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ResetPasswordItemStatus {
    Ok,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResetPasswordItemResult {
    pub login: String,
    pub status: ResetPasswordItemStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResetPasswordResponse {
    pub ok: bool,
    pub succeeded_count: usize,
    pub failed_count: usize,
    pub results: Vec<ResetPasswordItemResult>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    pub sql_preview: String,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeOwnPasswordRequest {
    #[serde(alias = "currentPassword")]
    pub old_password: SecretString,
    pub new_password: SecretString,
}

impl fmt::Debug for ChangeOwnPasswordRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ChangeOwnPasswordRequest")
            .field("old_password", &"[REDACTED]")
            .field("new_password", &"[REDACTED]")
            .finish()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeOwnPasswordResponse {
    pub ok: bool,
    pub message: String,
    pub sql_preview: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialExportEntry {
    #[serde(default)]
    pub group_name: String,
    #[serde(default)]
    pub number: Option<u32>,
    pub login: String,
    pub password: String,
    #[serde(default)]
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportCredentialsXlsxRequest {
    #[serde(default)]
    pub server_name: String,
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: u16,
    pub engine: DbEngine,
    pub entries: Vec<CredentialExportEntry>,
}

/// Validates a group prefix used to generate student logins (e.g. `0706`, `IS-21`, `test0706`, `24.101`).
/// Allows letters (ASCII or Unicode), digits, `_`, `-`, and `.`. Rejects empty values,
/// whitespace, NUL bytes, control chars, `..` sequences, leading `.` or `-`, and SQL meta-chars.
pub fn validate_group_name(raw: &str) -> Result<String, DbError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(DbError::InvalidIdentifier(
            "Group name must not be empty".to_string(),
        ));
    }
    if trimmed.chars().count() > 64 {
        return Err(DbError::InvalidIdentifier(
            "Group name must be at most 64 characters".to_string(),
        ));
    }
    if trimmed.contains('\0') {
        return Err(DbError::InvalidIdentifier(
            "Group name must not contain NUL bytes".to_string(),
        ));
    }
    if trimmed.starts_with(['.', '-']) {
        return Err(DbError::InvalidIdentifier(
            "Group name must not start with '.' or '-'".to_string(),
        ));
    }
    if trimmed.contains("..") {
        return Err(DbError::InvalidIdentifier(
            "Group name must not contain '..'".to_string(),
        ));
    }
    if !trimmed
        .chars()
        .all(|c| c.is_alphanumeric() || matches!(c, '_' | '-' | '.'))
    {
        return Err(DbError::InvalidIdentifier(
            "Group name may only contain letters, digits, '_', '-', and '.'".to_string(),
        ));
    }
    Ok(trimmed.to_string())
}

/// Sanitizes a group name for use inside an ASCII HTTP `Content-Disposition` filename stem.
/// Preserves ASCII letters/digits, `_`, `-`, and single `.`, removes path separators and `..`,
/// strips leading `.`/`-` and trailing `.`, and falls back to `"group"` if empty.
pub fn sanitize_export_group_stem(raw: &str) -> String {
    let mut stem: String = raw
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.') {
                c
            } else {
                '_'
            }
        })
        .collect();
    while stem.contains("..") {
        stem = stem.replace("..", "_");
    }
    let stem = stem
        .trim_start_matches(['.', '_', '-'])
        .trim_end_matches('.')
        .chars()
        .take(48)
        .collect::<String>();
    if stem.is_empty() {
        "group".to_string()
    } else {
        stem
    }
}

/// Validates the separator placed between group name and sequence number.
pub fn validate_separator(raw: &str) -> Result<String, DbError> {
    if raw.chars().count() > 4 {
        return Err(DbError::InvalidConfig(
            "Separator must be at most 4 characters".to_string(),
        ));
    }
    if !raw.chars().all(|c| matches!(c, '-' | '_' | '.')) {
        return Err(DbError::InvalidConfig(
            "Separator may only contain '-', '_' or '.'".to_string(),
        ));
    }
    Ok(raw.to_string())
}

/// Validates that a password is non-empty and contains no NUL bytes.
pub fn validate_password_value(raw: &str, label: &str) -> Result<(), DbError> {
    if raw.is_empty() {
        return Err(DbError::InvalidConfig(format!("{label} must not be empty")));
    }
    if raw.contains('\0') {
        return Err(DbError::InvalidConfig(format!(
            "{label} must not contain NUL bytes"
        )));
    }
    if raw.len() > 256 {
        return Err(DbError::InvalidConfig(format!(
            "{label} is too long (maximum 256 bytes)"
        )));
    }
    Ok(())
}

/// Strictly escapes a password literal for DDL statements (no bind params supported in DDL).
/// Rejects NUL bytes, doubles single quotes, and wraps in `N'...'` (SQL Server) or `'...'` (PostgreSQL).
pub fn quote_password_literal(engine: DbEngine, raw: &str) -> Result<String, DbError> {
    if raw.contains('\0') {
        return Err(DbError::InvalidConfig(
            "Password must not contain NUL bytes".to_string(),
        ));
    }
    let escaped = raw.replace('\'', "''");
    Ok(match engine {
        DbEngine::Postgres => format!("'{escaped}'"),
        DbEngine::Mssql => format!("N'{escaped}'"),
    })
}

/// Replaces accidental occurrences of a plaintext password inside an error string.
pub fn sanitize_secret_from_message(msg: &str, secrets: &[&str]) -> String {
    let mut cleaned = msg.to_string();
    for secret in secrets {
        if !secret.is_empty() && cleaned.contains(secret) {
            cleaned = cleaned.replace(secret, MASKED_PASSWORD);
        }
    }
    cleaned
}

/// Determines the zero-padding width for generated student account numbers.
/// When `pad_width` is `None`, uses at least 2 digits (`01..99`) and auto-expands for `>= 100` (`001..`).
pub fn resolve_pad_width(start_number: u32, count: u32, pad_width: Option<u8>) -> u8 {
    if let Some(w) = pad_width {
        return w.clamp(1, 6);
    }
    let end = start_number.saturating_add(count.saturating_sub(1));
    let digits = end.to_string().len() as u8;
    digits.max(2)
}

/// Generates `(number, login)` pairs for a student group batch.
pub fn generate_group_logins(
    group_name: &str,
    start_number: u32,
    count: u32,
    pad_width: Option<u8>,
    separator: &str,
) -> Result<Vec<(u32, String)>, DbError> {
    let clean_group = validate_group_name(group_name)?;
    let clean_sep = validate_separator(separator)?;
    if count == 0 || count > MAX_BULK_CREATE_COUNT {
        return Err(DbError::InvalidConfig(format!(
            "Account count must be between 1 and {MAX_BULK_CREATE_COUNT}"
        )));
    }
    let start = start_number.max(1);
    let width = resolve_pad_width(start, count, pad_width) as usize;
    let mut out = Vec::with_capacity(count as usize);
    for offset in 0..count {
        let num = start.checked_add(offset).ok_or_else(|| {
            DbError::InvalidConfig("Sequence number overflow".to_string())
        })?;
        let login = format!("{clean_group}{clean_sep}{num:0width$}");
        out.push((num, login));
    }
    Ok(out)
}

/// Generates a cryptographically strong, readable password suitable for printing/handouts.
/// - Includes at least 1 uppercase, 1 lowercase, 1 digit, and 1 safe symbol (`! # $ % * _`)
/// - Excludes visually ambiguous characters (`0`, `O`, `o`, `1`, `l`, `I`)
/// - Never starts with `=`, `+`, `-`, `@` (Excel formula injection safe)
pub fn generate_secure_password(length: usize) -> String {
    let len = length.clamp(8, 32);
    let mut rng = rand::rng();

    let mut all_chars: Vec<u8> =
        Vec::with_capacity(PW_UPPER.len() + PW_LOWER.len() + PW_DIGITS.len() + PW_SYMBOLS.len());
    all_chars.extend_from_slice(PW_UPPER);
    all_chars.extend_from_slice(PW_LOWER);
    all_chars.extend_from_slice(PW_DIGITS);
    all_chars.extend_from_slice(PW_SYMBOLS);

    let mut chars: Vec<char> = Vec::with_capacity(len);
    chars.push(PW_UPPER[rng.random_range(0..PW_UPPER.len())] as char);
    chars.push(PW_LOWER[rng.random_range(0..PW_LOWER.len())] as char);
    chars.push(PW_DIGITS[rng.random_range(0..PW_DIGITS.len())] as char);
    chars.push(PW_SYMBOLS[rng.random_range(0..PW_SYMBOLS.len())] as char);

    while chars.len() < len {
        chars.push(all_chars[rng.random_range(0..all_chars.len())] as char);
    }

    chars.shuffle(&mut rng);

    // Defense-in-depth: never start with Excel formula triggers
    if matches!(chars[0], '=' | '+' | '-' | '@') {
        if let Some(pos) = chars
            .iter()
            .position(|c| !matches!(c, '=' | '+' | '-' | '@'))
        {
            chars.swap(0, pos);
        }
    }

    chars.into_iter().collect()
}

/// Idempotent SQL Server bootstrap for `student_role` with `CREATE ANY DATABASE`.
pub fn build_student_role_bootstrap_sql(role_name: &str) -> Result<Vec<String>, DbError> {
    let trimmed = role_name.trim();
    let q_role = quote_identifier(DbEngine::Mssql, trimmed)?;
    let role_lit = quote_password_literal(DbEngine::Mssql, trimmed)?;
    Ok(vec![
        format!(
            "IF NOT EXISTS (SELECT 1 FROM sys.server_principals WHERE type = 'R' AND name = {role_lit}) CREATE SERVER ROLE {q_role};"
        ),
        format!("GRANT CREATE ANY DATABASE TO {q_role};"),
    ])
}

/// Builds DDL statements for creating a single student login/role inside a bulk-create batch.
/// When `redact_password` is true, substitutes `********` for safe UI previews/logs.
pub fn build_bulk_role_sql(
    engine: DbEngine,
    login: &str,
    password: &str,
    req: &BulkCreateRolesRequest,
    redact_password: bool,
) -> Result<Vec<String>, DbError> {
    let q_login = quote_identifier(engine, login.trim())?;
    if !redact_password {
        validate_password_value(password, "Password")?;
    }
    let shown = if redact_password {
        MASKED_PASSWORD
    } else {
        password
    };
    let pwd_lit = quote_password_literal(engine, shown)?;

    match engine {
        DbEngine::Postgres => {
            let mut opts = vec![
                "LOGIN".to_string(),
                "NOSUPERUSER".to_string(),
                "NOCREATEROLE".to_string(),
                if req.can_create_db {
                    "CREATEDB"
                } else {
                    "NOCREATEDB"
                }
                .to_string(),
            ];
            if let Some(limit) = req.connection_limit {
                let clamped = limit.clamp(-1, 10_000);
                opts.push(format!("CONNECTION LIMIT {clamped}"));
            }
            opts.push(format!("PASSWORD {pwd_lit}"));
            Ok(vec![format!("CREATE ROLE {q_login} WITH {};", opts.join(" "))])
        }
        DbEngine::Mssql => {
            let mut stmts = Vec::new();
            let mut opts = vec![format!("PASSWORD = {pwd_lit}")];
            if req.must_change_on_first_login {
                opts.push("MUST_CHANGE".to_string());
            }
            let mut create_sql = format!("CREATE LOGIN {q_login} WITH {}", opts.join(" "));
            if req.must_change_on_first_login {
                create_sql.push_str(", CHECK_POLICY = ON, CHECK_EXPIRATION = ON");
            } else {
                create_sql.push_str(&format!(
                    ", CHECK_POLICY = {}, CHECK_EXPIRATION = OFF",
                    if req.check_policy { "ON" } else { "OFF" }
                ));
            }
            if let Some(db) = req
                .database
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let q_db = quote_identifier(engine, db)?;
                create_sql.push_str(&format!(", DEFAULT_DATABASE = {q_db}"));
            }
            create_sql.push(';');
            stmts.push(create_sql);

            if req.assign_student_role {
                stmts.push(format!(
                    "ALTER SERVER ROLE [student_role] ADD MEMBER {q_login};"
                ));
            }
            if req.grant_create_any_db && !req.assign_student_role {
                stmts.push(format!("GRANT CREATE ANY DATABASE TO {q_login};"));
            }
            if req.deny_view_any_db {
                stmts.push(format!("DENY VIEW ANY DATABASE TO {q_login};"));
            }
            Ok(stmts)
        }
    }
}

/// Builds DDL statements for an administrator resetting a user's password.
/// When `redact_password` is true, substitutes `********` for safe UI previews/logs.
pub fn build_reset_password_sql(
    engine: DbEngine,
    login: &str,
    new_password: &str,
    must_change_on_first_login: bool,
    unlock: bool,
    redact_password: bool,
) -> Result<Vec<String>, DbError> {
    let q_login = quote_identifier(engine, login.trim())?;
    if !redact_password {
        validate_password_value(new_password, "New password")?;
    }
    let shown = if redact_password {
        MASKED_PASSWORD
    } else {
        new_password
    };
    let pwd_lit = quote_password_literal(engine, shown)?;

    match engine {
        DbEngine::Postgres => Ok(vec![format!("ALTER ROLE {q_login} WITH PASSWORD {pwd_lit};")]),
        DbEngine::Mssql => {
            if must_change_on_first_login {
                let unlock_clause = if unlock { " UNLOCK" } else { "" };
                Ok(vec![format!(
                    "ALTER LOGIN {q_login} WITH PASSWORD = {pwd_lit} MUST_CHANGE{unlock_clause}, CHECK_POLICY = ON, CHECK_EXPIRATION = ON;"
                )])
            } else {
                let unlock_clause = if unlock { " UNLOCK" } else { "" };
                Ok(vec![format!(
                    "ALTER LOGIN {q_login} WITH PASSWORD = {pwd_lit}{unlock_clause};"
                )])
            }
        }
    }
}

/// Builds DDL statement for a user changing their own password.
pub fn build_change_own_password_sql(
    engine: DbEngine,
    current_user: &str,
    old_password: &str,
    new_password: &str,
    redact_password: bool,
) -> Result<String, DbError> {
    let q_user = quote_identifier(engine, current_user.trim())?;
    if !redact_password {
        validate_password_value(old_password, "Current password")?;
        validate_password_value(new_password, "New password")?;
    }
    let new_shown = if redact_password {
        MASKED_PASSWORD
    } else {
        new_password
    };
    let new_lit = quote_password_literal(engine, new_shown)?;

    match engine {
        DbEngine::Postgres => Ok(format!("ALTER ROLE {q_user} WITH PASSWORD {new_lit};")),
        DbEngine::Mssql => {
            let old_shown = if redact_password {
                MASKED_PASSWORD
            } else {
                old_password
            };
            let old_lit = quote_password_literal(engine, old_shown)?;
            Ok(format!(
                "ALTER LOGIN {q_user} WITH PASSWORD = {new_lit} OLD_PASSWORD = {old_lit};"
            ))
        }
    }
}

/// Returns a helpful human-readable message for common SQL Server password policy errors.
pub fn describe_mssql_password_error(code: i32, raw_msg: &str) -> String {
    match code {
        15118 => format!("Пароль не прошёл проверку сложности SQL Server (ошибка 15118): добавьте заглавные/строчные буквы, цифры и спецсимволы. Детали: {raw_msg}"),
        15116 => format!("Пароль слишком короткий по политике SQL Server (ошибка 15116). Детали: {raw_msg}"),
        15115 => format!("Пароль слишком длинный по политике SQL Server (ошибка 15115). Детали: {raw_msg}"),
        15117 => format!("Пароль недавно использовался и отклонён политикой SQL Server (ошибка 15117). Детали: {raw_msg}"),
        15121 => format!("Текущий пароль указан неверно (ошибка 15121). Детали: {raw_msg}"),
        15128 => format!("Параметр CHECK_EXPIRATION / CHECK_POLICY несовместим с текущим состоянием логина (ошибка 15128). Детали: {raw_msg}"),
        18487 => "Срок действия пароля истёк (ошибка 18487). Временно сбросьте пароль без MUST_CHANGE или смените его через SSMS.".to_string(),
        18488 => "Требуется смена пароля (ошибка 18488). Временно сбросьте пароль без MUST_CHANGE или смените его через SSMS.".to_string(),
        _ => raw_msg.to_string(),
    }
}

/// Returns `true` when a SQL Server `DbError` indicates that `OLD_PASSWORD` did not match
/// during `ALTER LOGIN ... WITH PASSWORD = ... OLD_PASSWORD = ...` (SQL Server error 15121).
pub fn is_mssql_invalid_old_password_error(err: &DbError) -> bool {
    match err {
        DbError::QueryFailed {
            code: Some(code),
            message,
            ..
        } => {
            if code == "15121" {
                return true;
            }
            let lower = message.to_ascii_lowercase();
            lower.contains("old password") || lower.contains("password is incorrect")
        }
        DbError::AuthenticationFailed(_) => true,
        _ => false,
    }
}

/// Neutralizes Excel formula injection in plain text cells if a value begins with `=`, `+`, `-`, `@`.
fn neutralize_formula(raw: &str) -> String {
    if raw.starts_with(['=', '+', '-', '@']) {
        format!("'{raw}")
    } else {
        raw.to_string()
    }
}

/// Generates an in-memory `.xlsx` workbook with credentials (never touches disk).
pub fn export_credentials_xlsx_bytes(
    req: &ExportCredentialsXlsxRequest,
) -> Result<Vec<u8>, DbError> {
    let mut workbook = Workbook::new();
    let worksheet = workbook.add_worksheet();
    let _ = worksheet.set_name("Credentials");

    let header_fmt = Format::new()
        .set_bold()
        .set_background_color(0xE2E8F0)
        .set_font_color(0x0F172A);
    let text_fmt = Format::new();

    let headers = [
        "Группа",
        "№",
        "Логин",
        "Пароль",
        "СУБД",
        "Сервер (название)",
        "Хост / IP",
        "Порт",
        "Строка подключения",
        "Примечание",
    ];

    let mut col_widths: [usize; 10] = headers.map(|h| h.chars().count() + 2);

    for (col, title) in headers.iter().enumerate() {
        worksheet
            .write_string_with_format(0, col as u16, *title, &header_fmt)
            .map_err(|e| DbError::Internal(format!("XLSX header write failed: {e}")))?;
    }
    let _ = worksheet.set_freeze_panes(1, 0);

    let engine_label = match req.engine {
        DbEngine::Postgres => "PostgreSQL",
        DbEngine::Mssql => "SQL Server",
    };
    let conn_str = match req.engine {
        DbEngine::Postgres => format!("{}:{}", req.host.trim(), req.port),
        DbEngine::Mssql => format!("{},{}", req.host.trim(), req.port),
    };

    for (idx, entry) in req.entries.iter().enumerate() {
        let row = (idx + 1) as u32;
        let num_str = entry.number.map(|n| n.to_string()).unwrap_or_default();
        let port_str = if req.port > 0 {
            req.port.to_string()
        } else {
            String::new()
        };

        let values = [
            neutralize_formula(entry.group_name.trim()),
            num_str,
            neutralize_formula(entry.login.trim()),
            entry.password.clone(),
            engine_label.to_string(),
            neutralize_formula(req.server_name.trim()),
            neutralize_formula(req.host.trim()),
            port_str,
            neutralize_formula(&conn_str),
            neutralize_formula(entry.note.trim()),
        ];

        for (col, val) in values.iter().enumerate() {
            let char_len = val.chars().count() + 2;
            if char_len > col_widths[col] {
                col_widths[col] = char_len.min(48);
            }
            if col == 1 {
                if let Some(n) = entry.number {
                    worksheet
                        .write_number(row, col as u16, f64::from(n))
                        .map_err(|e| DbError::Internal(format!("XLSX write failed: {e}")))?;
                    continue;
                }
            }
            if col == 7 && req.port > 0 {
                worksheet
                    .write_number(row, col as u16, f64::from(req.port))
                    .map_err(|e| DbError::Internal(format!("XLSX write failed: {e}")))?;
                continue;
            }
            // Write strings explicitly so passwords are never parsed as numbers or formulas
            worksheet
                .write_string_with_format(row, col as u16, val, &text_fmt)
                .map_err(|e| DbError::Internal(format!("XLSX write failed: {e}")))?;
        }
    }

    for (col, width) in col_widths.iter().enumerate() {
        let _ = worksheet.set_column_width(col as u16, (*width).max(8) as f64);
    }

    workbook
        .save_to_buffer()
        .map_err(|e| DbError::Internal(format!("XLSX buffer serialization failed: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_group_logins_with_auto_and_explicit_padding() {
        let list = generate_group_logins("0706", 1, 24, None, "-").unwrap();
        assert_eq!(list.len(), 24);
        assert_eq!(list[0], (1, "0706-01".to_string()));
        assert_eq!(list[23], (24, "0706-24".to_string()));

        let overflow = generate_group_logins("0706", 98, 5, None, "-").unwrap();
        assert_eq!(
            overflow,
            vec![
                (98, "0706-098".to_string()),
                (99, "0706-099".to_string()),
                (100, "0706-100".to_string()),
                (101, "0706-101".to_string()),
                (102, "0706-102".to_string()),
            ]
        );

        let custom_pad = generate_group_logins("IS-21", 1, 3, Some(3), "_").unwrap();
        assert_eq!(custom_pad[0].1, "IS-21_001");
        assert_eq!(custom_pad[2].1, "IS-21_003");
    }

    #[test]
    fn validates_group_name_and_escapes_passwords() {
        assert!(validate_group_name("0706").is_ok());
        assert!(validate_group_name("IS-21").is_ok());
        assert!(validate_group_name("test_0706").is_ok());
        assert!(validate_group_name("ИСП-21").is_ok());
        assert!(validate_group_name("24.101").is_ok());
        assert!(validate_group_name("24.101-01").is_ok());
        assert!(validate_group_name("24.101_a").is_ok());
        assert!(validate_group_name("").is_err());
        assert!(validate_group_name("   ").is_err());
        assert!(validate_group_name("bad name").is_err());
        assert!(validate_group_name("grp;DROP").is_err());
        assert!(validate_group_name("grp'x").is_err());
        assert!(validate_group_name("24..101").is_err());
        assert!(validate_group_name("../evil").is_err());
        assert!(validate_group_name("..\\evil").is_err());
        assert!(validate_group_name("24/101").is_err());
        assert!(validate_group_name(".hidden").is_err());
        assert!(validate_group_name("-leading").is_err());
        assert!(validate_group_name("bad\0name").is_err());
        assert!(validate_group_name(&"a".repeat(65)).is_err());

        let dotted_logins = generate_group_logins("24.101", 1, 4, None, "-").unwrap();
        assert_eq!(
            dotted_logins,
            vec![
                (1, "24.101-01".to_string()),
                (2, "24.101-02".to_string()),
                (3, "24.101-03".to_string()),
                (4, "24.101-04".to_string()),
            ]
        );

        assert_eq!(sanitize_export_group_stem("24.101"), "24.101");
        assert_eq!(sanitize_export_group_stem("24.101-01"), "24.101-01");
        assert_eq!(sanitize_export_group_stem("24..101"), "24_101");
        assert_eq!(sanitize_export_group_stem("../evil"), "evil");
        assert_eq!(sanitize_export_group_stem("..\\evil"), "evil");
        assert_eq!(sanitize_export_group_stem(".hidden"), "hidden");
        assert_eq!(sanitize_export_group_stem("-leading"), "leading");
        assert_eq!(sanitize_export_group_stem("24.101."), "24.101");
        assert_eq!(sanitize_export_group_stem("../.."), "group");
        assert_eq!(sanitize_export_group_stem(""), "group");

        assert_eq!(
            quote_password_literal(DbEngine::Mssql, "P@ss'w0rd").unwrap(),
            "N'P@ss''w0rd'"
        );
        assert_eq!(
            quote_password_literal(DbEngine::Postgres, "P@ss'w0rd").unwrap(),
            "'P@ss''w0rd'"
        );
        assert!(quote_password_literal(DbEngine::Mssql, "bad\0pwd").is_err());
        assert!(validate_password_value("bad\0pwd", "Password").is_err());
        assert!(validate_password_value("", "Password").is_err());
    }

    #[test]
    fn secure_password_generator_meets_complexity_and_safety_rules() {
        for len in [8usize, 10, 12, 16, 32] {
            for _ in 0..25 {
                let pw = generate_secure_password(len);
                assert_eq!(pw.len(), len);
                assert!(pw.chars().any(|c| PW_UPPER.contains(&(c as u8))));
                assert!(pw.chars().any(|c| PW_LOWER.contains(&(c as u8))));
                assert!(pw.chars().any(|c| PW_DIGITS.contains(&(c as u8))));
                assert!(pw.chars().any(|c| PW_SYMBOLS.contains(&(c as u8))));
                for forbidden in ['0', 'O', 'o', '1', 'l', 'I'] {
                    assert!(!pw.contains(forbidden), "forbidden char '{forbidden}' in {pw}");
                }
                assert!(!pw.starts_with(['=', '+', '-', '@']), "formula prefix in {pw}");
            }
        }
    }

    #[test]
    fn sql_builders_handle_mssql_options_pg_and_redact_passwords() {
        let secret = "S3cret'Pass!";
        let req = BulkCreateRolesRequest {
            group_name: "0706".into(),
            count: 2,
            start_number: 1,
            pad_width: None,
            separator: "-".into(),
            password_mode: PasswordMode::Fixed,
            fixed_password: Some(SecretString::new(secret)),
            password_length: None,
            on_conflict: ConflictPolicy::Skip,
            assign_student_role: true,
            grant_create_any_db: true,
            deny_view_any_db: true,
            check_policy: true,
            must_change_on_first_login: true,
            can_create_db: true,
            connection_limit: Some(5),
            database: None,
        };

        let mssql_preview =
            build_bulk_role_sql(DbEngine::Mssql, "0706-01", secret, &req, true).unwrap();
        let preview_joined = mssql_preview.join("\n");
        assert!(preview_joined.contains("N'********'"));
        assert!(!preview_joined.contains(secret));
        assert!(preview_joined.contains("MUST_CHANGE, CHECK_POLICY = ON, CHECK_EXPIRATION = ON"));
        assert!(preview_joined.contains("ALTER SERVER ROLE [student_role] ADD MEMBER [0706-01];"));
        assert!(preview_joined.contains("DENY VIEW ANY DATABASE TO [0706-01];"));

        let mssql_real =
            build_bulk_role_sql(DbEngine::Mssql, "0706-01", secret, &req, false).unwrap();
        assert!(mssql_real[0].contains("N'S3cret''Pass!'"));

        let pg_preview =
            build_bulk_role_sql(DbEngine::Postgres, "0706-01", secret, &req, true).unwrap();
        assert!(pg_preview[0].contains("CREATEDB"));
        assert!(pg_preview[0].contains("CONNECTION LIMIT 5"));
        assert!(pg_preview[0].contains("PASSWORD '********'"));
        assert!(!pg_preview[0].contains(secret));

        // Reset password SQL
        let reset_mssql =
            build_reset_password_sql(DbEngine::Mssql, "0706-01", secret, true, true, false)
                .unwrap();
        assert_eq!(
            reset_mssql[0],
            "ALTER LOGIN [0706-01] WITH PASSWORD = N'S3cret''Pass!' MUST_CHANGE UNLOCK, CHECK_POLICY = ON, CHECK_EXPIRATION = ON;"
        );

        let reset_mssql_preview =
            build_reset_password_sql(DbEngine::Mssql, "0706-01", secret, false, true, true)
                .unwrap();
        assert_eq!(
            reset_mssql_preview[0],
            "ALTER LOGIN [0706-01] WITH PASSWORD = N'********' UNLOCK;"
        );

        let reset_pg =
            build_reset_password_sql(DbEngine::Postgres, "0706-01", secret, false, false, false)
                .unwrap();
        assert_eq!(
            reset_pg[0],
            "ALTER ROLE \"0706-01\" WITH PASSWORD 'S3cret''Pass!';"
        );

        let dotted_mssql =
            build_bulk_role_sql(DbEngine::Mssql, "24.101-01", secret, &req, true).unwrap();
        assert!(dotted_mssql[0].starts_with("CREATE LOGIN [24.101-01] WITH "));
        assert!(dotted_mssql
            .iter()
            .any(|s| s == "ALTER SERVER ROLE [student_role] ADD MEMBER [24.101-01];"));
        let dotted_pg =
            build_bulk_role_sql(DbEngine::Postgres, "24.101-01", secret, &req, true).unwrap();
        assert!(dotted_pg[0].starts_with("CREATE ROLE \"24.101-01\" WITH "));
    }

    #[test]
    fn exports_valid_in_memory_xlsx_workbook() {
        let req = ExportCredentialsXlsxRequest {
            server_name: "ЕГОР SQL Server".into(),
            host: "10.0.0.5".into(),
            port: 27433,
            engine: DbEngine::Mssql,
            entries: vec![
                CredentialExportEntry {
                    group_name: "0706".into(),
                    number: Some(1),
                    login: "0706-01".into(),
                    password: "=Safe!234Ab".into(),
                    note: "Сменить при входе".into(),
                },
                CredentialExportEntry {
                    group_name: "0706".into(),
                    number: Some(2),
                    login: "0706-02".into(),
                    password: "Passw0rd".into(),
                    note: "".into(),
                },
            ],
        };
        let bytes = export_credentials_xlsx_bytes(&req).unwrap();
        assert!(bytes.len() > 1000);
        // Valid ZIP / XLSX magic header (PK\x03\x04)
        assert_eq!(&bytes[..4], b"PK\x03\x04");
    }

    #[test]
    fn change_own_password_sql_validates_non_empty_old_and_enforces_mssql_old_password() {
        let old_secret = "Old$ecret'123";
        let new_secret = "New$ecret'456";

        // Empty current password rejected for both PostgreSQL and SQL Server
        assert!(build_change_own_password_sql(DbEngine::Postgres, "student", "", new_secret, false).is_err());
        assert!(build_change_own_password_sql(DbEngine::Mssql, "student", "", new_secret, false).is_err());
        assert!(build_change_own_password_sql(DbEngine::Postgres, "student", old_secret, "", false).is_err());

        // SQL Server strictly emits OLD_PASSWORD clause (never admin form without OLD_PASSWORD)
        let mssql_sql =
            build_change_own_password_sql(DbEngine::Mssql, "student", old_secret, new_secret, false)
                .unwrap();
        assert_eq!(
            mssql_sql,
            "ALTER LOGIN [student] WITH PASSWORD = N'New$ecret''456' OLD_PASSWORD = N'Old$ecret''123';"
        );

        let mssql_preview =
            build_change_own_password_sql(DbEngine::Mssql, "student", old_secret, new_secret, true)
                .unwrap();
        assert_eq!(
            mssql_preview,
            "ALTER LOGIN [student] WITH PASSWORD = N'********' OLD_PASSWORD = N'********';"
        );
        assert!(!mssql_preview.contains(old_secret));
        assert!(!mssql_preview.contains(new_secret));

        // PostgreSQL redacted preview never leaks passwords
        let pg_preview = build_change_own_password_sql(
            DbEngine::Postgres,
            "student",
            old_secret,
            new_secret,
            true,
        )
        .unwrap();
        assert_eq!(pg_preview, "ALTER ROLE \"student\" WITH PASSWORD '********';");
        assert!(!pg_preview.contains(old_secret));
        assert!(!pg_preview.contains(new_secret));

        // SQL Server error 15121 is recognized as invalid old password; unrelated code is not
        let err_15121 = DbError::QueryFailed {
            message: "An error occurred during decryption.".to_string(),
            code: Some("15121".to_string()),
            detail: None,
            hint: None,
            position: None,
            line: None,
            column: None,
        };
        assert!(is_mssql_invalid_old_password_error(&err_15121));

        let err_15118 = DbError::QueryFailed {
            message: "Password validation failed.".to_string(),
            code: Some("15118".to_string()),
            detail: None,
            hint: None,
            position: None,
            line: None,
            column: None,
        };
        assert!(!is_mssql_invalid_old_password_error(&err_15118));

        // Sanitizer strips both old and new secrets from error messages
        let leaked = format!("Failed for '{old_secret}' -> '{new_secret}'");
        let sanitized = sanitize_secret_from_message(&leaked, &[old_secret, new_secret]);
        assert!(!sanitized.contains(old_secret));
        assert!(!sanitized.contains(new_secret));
        assert_eq!(sanitized, "Failed for '********' -> '********'");

        // Debug redaction and JSON alias support for ChangeOwnPasswordRequest
        let req_alias: ChangeOwnPasswordRequest = serde_json::from_str(
            r#"{"currentPassword":"OldSecretVal","newPassword":"NewSecretVal"}"#,
        )
        .unwrap();
        let dbg = format!("{req_alias:?}");
        assert!(!dbg.contains("OldSecretVal"));
        assert!(!dbg.contains("NewSecretVal"));
        assert!(dbg.contains("[REDACTED]"));
    }
}
