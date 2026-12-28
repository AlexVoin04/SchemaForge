#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::PathBuf;
use std::sync::mpsc;

use schemaforge_db_core::{AllowedHosts, PgAutoRevokePolicy};
use schemaforge_server::config::{
    default_user_presets_path, PresetsStore, ServerConfig, ServerMode,
};
use schemaforge_server::session::generate_token;
use schemaforge_server::start_server;
use serde::Serialize;
use tauri::{Manager, State};
use tokio::sync::watch;
use tracing_subscriber::EnvFilter;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopConfig {
    api_base_url: String,
    desktop_token: String,
}

struct DesktopState {
    config: DesktopConfig,
    shutdown_tx: watch::Sender<bool>,
}

#[tauri::command]
fn get_desktop_config(state: State<'_, DesktopState>) -> DesktopConfig {
    state.config.clone()
}

/// Resolves `<exe_dir>/presets.json` and optional `PRESETS_PATH` environment variable.
fn resolve_desktop_presets() -> (PathBuf, PresetsStore) {
    let exe_presets_path = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|dir| dir.join("presets.json")))
        .unwrap_or_else(|| PathBuf::from("presets.json"));

    let env_presets_path = std::env::var("PRESETS_PATH")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);

    let fallback_user_path = default_user_presets_path();
    let store = PresetsStore::resolve_for_desktop(
        exe_presets_path.clone(),
        env_presets_path,
        fallback_user_path,
    );
    let primary_path = store
        .writable_path
        .clone()
        .unwrap_or(exe_presets_path);
    (primary_path, store)
}

fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("info,tower_http=info")),
        )
        .init();

    let desktop_token = generate_token();
    let (presets_path, presets_store) = resolve_desktop_presets();
    let presets = presets_store.effective_config();
    let allowed_hosts = match AllowedHosts::from_env() {
        Ok(a) => a,
        Err(e) => {
            tracing::error!(error = %e, "invalid ALLOWED_DB_HOSTS; falling back to unrestricted");
            AllowedHosts::unrestricted()
        }
    };

    let server_config = ServerConfig {
        bind_addr: SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0),
        mode: ServerMode::Desktop {
            desktop_token: desktop_token.clone(),
        },
        allowed_hosts,
        presets_path,
        presets,
        presets_store: Some(presets_store),
        session_ttl_secs: 3600,
        cookie_secure: false,
        cors_origins: Vec::new(),
        pg_auto_revoke_public_connect: PgAutoRevokePolicy::from_env(),
    };

    let (ready_tx, ready_rx) = mpsc::channel::<Result<(SocketAddr, watch::Sender<bool>), String>>();

    std::thread::Builder::new()
        .name("schemaforge-axum".to_string())
        .spawn(move || {
            let rt = match tokio::runtime::Builder::new_multi_thread()
                .enable_all()
                .build()
            {
                Ok(rt) => rt,
                Err(e) => {
                    let _ = ready_tx.send(Err(format!("failed to create Tokio runtime: {e}")));
                    return;
                }
            };

            rt.block_on(async move {
                match start_server(server_config).await {
                    Ok(handle) => {
                        let mut shutdown_rx = handle.shutdown_tx.subscribe();
                        let _ = ready_tx.send(Ok((handle.addr, handle.shutdown_tx)));
                        // Keep Tokio runtime alive until Tauri signals shutdown.
                        let _ = shutdown_rx.changed().await;
                        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                    }
                    Err(e) => {
                        let _ = ready_tx.send(Err(format!("failed to start local API server: {e}")));
                    }
                }
            });
        })
        .expect("failed to spawn local API server thread");

    let (addr, shutdown_tx) = ready_rx
        .recv()
        .expect("local API server thread terminated unexpectedly")
        .expect("failed to initialize local SchemaForge API server");

    let api_base_url = format!("http://{addr}");
    tracing::info!(api_base_url = %api_base_url, "local SchemaForge desktop API ready");

    let desktop_state = DesktopState {
        config: DesktopConfig {
            api_base_url,
            desktop_token,
        },
        shutdown_tx,
    };

    let app = tauri::Builder::default()
        .manage(desktop_state)
        .invoke_handler(tauri::generate_handler![get_desktop_config])
        .build(tauri::generate_context!())
        .expect("error while building SchemaForge desktop application");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            if let Some(state) = app_handle.try_state::<DesktopState>() {
                let _ = state.shutdown_tx.send(true);
            }
        }
    });
}
