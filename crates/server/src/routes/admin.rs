use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::header::{CACHE_CONTROL, CONTENT_DISPOSITION, CONTENT_TYPE};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use chrono::Local;
use serde::{Deserialize, Serialize};

use schemaforge_db_core::{
    build_bulk_role_sql, build_change_own_password_sql, build_create_database_sql,
    build_create_role_sql, build_drop_database_sql, build_drop_role_sql, build_permission_sql,
    build_reset_password_sql, build_student_role_bootstrap_sql, build_student_setup_plan,
    describe_mssql_password_error, export_credentials_xlsx_bytes, generate_group_logins,
    generate_secure_password, is_mssql_invalid_old_password_error, is_role_deletable,
    is_system_role, sanitize_export_group_stem, sanitize_secret_from_message,
    validate_password_value, ActivitySession, BulkCreateItemStatus, BulkCreateRoleResultItem,
    BulkCreateRolesRequest, BulkCreateRolesResponse, ChangeOwnPasswordRequest,
    ChangeOwnPasswordResponse, ConflictPolicy, ConnectionCapabilities, CreateDatabaseRequest,
    CreateRoleRequest, DatabaseDriver, DbEngine, DbError, DropDatabaseRequest, DropRoleRequest,
    ExportCredentialsXlsxRequest, PasswordMode, PermissionEntry, PermissionRequest,
    ResetPasswordItemResult, ResetPasswordItemStatus, ResetPasswordRequest, ResetPasswordResponse,
    RoleInfo, ServerMetadata, StudentSetupApplyResponse, StudentSetupPreviewResponse,
    StudentSetupRequest,
};

use crate::auth::extract_session_token;
use crate::error::ApiError;
use crate::routes::metadata::DatabaseQuery;
use crate::session::ConnectionSummary;
use crate::AppState;

async fn require_driver(
    state: &AppState,
    headers: &HeaderMap,
    conn_id: &str,
) -> Result<Arc<dyn DatabaseDriver>, ApiError> {
    let token = extract_session_token(headers)
        .ok_or_else(|| ApiError::unauthorized("No active session"))?;
    state
        .sessions
        .get_driver(&token, conn_id)
        .await
        .ok_or_else(|| ApiError::not_found("Connection not found in current session"))
}

async fn require_connection(
    state: &AppState,
    headers: &HeaderMap,
    conn_id: &str,
) -> Result<(ConnectionSummary, Arc<dyn DatabaseDriver>), ApiError> {
    let token = extract_session_token(headers)
        .ok_or_else(|| ApiError::unauthorized("No active session"))?;
    state
        .sessions
        .get_connection(&token, conn_id)
        .await
        .ok_or_else(|| ApiError::not_found("Connection not found in current session"))
}

fn no_store_json<T: Serialize>(value: T) -> Response {
    let mut resp = Json(value).into_response();
    resp.headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    resp
}

fn format_credential_db_error(engine: DbEngine, err: &DbError, secrets: &[&str]) -> String {
    let raw = match (engine, err) {
        (
            DbEngine::Mssql,
            DbError::QueryFailed {
                message,
                code: Some(code_str),
                ..
            },
        ) => {
            if let Ok(code_num) = code_str.parse::<i32>() {
                describe_mssql_password_error(code_num, message)
            } else {
                message.clone()
            }
        }
        (_, other) => other.to_string(),
    };
    sanitize_secret_from_message(&raw, secrets)
}

