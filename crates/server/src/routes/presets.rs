use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::config::{
    validate_preset_value, ImportPresetsMode, NormalizedPresetInput, PresetServerView,
    PresetStoreError, PresetsStore,
};
use crate::error::ApiError;
use crate::AppState;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PresetsPayload {
    pub lock_custom_hosts: bool,
    pub servers: Vec<PresetServerView>,
    pub allowlist_active: bool,
    pub can_manage_server_presets: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub presets_file_path: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PresetMutationResponse {
    pub server: PresetServerView,
    pub presets: PresetsPayload,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PresetDeleteResponse {
    pub deleted_id: String,
    pub presets: PresetsPayload,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportPresetsRequest {
    #[serde(default)]
    pub mode: ImportPresetsMode,
    pub servers: Vec<Value>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportPresetsResponse {
    pub added: usize,
    pub updated: usize,
    pub skipped: usize,
    pub servers: Vec<PresetServerView>,
    pub presets: PresetsPayload,
}

fn build_presets_payload(state: &AppState, store: &PresetsStore) -> PresetsPayload {
    let is_desktop = state.config.mode.is_desktop();
    PresetsPayload {
        lock_custom_hosts: store.lock_custom_hosts(),
        servers: store.views(is_desktop),
        allowlist_active: !state.config.allowed_hosts.is_unrestricted(),
        can_manage_server_presets: store.can_manage(is_desktop),
        presets_file_path: store.presets_file_path(is_desktop),
    }
}

fn ensure_can_manage(state: &AppState, store: &PresetsStore) -> Result<(), ApiError> {
    if !state.config.mode.is_desktop() {
        return Err(ApiError::forbidden(
            "FORBIDDEN",
            "Server presets management is only available in Desktop mode",
        ));
    }
    if store.lock_custom_hosts() {
        return Err(ApiError::forbidden(
            "CUSTOM_HOSTS_LOCKED",
            "Server presets are locked by administrator configuration (lockCustomHosts)",
        ));
    }
    if store.writable_path.is_none() {
        return Err(ApiError::forbidden(
            "FORBIDDEN",
            "Server presets file is not writable",
        ));
    }
    Ok(())
}

fn map_store_error(err: PresetStoreError) -> ApiError {
    match err {
        PresetStoreError::NotWritable(msg) => ApiError::forbidden("FORBIDDEN", msg),
        PresetStoreError::SystemPresetImmutable(msg) => ApiError::forbidden("FORBIDDEN", msg),
        PresetStoreError::NotFound(msg) => ApiError::not_found(msg),
        PresetStoreError::InvalidInput(msg) => ApiError::bad_request(msg),
        PresetStoreError::Io(db_err) => ApiError::from(db_err),
    }
}

pub async fn list_presets(State(state): State<AppState>) -> Json<PresetsPayload> {
    let store = state.presets.read().await;
    Json(build_presets_payload(&state, &store))
}

pub async fn create_preset_server(
    State(state): State<AppState>,
    Json(raw): Json<Value>,
) -> Result<(StatusCode, Json<PresetMutationResponse>), ApiError> {
    let mut store = state.presets.write().await;
    ensure_can_manage(&state, &store)?;

    let input = validate_preset_value(&raw).map_err(ApiError::bad_request)?;
    let server = store.add_server(input).map_err(map_store_error)?;
    let presets = build_presets_payload(&state, &store);

    Ok((
        StatusCode::CREATED,
        Json(PresetMutationResponse { server, presets }),
    ))
}

pub async fn update_preset_server(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(raw): Json<Value>,
) -> Result<Json<PresetMutationResponse>, ApiError> {
    let mut store = state.presets.write().await;
    ensure_can_manage(&state, &store)?;

    let input = validate_preset_value(&raw).map_err(ApiError::bad_request)?;
    let server = store.update_server(&id, input).map_err(map_store_error)?;
    let presets = build_presets_payload(&state, &store);

    Ok(Json(PresetMutationResponse { server, presets }))
}

pub async fn delete_preset_server(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<PresetDeleteResponse>, ApiError> {
    let mut store = state.presets.write().await;
    ensure_can_manage(&state, &store)?;

    store.delete_server(&id).map_err(map_store_error)?;
    let presets = build_presets_payload(&state, &store);

    Ok(Json(PresetDeleteResponse {
        deleted_id: id,
        presets,
    }))
}

pub async fn import_preset_servers(
    State(state): State<AppState>,
    Json(req): Json<ImportPresetsRequest>,
) -> Result<Json<ImportPresetsResponse>, ApiError> {
    let mut store = state.presets.write().await;
    ensure_can_manage(&state, &store)?;

    if req.servers.len() > 500 {
        return Err(ApiError::bad_request(
            "Too many servers in import payload (maximum 500)",
        ));
    }

    let mut normalized: Vec<NormalizedPresetInput> = Vec::with_capacity(req.servers.len());
    for (idx, item) in req.servers.iter().enumerate() {
        let parsed = validate_preset_value(item)
            .map_err(|msg| ApiError::bad_request(format!("Server #{}: {msg}", idx + 1)))?;
        normalized.push(parsed);
    }

    let outcome = store
        .import_servers(normalized, req.mode)
        .map_err(map_store_error)?;
    let presets = build_presets_payload(&state, &store);
    let servers = presets.servers.clone();

    Ok(Json(ImportPresetsResponse {
        added: outcome.added,
        updated: outcome.updated,
        skipped: outcome.skipped,
        servers,
        presets,
    }))
}
