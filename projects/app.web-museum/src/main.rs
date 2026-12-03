mod config;
mod db;
mod routes;
mod static_files;
mod tls;
mod wacz;

use std::path::PathBuf;

use anyhow::Context;
use clap::Parser;
use config::Config;
use db::Database;
use tower_http::trace::TraceLayer;
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt};

#[derive(Clone)]
pub struct AppState {
    pub db: Database,
    pub archive_dir: PathBuf,
    pub thumbnail_dir: PathBuf,
    pub dev_ca_path: Option<PathBuf>,
    pub max_upload_bytes: u64,
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::registry()
        .with(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "web_library_poc=info,tower_http=info".into()),
        )
        .with(tracing_subscriber::fmt::layer())
        .init();

    let config = Config::parse();
    config.ensure_dirs()?;

    let db = Database::open(&config.database_path()).context("open metadata database")?;
    let state = AppState {
        db,
        archive_dir: config.archive_dir(),
        thumbnail_dir: config.thumbnail_dir(),
        dev_ca_path: config
            .uses_generated_tls()
            .then(|| config.resolved_tls_ca_path()),
        max_upload_bytes: config.max_upload_bytes,
    };
    reindex_archives(&state).await?;

    let app = routes::router(state).layer(TraceLayer::new_for_http());

    if config.http {
        let listener = tokio::net::TcpListener::bind(config.bind)
            .await
            .with_context(|| format!("bind {}", config.bind))?;

        tracing::info!(
            url = %format!("http://{}", config.bind),
            data_dir = %config.data_dir.display(),
            "web library listening"
        );

        axum::serve(listener, app.into_make_service())
            .with_graceful_shutdown(shutdown_signal())
            .await
            .context("serve web library")?;
    } else {
        let tls_config = tls::rustls_config(&config).await?;

        tracing::info!(
            url = %format!("https://{}", config.bind),
            data_dir = %config.data_dir.display(),
            "web library listening"
        );

        axum_server::bind_rustls(config.bind, tls_config)
            .serve(app.into_make_service())
            .await
            .context("serve HTTPS web library")?;
    }

    Ok(())
}

async fn reindex_archives(state: &AppState) -> anyhow::Result<()> {
    let archives = state.db.list_archives()?;

    for archive in archives {
        let path = state.archive_dir.join(&archive.file_name);
        let archive_id = archive.id.clone();
        let inspected = tokio::task::spawn_blocking(move || wacz::inspect_wacz(&path))
            .await
            .map_err(anyhow::Error::from)?;

        let inspected = match inspected {
            Ok(inspected) => inspected,
            Err(err) => {
                tracing::warn!(
                    archive_id = %archive_id,
                    error = ?err,
                    "failed to reindex WACZ archive"
                );
                continue;
            }
        };

        let title = inspected
            .title
            .clone()
            .filter(|title| !title.trim().is_empty())
            .unwrap_or_else(|| archive.title.clone());
        let original_url = inspected
            .original_url
            .as_deref()
            .or(archive.original_url.as_deref());
        let captured_at = inspected
            .captured_at
            .as_deref()
            .or(archive.captured_at.as_deref());
        let pages = routes::page_records(&inspected.pages);

        state.db.update_archive_index(
            &archive.id,
            &title,
            original_url,
            captured_at,
            inspected.page_count,
        )?;
        state.db.replace_archive_pages(&archive.id, &pages)?;
    }

    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        tokio::signal::ctrl_c()
            .await
            .expect("install Ctrl-C handler");
    };

    #[cfg(unix)]
    let terminate = async {
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("install SIGTERM handler")
            .recv()
            .await;
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}
