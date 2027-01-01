use anyhow::Result;
use tracing_subscriber::EnvFilter;
use vcore_core::AppConfig;
use vcore_db::DbPool;
use vcore_server::{build_router, AppState};

#[tokio::main]
async fn main() -> Result<()> {
    if let Some(code) = vcore_server::run_ssh_askpass_cli() {
        std::process::exit(code);
    }
    let args: Vec<String> = std::env::args().collect();
    if let Some(code) = vcore_server::git_credentials::run_helper_cli(&args) {
        std::process::exit(code);
    }
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("vcore_server=info,tower_http=info")),
        )
        .init();

    let config = AppConfig::from_env();
    let bind_addr = config.bind_addr();
    let db = DbPool::open(&config.db_path).await?;

    tracing::info!(
        mode = ?config.mode,
        db = %config.db_path.display(),
        addr = %bind_addr,
        "starting vcore-server"
    );

    let mut state = AppState::new(db, config);
    vcore_server::asset_files::initialize(&state).await;
    vcore_server::init_socket_io(&mut state);
    vcore_server::git_credentials::init_helper(&state).await;
    vcore_server::pairing::init_on_startup(&state).await;
    let app = build_router(state);
    let listener = tokio::net::TcpListener::bind(bind_addr).await?;
    axum::serve(listener, app).await?;
    Ok(())
}