fn is_already_exists_error(engine: DbEngine, err: &DbError) -> bool {
    match (engine, err) {
        (
            DbEngine::Mssql,
            DbError::QueryFailed {
                code: Some(c),
                message,
                ..
            },
        ) => c == "15025" || message.to_ascii_lowercase().contains("already exists"),
        (
            DbEngine::Postgres,
            DbError::QueryFailed {
                code: Some(c),
                message,
                ..
            },
        ) => c == "42710" || message.to_ascii_lowercase().contains("already exists"),
        _ => false,
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SqlPreviewResponse {
    pub sql: String,
    pub statements: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminActionResponse {
    pub ok: bool,
    pub sql: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RolesListResponse {
    pub roles: Vec<RoleInfo>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionsQuery {
    #[serde(default)]
    pub database: Option<String>,
    #[serde(default)]
    pub schema: Option<String>,
    #[serde(default)]
    pub table: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionsListResponse {
    pub permissions: Vec<PermissionEntry>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityListResponse {
    pub sessions: Vec<ActivitySession>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSignalResponse {
    pub ok: bool,
    pub pid: i32,
}

async fn require_capabilities(
    driver: &Arc<dyn DatabaseDriver>,
) -> Result<ConnectionCapabilities, ApiError> {
    driver
        .get_capabilities()
        .await
        .map_err(ApiError::from_admin_db_error)
}

// --- Databases ---

pub async fn preview_create_database(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(mut req): Json<CreateDatabaseRequest>,
) -> Result<Json<SqlPreviewResponse>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    if req
        .owner
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .is_some()
    {
        if let Ok(caps) = driver.get_capabilities().await {
            if !caps.is_admin {
                req.owner = None;
            }
        }
    }
    let statements = build_create_database_sql(driver.engine(), &req)?;
    let sql = statements.join("\n");
    Ok(Json(SqlPreviewResponse { sql, statements }))
}

pub async fn create_database(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<CreateDatabaseRequest>,
) -> Result<Json<AdminActionResponse>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    if let Ok(caps) = driver.get_capabilities().await {
        if !caps.is_admin && !caps.can_create_db {
            return Err(ApiError::forbidden(
                "PERMISSION_DENIED",
                "Current user does not have permission to create databases",
            ));
        }
        if req
            .owner
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .is_some()
            && !caps.is_admin
        {
            return Err(ApiError::forbidden(
                "PERMISSION_DENIED",
                "Only server administrators can explicitly specify a database owner",
            ));
        }
    }
    let sql = driver
        .create_database(&req)
        .await
        .map_err(ApiError::from_admin_db_error)?;
    Ok(Json(AdminActionResponse { ok: true, sql }))
}

pub async fn preview_drop_database(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<DropDatabaseRequest>,
) -> Result<Json<SqlPreviewResponse>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    let statements = build_drop_database_sql(driver.engine(), &req)?;
    let sql = statements.join("\n");
    Ok(Json(SqlPreviewResponse { sql, statements }))
}

pub async fn drop_database(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<DropDatabaseRequest>,
) -> Result<Json<AdminActionResponse>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    if let Ok(caps) = driver.get_capabilities().await {
        let target = req.name.trim();
        let is_system_db = matches!(
            target.to_ascii_lowercase().as_str(),
            "master" | "tempdb" | "model" | "msdb" | "postgres" | "template0" | "template1"
        );
        if !caps.can_drop_database(target, is_system_db) {
            return Err(ApiError::forbidden(
                "PERMISSION_DENIED",
                format!(
                    "Current user '{}' does not have permission to drop database '{}'",
                    caps.current_user, target
                ),
            ));
        }
    }
    let sql = driver
        .drop_database(&req)
        .await
        .map_err(ApiError::from_admin_db_error)?;
    Ok(Json(AdminActionResponse { ok: true, sql }))
}

// --- Roles & Users ---

pub async fn list_roles(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<DatabaseQuery>,
) -> Result<Json<RolesListResponse>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    if let Ok(caps) = driver.get_capabilities().await {
        if !caps.is_admin && !caps.can_manage_roles {
            return Err(ApiError::forbidden(
                "PERMISSION_DENIED",
                "Current user does not have permission to view or manage roles",
            ));
        }
    }
    let roles = driver
        .list_roles(q.database.as_deref())
        .await
        .map_err(ApiError::from_admin_db_error)?;
    Ok(Json(RolesListResponse { roles }))
}

pub async fn preview_create_role(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<CreateRoleRequest>,
) -> Result<Json<SqlPreviewResponse>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    let statements = build_create_role_sql(driver.engine(), &req, true)?;
    let sql = statements.join("\n");
    Ok(Json(SqlPreviewResponse { sql, statements }))
}

pub async fn create_role(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<CreateRoleRequest>,
) -> Result<Json<AdminActionResponse>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    if let Ok(caps) = driver.get_capabilities().await {
        if !caps.is_admin && !caps.can_manage_roles {
            return Err(ApiError::forbidden(
                "PERMISSION_DENIED",
                "Current user does not have permission to create roles or logins",
            ));
        }
    }
    let sql = driver
        .create_role(&req)
        .await
        .map_err(ApiError::from_admin_db_error)?;
    Ok(Json(AdminActionResponse { ok: true, sql }))
}

pub async fn preview_drop_role(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<DropRoleRequest>,
) -> Result<Json<SqlPreviewResponse>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    let statements = build_drop_role_sql(driver.engine(), &req)?;
    let sql = statements.join("\n");
    Ok(Json(SqlPreviewResponse { sql, statements }))
}

