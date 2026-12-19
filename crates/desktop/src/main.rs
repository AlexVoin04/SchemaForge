#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::PathBuf;
use std::sync::mpsc;

use schemaforge_db_core::AllowedHosts;
use schemaforge_server::config::{load_presets, ServerConfig, ServerMode};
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

/// Resolves `presets.json` next to `schemaforge.exe` (portable & per-user install),
/// falling back to `PRESETS_PATH` environment variable if set.
fn resolve_presets_path() -> PathBuf {
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(dir) = exe_path.parent() {
            let beside_exe = dir.join("presets.json");
            if beside_exe.exists() {
                return beside_exe;
            }
        }
    }

    if let Ok(env_path) = std::env::var("PRESETS_PATH") {
        let trimmed = env_path.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }

    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(dir) = exe_path.parent() {
            return dir.join("presets.json");
        }
    }

    PathBuf::from("presets.json")
}

fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("info,tower_http=info")),
        )
        .init();

    let desktop_token = generate_token();
    let presets_path = resolve_presets_path();
    let presets = match load_presets(&presets_path) {
        Ok(p) => p,
        Err(e) => {
            tracing::error!(error = %e, "failed to load presets.json; falling back to empty unlocked config");
            Default::default()
        }
    };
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
        session_ttl_secs: 3600,
        cookie_secure: false,
        cors_origins: Vec::new(),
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
