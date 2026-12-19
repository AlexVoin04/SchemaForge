use axum::extract::State;
use axum::Json;
use serde::Serialize;

use crate::config::PresetServer;
use crate::AppState;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PresetsPayload {
    pub lock_custom_hosts: bool,
    pub servers: Vec<PresetServer>,
    pub allowlist_active: bool,
}

pub async fn list_presets(State(state): State<AppState>) -> Json<PresetsPayload> {
    Json(PresetsPayload {
        lock_custom_hosts: state.config.presets.lock_custom_hosts,
        servers: state.config.presets.servers.clone(),
        allowlist_active: !state.config.allowed_hosts.is_unrestricted(),
    })
}