pub async fn drop_role(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<DropRoleRequest>,
) -> Result<Json<AdminActionResponse>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    if let Ok(caps) = driver.get_capabilities().await {
        if !caps.is_admin && !caps.can_manage_roles {
            return Err(ApiError::forbidden(
                "PERMISSION_DENIED",
                "Current user does not have permission to drop roles or logins",
            ));
        }
        if !is_role_deletable(driver.engine(), &req.name, "", &caps.current_user) {
            return Err(ApiError::forbidden(
                "PROTECTED_ROLE",
                format!(
                    "Role or login '{}' is protected (system principal or current user) and cannot be dropped",
                    req.name.trim()
                ),
            ));
        }
    }
    let sql = driver
        .drop_role(&req)
        .await
        .map_err(ApiError::from_admin_db_error)?;
    Ok(Json(AdminActionResponse { ok: true, sql }))
}

// --- Bulk Student Setup ---

pub async fn preview_student_setup(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<StudentSetupRequest>,
) -> Result<Json<StudentSetupPreviewResponse>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    let caps = require_capabilities(&driver).await?;
    if !caps.is_admin && !caps.can_manage_roles {
        return Err(ApiError::forbidden(
            "PERMISSION_DENIED",
            "Only server administrators or role managers can configure student permissions",
        ));
    }

    let roles = if req.target_logins.iter().any(|s| !s.trim().is_empty()) {
        driver
            .list_roles(None)
            .await
            .map_err(ApiError::from_admin_db_error)?
    } else {
        Vec::new()
    };
    let plan = build_student_setup_plan(driver.engine(), &req, &caps.current_user, &roles)?;
    Ok(Json(plan))
}

pub async fn apply_student_setup(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<StudentSetupRequest>,
) -> Result<Json<StudentSetupApplyResponse>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    let caps = require_capabilities(&driver).await?;
    if !caps.is_admin && !caps.can_manage_roles {
        return Err(ApiError::forbidden(
            "PERMISSION_DENIED",
            "Only server administrators or role managers can configure student permissions",
        ));
    }

    let roles = if req.target_logins.iter().any(|s| !s.trim().is_empty()) {
        driver
            .list_roles(None)
            .await
            .map_err(ApiError::from_admin_db_error)?
    } else {
        Vec::new()
    };
    let plan = build_student_setup_plan(driver.engine(), &req, &caps.current_user, &roles)?;
    if plan.statements.is_empty() {
        return Err(ApiError::bad_request(
            "No actionable student-setup statements to execute",
        ));
    }
    let steps = driver
        .execute_admin_steps(&plan.statements)
        .await
        .map_err(ApiError::from_admin_db_error)?;
    let succeeded_steps = steps.iter().filter(|s| s.ok).count();
    let failed_steps = steps.iter().filter(|s| !s.ok).count();

    Ok(Json(StudentSetupApplyResponse {
        ok: failed_steps == 0,
        role_name: plan.role_name,
        affected_logins: plan.affected_logins,
        skipped_logins: plan.skipped_logins,
        revoked_databases: plan.revoked_databases,
        revoked_databases_count: plan.revoked_databases_count,
        succeeded_steps,
        failed_steps,
        steps,
        sql: plan.sql,
    }))
}

// --- Permissions (GRANT / REVOKE) ---

pub async fn list_permissions(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<PermissionsQuery>,
) -> Result<Json<PermissionsListResponse>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    let permissions = driver
        .list_permissions(
            q.database.as_deref(),
            q.schema.as_deref().filter(|s| !s.trim().is_empty()),
            q.table.as_deref().filter(|s| !s.trim().is_empty()),
        )
        .await
        .map_err(ApiError::from_admin_db_error)?;
    Ok(Json(PermissionsListResponse { permissions }))
}

