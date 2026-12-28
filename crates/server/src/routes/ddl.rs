use std::collections::BTreeSet;
use std::sync::Arc;
use std::time::Instant;

use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use axum::Json;
use serde::{Deserialize, Serialize};

use schemaforge_db_core::{
    generate_full_create_ddl, preview_diagram_diff, preview_table_diff, DatabaseDriver, DbEngine,
    DbError, DdlApplyResult, DdlPreviewResult, TableDefinition, TableRef, TableSpec,
};

use crate::auth::extract_session_token;
use crate::error::ApiError;
use crate::routes::metadata::DatabaseQuery;
use crate::AppState;

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DdlChangeRequest {
    #[serde(default)]
    pub connection_id: Option<String>,
    #[serde(default)]
    pub database: Option<String>,
    #[serde(default)]
    pub table: Option<TableSpec>,
    #[serde(default)]
    pub tables: Option<Vec<TableSpec>>,
    #[serde(default)]
    pub dropped_tables: Vec<TableRef>,
    #[serde(default)]
    pub is_new_table: Option<bool>,
    #[serde(default)]
    pub full_create_script: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ErdSchemaResponse {
    pub schema: String,
    pub tables: Vec<TableDefinition>,
}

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

fn resolve_connection_id(
    path_id: Option<&str>,
    body_id: Option<&str>,
) -> Result<String, ApiError> {
    path_id
        .or(body_id)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .ok_or_else(|| ApiError::bad_request("connectionId is required"))
}

fn is_not_found_table_error(err: &DbError) -> bool {
    matches!(err, DbError::InvalidIdentifier(msg) if msg.to_lowercase().contains("not found"))
}

async fn build_preview(
    driver: &Arc<dyn DatabaseDriver>,
    req: &DdlChangeRequest,
) -> Result<DdlPreviewResult, ApiError> {
    let engine = driver.engine();
    let db = req.database.as_deref();

    if req.full_create_script {
        let mut all_specs: Vec<TableSpec> = Vec::new();
        if let Some(tables) = &req.tables {
            all_specs.extend(tables.iter().cloned());
        } else if let Some(table) = &req.table {
            all_specs.push(table.clone());
        } else {
            return Err(ApiError::bad_request(
                "tables or table is required when fullCreateScript is true",
            ));
        }
        return Ok(generate_full_create_ddl(engine, &all_specs)?);
    }

    if let Some(spec) = &req.table {
        if req.is_new_table == Some(true) {
            match driver.get_table_details(db, &spec.schema, &spec.name).await {
                Ok(_) => {
                    return Err(ApiError::bad_request(format!(
                        "Table '{}.{}' already exists",
                        spec.schema, spec.name
                    )));
                }
                Err(err) if is_not_found_table_error(&err) => {}
                Err(err) => return Err(err.into()),
            }
            return Ok(preview_table_diff(engine, None, spec)?);
        }

        let orig_schema = spec.original_schema.as_deref().unwrap_or(&spec.schema);
        let orig_name = spec.original_name.as_deref().unwrap_or(&spec.name);
        let current = match driver.get_table_details(db, orig_schema, orig_name).await {
            Ok(def) => Some(def),
            Err(err) if is_not_found_table_error(&err) => None,
            Err(err) => return Err(err.into()),
        };

        return Ok(preview_table_diff(engine, current.as_ref(), spec)?);
    }

    let specs = req.tables.clone().unwrap_or_default();
    if specs.is_empty() && req.dropped_tables.is_empty() {
        return Err(ApiError::bad_request(
            "Provide table, tables, or droppedTables in DDL request",
        ));
    }

    let mut current_defs: Vec<TableDefinition> = Vec::new();
    let mut fetched_keys: BTreeSet<(String, String)> = BTreeSet::new();

    for spec in &specs {
        let orig_schema = spec.original_schema.as_deref().unwrap_or(&spec.schema);
        let orig_name = spec.original_name.as_deref().unwrap_or(&spec.name);
        let key = (orig_schema.to_string(), orig_name.to_string());
        if fetched_keys.contains(&key) {
            continue;
        }
        // Only treat tables with original_name (or existing schema probe) as existing tables.
        match driver.get_table_details(db, orig_schema, orig_name).await {
            Ok(def) => {
                fetched_keys.insert(key);
                current_defs.push(def);
            }
            Err(err) if is_not_found_table_error(&err) => {}
            Err(err) => return Err(err.into()),
        }
    }

    for dropped in &req.dropped_tables {
        let key = (dropped.schema.clone(), dropped.name.clone());
        if fetched_keys.contains(&key) {
            continue;
        }
        match driver
            .get_table_details(db, &dropped.schema, &dropped.name)
            .await
        {
            Ok(def) => {
                fetched_keys.insert(key);
                current_defs.push(def);
            }
            Err(err) if is_not_found_table_error(&err) => {}
            Err(err) => return Err(err.into()),
        }
    }

    // If dropping tables, also fetch sibling tables in the same schemas so any incoming FKs
    // referencing dropped tables are automatically dropped before DROP TABLE.
    if !req.dropped_tables.is_empty() {
        let schemas: BTreeSet<String> = req
            .dropped_tables
            .iter()
            .map(|t| t.schema.clone())
            .collect();
        for schema in schemas {
            if let Ok(tbls) = driver.list_tables(db, &schema).await {
                for info in tbls {
                    let key = (info.schema.clone(), info.name.clone());
                    if fetched_keys.contains(&key) {
                        continue;
                    }
                    if let Ok(def) = driver.get_table_details(db, &info.schema, &info.name).await {
                        fetched_keys.insert(key);
                        current_defs.push(def);
                    }
                }
            }
        }
    }

    Ok(preview_diagram_diff(
        engine,
        &current_defs,
        &specs,
        &req.dropped_tables,
    )?)
}

async fn apply_changes(
    driver: &Arc<dyn DatabaseDriver>,
    req: &DdlChangeRequest,
) -> Result<DdlApplyResult, ApiError> {
    let start = Instant::now();
    let preview = build_preview(driver, req).await?;
    let db = req.database.as_deref();

    if !preview.statements.is_empty() {
        driver
            .execute_ddl_transaction(db, &preview.statements)
            .await?;
    }

    let dropped_set: BTreeSet<(String, String)> = req
        .dropped_tables
        .iter()
        .map(|t| (t.schema.clone(), t.name.clone()))
        .collect();

    let mut targets_to_reload: Vec<(String, String)> = Vec::new();
    if let Some(table) = &req.table {
        targets_to_reload.push((table.schema.clone(), table.name.clone()));
    }
    if let Some(tables) = &req.tables {
        for t in tables {
            let key = (t.schema.clone(), t.name.clone());
            if !dropped_set.contains(&key) && !targets_to_reload.contains(&key) {
                targets_to_reload.push(key);
            }
        }
    }

    let mut updated_tables: Vec<TableDefinition> = Vec::new();
    for (schema, name) in targets_to_reload {
        if let Ok(def) = driver.get_table_details(db, &schema, &name).await {
            updated_tables.push(def);
        }
    }

    Ok(DdlApplyResult {
        applied: true,
        statements_executed: preview.statements.len(),
        execution_time_ms: start.elapsed().as_millis() as u64,
        sql: preview.sql,
        warnings: preview.warnings,
        updated_tables,
        dropped_tables: req.dropped_tables.clone(),
    })
}

pub async fn preview_ddl(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<DdlChangeRequest>,
) -> Result<Json<DdlPreviewResult>, ApiError> {
    let conn_id = resolve_connection_id(None, req.connection_id.as_deref())?;
    let driver = require_driver(&state, &headers, &conn_id).await?;
    let preview = build_preview(&driver, &req).await?;
    Ok(Json(preview))
}

pub async fn apply_ddl(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<DdlChangeRequest>,
) -> Result<Json<DdlApplyResult>, ApiError> {
    let conn_id = resolve_connection_id(None, req.connection_id.as_deref())?;
    let driver = require_driver(&state, &headers, &conn_id).await?;
    let result = apply_changes(&driver, &req).await?;
    Ok(Json(result))
}

pub async fn preview_ddl_for_connection(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<DdlChangeRequest>,
) -> Result<Json<DdlPreviewResult>, ApiError> {
    let conn_id = resolve_connection_id(Some(&id), req.connection_id.as_deref())?;
    let driver = require_driver(&state, &headers, &conn_id).await?;
    let preview = build_preview(&driver, &req).await?;
    Ok(Json(preview))
}

pub async fn apply_ddl_for_connection(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<DdlChangeRequest>,
) -> Result<Json<DdlApplyResult>, ApiError> {
    let conn_id = resolve_connection_id(Some(&id), req.connection_id.as_deref())?;
    let driver = require_driver(&state, &headers, &conn_id).await?;
    let result = apply_changes(&driver, &req).await?;
    Ok(Json(result))
}

/// Keeps only FK edges whose source and target tables are both present in the filtered
/// accessible table list (prevents leaking names/structure of inaccessible PostgreSQL tables).
pub(crate) fn filter_erd_foreign_keys_to_accessible(tables: &mut [TableDefinition]) {
    let accessible: BTreeSet<(String, String)> = tables
        .iter()
        .map(|t| (t.schema.clone(), t.name.clone()))
        .collect();
    for table in tables {
        table.foreign_keys.retain(|fk| {
            accessible.contains(&(fk.source_schema.clone(), fk.source_table.clone()))
                && accessible.contains(&(fk.target_schema.clone(), fk.target_table.clone()))
        });
    }
}

pub async fn get_schema_erd(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((id, schema)): Path<(String, String)>,
    Query(q): Query<DatabaseQuery>,
) -> Result<Json<ErdSchemaResponse>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    let db = q.database.as_deref();
    let table_infos = driver.list_tables(db, &schema).await?;
    let mut tables = Vec::with_capacity(table_infos.len());
    for info in table_infos {
        match driver.get_table_details(db, &info.schema, &info.name).await {
            Ok(def) => tables.push(def),
            Err(DbError::PermissionDenied(_)) => continue,
            Err(err) => return Err(err.into()),
        }
    }
    if driver.engine() == DbEngine::Postgres {
        filter_erd_foreign_keys_to_accessible(&mut tables);
    }
    Ok(Json(ErdSchemaResponse { schema, tables }))
}
