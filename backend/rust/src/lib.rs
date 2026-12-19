mod analysis;
mod chat;
mod config;
pub mod cookie_refresh;
pub mod credential;
mod db;
pub mod login;
mod media;
mod openapi;
mod post;
pub mod qa;
mod release;
mod shanghai;
mod static_files;
pub mod weibo;

pub use config::Config;
pub use credential::Credential;
pub use db::{Db, DbError};

use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::{Router, extract::DefaultBodyLimit};

#[derive(Clone)]
pub struct AppState {
    pub config: Config,
    pub db: Db,
    pub credential: Credential,
    pub http: reqwest::Client,
    pub(crate) ai_http: reqwest::Client,
    pub(crate) release_http: reqwest::Client,
    pub(crate) release_cache: Arc<tokio::sync::Mutex<Option<release::CachedRelease>>>,
    pub(crate) cookie_refresh: Arc<cookie_refresh::RefreshGate>,
    pub(crate) post_history: Arc<Mutex<Option<post::HistoryStatus>>>,
    pub(crate) qa: Arc<qa::QaRuntime>,
}

#[derive(Debug, thiserror::Error)]
pub enum StartupError {
    #[error(transparent)]
    Database(#[from] DbError),
    #[error(transparent)]
    Http(#[from] reqwest::Error),
    #[error(transparent)]
    CredentialTask(#[from] tokio::task::JoinError),
}

impl AppState {
    pub async fn new(config: Config) -> Result<Self, StartupError> {
        let qa_runtime = Arc::new(qa::QaRuntime::new(&config));
        Self::with_qa_runtime(config, qa_runtime).await
    }

    pub async fn with_qa_backend(
        config: Config,
        backend: Arc<dyn qa::QaAgentBackend>,
    ) -> Result<Self, StartupError> {
        let qa_runtime = Arc::new(qa::QaRuntime::with_backend(backend));
        Self::with_qa_runtime(config, qa_runtime).await
    }

    async fn with_qa_runtime(config: Config, qa: Arc<qa::QaRuntime>) -> Result<Self, StartupError> {
        let db = Db::open(&config.database_path).await?;
        qa::recover_interrupted_turns(&db).await;
        let cookie_path = config.cookie_file.clone();
        let credential =
            tokio::task::spawn_blocking(move || Credential::load(&cookie_path)).await?;
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(60))
            .pool_idle_timeout(Duration::from_secs(90))
            .pool_max_idle_per_host(16)
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .build()?;
        let ai_http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .build()?;
        let release_http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(5))
            .build()?;
        Ok(Self {
            config,
            db,
            credential,
            http,
            ai_http,
            release_http,
            release_cache: Arc::default(),
            cookie_refresh: Arc::default(),
            post_history: Arc::default(),
            qa,
        })
    }
}

pub fn app(state: AppState) -> Router {
    let routes = login::routes()
        .merge(release::routes())
        .merge(chat::routes())
        .merge(post::routes())
        .merge(media::routes())
        .merge(analysis::routes())
        .merge(qa::routes())
        .merge(openapi::routes(&state.config));
    static_files::configure(routes, &state.config.frontend_dir)
        .layer(DefaultBodyLimit::max(21 * 1024 * 1024))
        .with_state(state)
}

pub fn start_background(state: AppState) {
    chat::start_background(state.clone());
    post::spawn_background(state.clone());
    cookie_refresh::start_background(state.clone());
    qa::start_background(state);
}