pub async fn preview_permission(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<PermissionRequest>,
) -> Result<Json<SqlPreviewResponse>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    let sql = build_permission_sql(driver.engine(), &req)?;
    Ok(Json(SqlPreviewResponse {
        statements: vec![sql.clone()],
        sql,
    }))
}

pub async fn apply_permission(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<PermissionRequest>,
) -> Result<Json<AdminActionResponse>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    let sql = driver
        .apply_permission(&req)
        .await
        .map_err(ApiError::from_admin_db_error)?;
    Ok(Json(AdminActionResponse { ok: true, sql }))
}

// --- Activity Monitor ---

pub async fn list_activity(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<ActivityListResponse>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    if let Ok(caps) = driver.get_capabilities().await {
        if !caps.is_admin && !caps.can_view_activity {
            return Err(ApiError::forbidden(
                "PERMISSION_DENIED",
                "Current user does not have permission to view server activity",
            ));
        }
    }
    let sessions = driver
        .list_activity()
        .await
        .map_err(ApiError::from_admin_db_error)?;
    Ok(Json(ActivityListResponse { sessions }))
}

pub async fn cancel_backend(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((id, pid)): Path<(String, i32)>,
) -> Result<Json<SessionSignalResponse>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    if let Ok(caps) = driver.get_capabilities().await {
        if !caps.is_admin && !caps.can_view_activity {
            return Err(ApiError::forbidden(
                "PERMISSION_DENIED",
                "Current user does not have permission to cancel backend queries",
            ));
        }
    }
    let ok = driver
        .cancel_backend_session(pid)
        .await
        .map_err(ApiError::from_admin_db_error)?;
    Ok(Json(SessionSignalResponse { ok, pid }))
}

pub async fn terminate_backend(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((id, pid)): Path<(String, i32)>,
) -> Result<Json<SessionSignalResponse>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    if let Ok(caps) = driver.get_capabilities().await {
        if !caps.is_admin && !caps.can_view_activity {
            return Err(ApiError::forbidden(
                "PERMISSION_DENIED",
                "Current user does not have permission to terminate backend sessions",
            ));
        }
    }
    let ok = driver
        .terminate_backend_session(pid)
        .await
        .map_err(ApiError::from_admin_db_error)?;
    Ok(Json(SessionSignalResponse { ok, pid }))
}

// --- Bulk Group Creation, Password Reset & Self-Service Password Change ---

