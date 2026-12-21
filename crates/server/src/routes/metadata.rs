use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use axum::Json;
use serde::{Deserialize, Serialize};

use schemaforge_db_core::{
    generate_routine_script, generate_table_script, generate_view_script, ConnectionCapabilities,
    DatabaseInfo, ObjectKind, RoutineInfo, SchemaInfo, ScriptKind, TableDefinition, TableInfo,
    ViewInfo,
};

use crate::auth::extract_session_token;
use crate::error::ApiError;
use crate::AppState;

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseQuery {
    #[serde(default)]
    pub database: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabasesResponse {
    pub databases: Vec<DatabaseInfo>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SchemasResponse {
    pub schemas: Vec<SchemaInfo>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TablesResponse {
    pub tables: Vec<TableInfo>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewsResponse {
    pub views: Vec<ViewInfo>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutinesResponse {
    pub routines: Vec<RoutineInfo>,
}

async fn require_driver(
    state: &AppState,
    headers: &HeaderMap,
    conn_id: &str,
) -> Result<std::sync::Arc<dyn schemaforge_db_core::DatabaseDriver>, ApiError> {
    let token = extract_session_token(headers)
        .ok_or_else(|| ApiError::unauthorized("No active session"))?;
    state
        .sessions
        .get_driver(&token, conn_id)
        .await
        .ok_or_else(|| ApiError::not_found("Connection not found in current session"))
}

pub async fn get_capabilities(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<ConnectionCapabilities>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    let caps = driver
        .get_capabilities()
        .await
        .map_err(ApiError::from_admin_db_error)?;
    Ok(Json(caps))
}

pub async fn list_databases(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<DatabasesResponse>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    let databases = driver.list_databases().await?;
    Ok(Json(DatabasesResponse { databases }))
}

pub async fn list_schemas(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<DatabaseQuery>,
) -> Result<Json<SchemasResponse>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    let schemas = driver.list_schemas(q.database.as_deref()).await?;
    Ok(Json(SchemasResponse { schemas }))
}

pub async fn list_tables(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((id, schema)): Path<(String, String)>,
    Query(q): Query<DatabaseQuery>,
) -> Result<Json<TablesResponse>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    let tables = driver.list_tables(q.database.as_deref(), &schema).await?;
    Ok(Json(TablesResponse { tables }))
}

pub async fn get_table_details(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((id, schema, table)): Path<(String, String, String)>,
    Query(q): Query<DatabaseQuery>,
) -> Result<Json<TableDefinition>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    let def = driver
        .get_table_details(q.database.as_deref(), &schema, &table)
        .await?;
    Ok(Json(def))
}

pub async fn list_views(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((id, schema)): Path<(String, String)>,
    Query(q): Query<DatabaseQuery>,
) -> Result<Json<ViewsResponse>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    let views = driver.list_views(q.database.as_deref(), &schema).await?;
    Ok(Json(ViewsResponse { views }))
}

pub async fn list_routines(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((id, schema)): Path<(String, String)>,
    Query(q): Query<DatabaseQuery>,
) -> Result<Json<RoutinesResponse>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    let routines = driver.list_routines(q.database.as_deref(), &schema).await?;
    Ok(Json(RoutinesResponse { routines }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateScriptRequest {
    #[serde(default)]
    pub database: Option<String>,
    pub object_kind: ObjectKind,
    pub schema: String,
    pub name: String,
    pub script_kind: ScriptKind,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateScriptResponse {
    pub sql: String,
}

pub async fn generate_script(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<GenerateScriptRequest>,
) -> Result<Json<GenerateScriptResponse>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    let engine = driver.engine();
    let db = req.database.as_deref();

    let sql = match req.object_kind {
        ObjectKind::Table => {
            let def = driver.get_table_details(db, &req.schema, &req.name).await?;
            generate_table_script(engine, &def, req.script_kind)?
        }
        ObjectKind::View => {
            let views = driver.list_views(db, &req.schema).await?;
            let view = views
                .into_iter()
                .find(|v| v.name == req.name)
                .ok_or_else(|| {
                    ApiError::not_found(format!("View '{}.{}' not found", req.schema, req.name))
                })?;
            generate_view_script(engine, &view, req.script_kind)?
        }
        ObjectKind::Function | ObjectKind::Procedure => {
            let routines = driver.list_routines(db, &req.schema).await?;
            let routine = routines
                .into_iter()
                .find(|r| r.name == req.name)
                .ok_or_else(|| {
                    ApiError::not_found(format!("Routine '{}.{}' not found", req.schema, req.name))
                })?;
            generate_routine_script(engine, &routine, req.script_kind)?
        }
    };

    Ok(Json(GenerateScriptResponse { sql }))
}
