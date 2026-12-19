use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use axum::Json;
use serde::{Deserialize, Serialize};

use schemaforge_db_core::{
    build_create_database_sql, build_create_role_sql, build_drop_database_sql, build_drop_role_sql,
    build_permission_sql, ActivitySession, CreateDatabaseRequest, CreateRoleRequest,
    DatabaseDriver, DropDatabaseRequest, DropRoleRequest, PermissionEntry, PermissionRequest,
    RoleInfo,
};

use crate::auth::extract_session_token;
use crate::error::ApiError;
use crate::routes::metadata::DatabaseQuery;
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

// --- Databases ---

pub async fn preview_create_database(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<CreateDatabaseRequest>,
) -> Result<Json<SqlPreviewResponse>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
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
    let sql = driver.create_database(&req).await?;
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
    let sql = driver.drop_database(&req).await?;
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
    let roles = driver.list_roles(q.database.as_deref()).await?;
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
    let sql = driver.create_role(&req).await?;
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
    let sql = driver.drop_role(&req).await?;
    Ok(Json(AdminActionResponse { ok: true, sql }))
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
        .await?;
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
    let sql = driver.apply_permission(&req).await?;
    Ok(Json(AdminActionResponse { ok: true, sql }))
}

// --- Activity Monitor ---

pub async fn list_activity(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<ActivityListResponse>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    let sessions = driver.list_activity().await?;
    Ok(Json(ActivityListResponse { sessions }))
}

pub async fn cancel_backend(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((id, pid)): Path<(String, i32)>,
) -> Result<Json<SessionSignalResponse>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    let ok = driver.cancel_backend_session(pid).await?;
    Ok(Json(SessionSignalResponse { ok, pid }))
}

pub async fn terminate_backend(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((id, pid)): Path<(String, i32)>,
) -> Result<Json<SessionSignalResponse>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    let ok = driver.terminate_backend_session(pid).await?;
    Ok(Json(SessionSignalResponse { ok, pid }))
}