pub async fn bulk_create_roles(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<BulkCreateRolesRequest>,
) -> Result<Response, ApiError> {
    let (summary, driver) = require_connection(&state, &headers, &id).await?;
    let caps = require_capabilities(&driver).await?;
    if !caps.is_admin && !caps.can_manage_roles {
        return Err(ApiError::forbidden(
            "PERMISSION_DENIED",
            "Only server administrators or role managers can bulk-create student accounts",
        ));
    }

    let engine = driver.engine();
    let logins = generate_group_logins(
        &req.group_name,
        req.start_number,
        req.count,
        req.pad_width,
        &req.separator,
    )?;

    if matches!(req.password_mode, PasswordMode::Fixed) {
        let fixed = req
            .fixed_password
            .as_ref()
            .map(|s| s.expose_secret())
            .ok_or_else(|| ApiError::bad_request("Fixed password is required"))?;
        validate_password_value(fixed, "Fixed password")?;
    }

    let pw_len = req.password_length.unwrap_or(12).clamp(8, 32);

    // Fetch existing role names once to detect conflicts before executing DDL
    let existing_names: std::collections::HashSet<String> = driver
        .list_roles(None)
        .await
        .unwrap_or_default()
        .into_iter()
        .map(|r| r.name.trim().to_ascii_lowercase())
        .collect();

    // Bootstrap student_role idempotently on SQL Server if requested
    let mut preview_lines: Vec<String> = Vec::new();
    if engine == DbEngine::Mssql && req.assign_student_role {
        let bootstrap_stmts = build_student_role_bootstrap_sql("student_role")?;
        preview_lines.extend(bootstrap_stmts.clone());
        if let Err(err) = driver.execute_secret_ddl(&bootstrap_stmts).await {
            let msg = format_credential_db_error(engine, &err, &[]);
            return Err(ApiError::bad_request(format!(
                "Failed to bootstrap student_role: {msg}"
            )));
        }
    }

    if let Some((_, first_login)) = logins.first() {
        let sample_stmts = build_bulk_role_sql(engine, first_login, "sample", &req, true)?;
        preview_lines.extend(sample_stmts);
        if logins.len() > 1 {
            preview_lines.push(format!("-- ... ({} accounts total)", logins.len()));
        }
    }

    let mut results = Vec::with_capacity(logins.len());
    let mut created_count = 0usize;
    let mut skipped_count = 0usize;
    let mut error_count = 0usize;

    for (idx, (num, login)) in logins.iter().enumerate() {
        let exists = existing_names.contains(&login.to_ascii_lowercase());
        if exists {
            match req.on_conflict {
                ConflictPolicy::Skip => {
                    skipped_count += 1;
                    results.push(BulkCreateRoleResultItem {
                        index: idx,
                        number: *num,
                        login: login.clone(),
                        status: BulkCreateItemStatus::Skipped,
                        password: None,
                        error: Some("Already exists".to_string()),
                    });
                    continue;
                }
                ConflictPolicy::Stop => {
                    error_count += 1;
                    results.push(BulkCreateRoleResultItem {
                        index: idx,
                        number: *num,
                        login: login.clone(),
                        status: BulkCreateItemStatus::Error,
                        password: None,
                        error: Some("Login already exists (stopped by conflict policy)".to_string()),
                    });
                    break;
                }
            }
        }

        let password = match req.password_mode {
            PasswordMode::Random => generate_secure_password(pw_len),
            PasswordMode::Fixed => req
                .fixed_password
                .as_ref()
                .map(|s| s.expose_secret().to_string())
                .unwrap_or_default(),
        };

        let stmts = match build_bulk_role_sql(engine, login, &password, &req, false) {
            Ok(s) => s,
            Err(err) => {
                error_count += 1;
                let msg = format_credential_db_error(engine, &err, &[password.as_str()]);
                results.push(BulkCreateRoleResultItem {
                    index: idx,
                    number: *num,
                    login: login.clone(),
                    status: BulkCreateItemStatus::Error,
                    password: None,
                    error: Some(msg),
                });
                if matches!(req.on_conflict, ConflictPolicy::Stop) {
                    break;
                }
                continue;
            }
        };

        match driver.execute_secret_ddl(&stmts).await {
            Ok(()) => {
                created_count += 1;
                results.push(BulkCreateRoleResultItem {
                    index: idx,
                    number: *num,
                    login: login.clone(),
                    status: BulkCreateItemStatus::Created,
                    password: Some(password),
                    error: None,
                });
            }
            Err(err) if is_already_exists_error(engine, &err) => {
                if matches!(req.on_conflict, ConflictPolicy::Skip) {
                    skipped_count += 1;
                    results.push(BulkCreateRoleResultItem {
                        index: idx,
                        number: *num,
                        login: login.clone(),
                        status: BulkCreateItemStatus::Skipped,
                        password: None,
                        error: Some("Already exists".to_string()),
                    });
                } else {
                    error_count += 1;
                    results.push(BulkCreateRoleResultItem {
                        index: idx,
                        number: *num,
                        login: login.clone(),
                        status: BulkCreateItemStatus::Error,
                        password: None,
                        error: Some("Login already exists (stopped by conflict policy)".to_string()),
                    });
                    break;
                }
            }
            Err(err) => {
                error_count += 1;
                let msg = format_credential_db_error(engine, &err, &[password.as_str()]);
                results.push(BulkCreateRoleResultItem {
                    index: idx,
                    number: *num,
                    login: login.clone(),
                    status: BulkCreateItemStatus::Error,
                    password: None,
                    error: Some(msg),
                });
                if matches!(req.on_conflict, ConflictPolicy::Stop) {
                    break;
                }
            }
        }
    }

    tracing::info!(
        conn_id = %id,
        engine = %engine,
        group = %req.group_name,
        created = created_count,
        skipped = skipped_count,
        errors = error_count,
        "bulk group accounts creation finished"
    );

    Ok(no_store_json(BulkCreateRolesResponse {
        group_name: req.group_name.trim().to_string(),
        server: ServerMetadata {
            engine,
            host: summary.host,
            port: summary.port,
            server_name: summary.name,
        },
        created_count,
        skipped_count,
        error_count,
        results,
        sql_preview: preview_lines.join("\n"),
    }))
}

