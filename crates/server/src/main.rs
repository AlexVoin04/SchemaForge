use schemaforge_server::config::ServerConfig;
use schemaforge_server::start_server;
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("info,tower_http=info")),
        )
        .init();

    let config = ServerConfig::from_env()?;
    tracing::info!(
        bind_addr = %config.bind_addr,
        mode = config.mode.as_str(),
        presets_path = %config.presets_path.display(),
        lock_custom_hosts = config.presets.lock_custom_hosts,
        allowlist_active = !config.allowed_hosts.is_unrestricted(),
        session_ttl_secs = config.session_ttl_secs,
        pg_auto_revoke_public_connect = %config.pg_auto_revoke_public_connect,
        "starting SchemaForge server"
    );

    let handle = start_server(config).await?;
    tracing::info!(url = %format!("http://{}", handle.addr), "SchemaForge server listening");

    wait_for_shutdown().await;
    tracing::info!("shutdown signal received, closing sessions");
    let _ = handle.shutdown_tx.send(true);
    tokio::time::sleep(std::time::Duration::from_millis(250)).await;

    Ok(())
}

async fn wait_for_shutdown() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}
