use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::Json;
use serde::Deserialize;

use schemaforge_db_core::{
    FilterSpec, RowDelete, RowInsert, RowUpdate, SortSpec, TableDataRequest, TableDataResponse,
    TableMutationPreview, TableMutationRequest, TableMutationResult,
};

use crate::auth::extract_session_token;
use crate::error::ApiError;
use crate::AppState;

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

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableRowsQueryBody {
    #[serde(default)]
    pub database: Option<String>,
    #[serde(default = "default_page")]
    pub page: usize,
    #[serde(default = "default_page_size")]
    pub page_size: usize,
    #[serde(default)]
    pub sort: Vec<SortSpec>,
    #[serde(default)]
    pub filters: Vec<FilterSpec>,
}

fn default_page() -> usize {
    1
}

fn default_page_size() -> usize {
    100
}

pub async fn query_table_rows(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((id, schema, table)): Path<(String, String, String)>,
    Json(body): Json<TableRowsQueryBody>,
) -> Result<Json<TableDataResponse>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    let req = TableDataRequest {
        database: body.database,
        schema,
        table,
        page: body.page,
        page_size: body.page_size,
        sort: body.sort,
        filters: body.filters,
    };
    let res = driver.fetch_table_data(&req).await?;
    Ok(Json(res))
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableMutationBody {
    #[serde(default)]
    pub database: Option<String>,
    #[serde(default)]
    pub inserts: Vec<RowInsert>,
    #[serde(default)]
    pub updates: Vec<RowUpdate>,
    #[serde(default)]
    pub deletes: Vec<RowDelete>,
}

pub async fn preview_table_mutations(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((id, schema, table)): Path<(String, String, String)>,
    Json(body): Json<TableMutationBody>,
) -> Result<Json<TableMutationPreview>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    let req = TableMutationRequest {
        database: body.database,
        schema,
        table,
        inserts: body.inserts,
        updates: body.updates,
        deletes: body.deletes,
    };
    let preview = driver.preview_table_mutations(&req).await?;
    Ok(Json(preview))
}

pub async fn apply_table_mutations(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((id, schema, table)): Path<(String, String, String)>,
    Json(body): Json<TableMutationBody>,
) -> Result<Json<TableMutationResult>, ApiError> {
    let driver = require_driver(&state, &headers, &id).await?;
    let req = TableMutationRequest {
        database: body.database,
        schema,
        table,
        inserts: body.inserts,
        updates: body.updates,
        deletes: body.deletes,
    };
    let result = driver.apply_table_mutations(&req).await?;
    Ok(Json(result))
}