pub async fn reset_passwords(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<ResetPasswordRequest>,
) -> Result<Response, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    let caps = require_capabilities(&driver).await?;
    if !caps.is_admin && !caps.can_manage_roles {
        return Err(ApiError::forbidden(
            "PERMISSION_DENIED",
            "Only server administrators or role managers can reset passwords",
        ));
    }

    let cleaned_logins: Vec<String> = req
        .logins
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if cleaned_logins.is_empty() {
        return Err(ApiError::bad_request("Select at least one login"));
    }

    let engine = driver.engine();
    let new_pwd = req.new_password.expose_secret();
    validate_password_value(new_pwd, "New password")?;

    let existing_roles = driver.list_roles(None).await.unwrap_or_default();
    let is_bulk = cleaned_logins.len() > 1;

    let mut results = Vec::with_capacity(cleaned_logins.len());
    let mut succeeded_count = 0usize;
    let mut failed_count = 0usize;
    let mut preview_lines = Vec::new();

    for login in &cleaned_logins {
        let role_info = existing_roles
            .iter()
            .find(|r| r.name.eq_ignore_ascii_case(login));

        let role_type = role_info
            .map(|r| r.role_type.as_str())
            .unwrap_or_default();

        // Always reject system roles and non-login role principals
        let is_non_login_type = matches!(
            role_type.to_ascii_uppercase().as_str(),
            "SERVER_ROLE" | "DATABASE_ROLE" | "ROLE"
        ) || role_info.is_some_and(|r| !r.is_login);

        if is_system_role(engine, login, role_type) || is_non_login_type {
            failed_count += 1;
            results.push(ResetPasswordItemResult {
                login: login.clone(),
                status: ResetPasswordItemStatus::Error,
                error: Some("Protected system or non-login principal cannot have its password reset".to_string()),
            });
            continue;
        }

        let is_self_or_admin =
            !caps.current_user.trim().is_empty() && login.eq_ignore_ascii_case(caps.current_user.trim());
        let is_privileged = is_self_or_admin
            || role_info.is_some_and(|r| r.is_superuser || r.can_create_role)
            || login.eq_ignore_ascii_case("sa")
            || login.eq_ignore_ascii_case("postgres");

        if is_privileged && (is_bulk || !req.confirm_privileged) {
            failed_count += 1;
            results.push(ResetPasswordItemResult {
                login: login.clone(),
                status: ResetPasswordItemStatus::Error,
                error: Some(if is_bulk {
                    "Privileged/current account is blocked in bulk password reset".to_string()
                } else {
                    "Explicit confirmation is required to reset a privileged or current account password".to_string()
                }),
            });
            continue;
        }

        let preview_stmts = build_reset_password_sql(
            engine,
            login,
            new_pwd,
            req.must_change_on_first_login,
            req.unlock,
            true,
        )?;
        if preview_lines.len() < 5 {
            preview_lines.extend(preview_stmts);
        }

        let stmts = build_reset_password_sql(
            engine,
            login,
            new_pwd,
            req.must_change_on_first_login,
            req.unlock,
            false,
        )?;

        match driver.execute_secret_ddl(&stmts).await {
            Ok(()) => {
                succeeded_count += 1;
                results.push(ResetPasswordItemResult {
                    login: login.clone(),
                    status: ResetPasswordItemStatus::Ok,
                    error: None,
                });
            }
            Err(err) => {
                failed_count += 1;
                let msg = format_credential_db_error(engine, &err, &[new_pwd]);
                results.push(ResetPasswordItemResult {
                    login: login.clone(),
                    status: ResetPasswordItemStatus::Error,
                    error: Some(msg),
                });
            }
        }
    }

    let note = if engine == DbEngine::Postgres && req.must_change_on_first_login {
        Some("PostgreSQL does not support a native MUST_CHANGE flag on first login. Students can change their password via the \"Change password\" button in the header.".to_string())
    } else {
        None
    };

    tracing::info!(
        conn_id = %id,
        engine = %engine,
        total = cleaned_logins.len(),
        succeeded = succeeded_count,
        failed = failed_count,
        "admin password reset finished"
    );

    Ok(no_store_json(ResetPasswordResponse {
        ok: failed_count == 0,
        succeeded_count,
        failed_count,
        results,
        note,
        sql_preview: preview_lines.join("\n"),
    }))
}

pub async fn change_own_password(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<ChangeOwnPasswordRequest>,
) -> Result<Response, ApiError> {
    let (summary, driver) = require_connection(&state, &headers, &id).await?;
    let engine = driver.engine();
    let old_pwd = req.old_password.expose_secret();
    let new_pwd = req.new_password.expose_secret();
    validate_password_value(old_pwd, "Current password")?;
    validate_password_value(new_pwd, "New password")?;

    let current_user = driver
        .get_capabilities()
        .await
        .map(|c| c.current_user)
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| summary.username.clone());

    // PostgreSQL `ALTER ROLE ... WITH PASSWORD` does not verify the existing password on its own.
    // Perform real server-side re-authentication via a dedicated short-lived connection before
    // allowing the password change.
    if engine == DbEngine::Postgres {
        if let Err(err) = driver
            .verify_current_password(&current_user, &req.old_password)
            .await
        {
            return match err {
                DbError::AuthenticationFailed(_) => Err(ApiError::new(
                    StatusCode::UNAUTHORIZED,
                    "INVALID_CURRENT_PASSWORD",
                    "Current password is incorrect",
                )),
                other => {
                    let msg = format_credential_db_error(engine, &other, &[old_pwd, new_pwd]);
                    Err(ApiError::bad_request(msg))
                }
            };
        }
    }

    let preview = build_change_own_password_sql(engine, &current_user, old_pwd, new_pwd, true)?;
    let stmt = build_change_own_password_sql(engine, &current_user, old_pwd, new_pwd, false)?;

    match driver.execute_secret_ddl(&[stmt]).await {
        Ok(()) => {
            if let Err(err) = driver.update_session_password(&req.new_password).await {
                tracing::warn!(
                    conn_id = %id,
                    engine = %engine,
                    error = %sanitize_secret_from_message(&err.to_string(), &[old_pwd, new_pwd]),
                    "password updated on server, but refreshing in-memory pool credentials failed"
                );
            }
            tracing::info!(
                conn_id = %id,
                engine = %engine,
                "user changed own password successfully"
            );
            Ok(no_store_json(ChangeOwnPasswordResponse {
                ok: true,
                message: "Password updated successfully".to_string(),
                sql_preview: preview,
            }))
        }
        Err(err) => {
            let msg = format_credential_db_error(engine, &err, &[old_pwd, new_pwd]);
            if engine == DbEngine::Mssql && is_mssql_invalid_old_password_error(&err) {
                return Err(ApiError::new(
                    StatusCode::UNAUTHORIZED,
                    "INVALID_CURRENT_PASSWORD",
                    msg,
                ));
            }
            Err(ApiError::bad_request(msg))
        }
    }
}

pub async fn export_credentials_xlsx(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<ExportCredentialsXlsxRequest>,
) -> Result<Response, ApiError> {
    let token = extract_session_token(&headers)
        .ok_or_else(|| ApiError::unauthorized("No active session"))?;
    let snapshot = state.sessions.get_snapshot(Some(&token)).await;
    if !snapshot.active {
        return Err(ApiError::unauthorized("No active session"));
    }

    if req.entries.is_empty() {
        return Err(ApiError::bad_request("No credentials to export"));
    }

    let bytes = export_credentials_xlsx_bytes(&req)?;
    let stem = sanitize_export_group_stem(
        req.entries
            .first()
            .map(|e| e.group_name.as_str())
            .unwrap_or("group"),
    );
    let ts = Local::now().format("%Y-%m-%d_%H-%M-%S");
    let filename = format!("credentials_{stem}_{ts}.xlsx");

    let mut resp = (StatusCode::OK, bytes).into_response();
    resp.headers_mut().insert(
        CONTENT_TYPE,
        HeaderValue::from_static(
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        ),
    );
    if let Ok(cd) = HeaderValue::from_str(&format!("attachment; filename=\"{filename}\"")) {
        resp.headers_mut().insert(CONTENT_DISPOSITION, cd);
    }
    resp.headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(resp)
}
