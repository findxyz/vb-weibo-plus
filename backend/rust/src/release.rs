use std::time::{Duration, Instant};

use axum::extract::{Query, State};
use axum::http::header;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::AppState;

const DEFAULT_LATEST_URL: &str =
    "https://api.github.com/repos/findxyz/vb-weibo-plus/releases/latest";
const DEFAULT_RELEASES_URL: &str = "https://github.com/findxyz/vb-weibo-plus/releases";
const TARGET_ASSET: &str = "weibo-plus-rust.7z";
const SUCCESS_TTL: Duration = Duration::from_secs(6 * 60 * 60);
const FAILURE_TTL: Duration = Duration::from_secs(5 * 60);

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct CurrentRelease {
    current_version: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReleaseStatus {
    pub(crate) current_version: String,
    pub(crate) latest_version: Option<String>,
    pub(crate) has_update: bool,
    pub(crate) release_url: String,
    pub(crate) download_url: Option<String>,
    pub(crate) asset_name: Option<String>,
    pub(crate) published_at: Option<String>,
    pub(crate) notes: String,
}

#[derive(Clone)]
pub(crate) struct CachedRelease {
    status: ReleaseStatus,
    expires_at: Instant,
}

#[derive(Deserialize)]
struct LatestQuery {
    #[serde(default)]
    refresh: bool,
}

pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route("/weibo/release/current", get(current))
        .route("/weibo/release/latest", get(latest))
}

async fn current(State(state): State<AppState>) -> Response {
    let payload = CurrentRelease {
        current_version: current_version(&state),
    };
    ([(header::CACHE_CONTROL, "no-store")], Json(payload)).into_response()
}

async fn latest(State(state): State<AppState>, Query(query): Query<LatestQuery>) -> Response {
    let status = query_latest(&state, query.refresh).await;
    ([(header::CACHE_CONTROL, "no-store")], Json(status)).into_response()
}

async fn query_latest(state: &AppState, refresh: bool) -> ReleaseStatus {
    let mut guard = state.release_cache.lock().await;
    let now = Instant::now();
    if !refresh
        && let Some(cached) = guard.as_ref()
        && now < cached.expires_at
    {
        return cached.status.clone();
    }
    let current = current_version(state);
    let url = state
        .config
        .release_latest_url
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or(DEFAULT_LATEST_URL);
    let fetched = fetch_latest(&state.release_http, url, &current).await;
    let ttl = if fetched.latest_version.is_some() {
        SUCCESS_TTL
    } else {
        FAILURE_TTL
    };
    *guard = Some(CachedRelease {
        status: fetched.clone(),
        expires_at: now + ttl,
    });
    fetched
}

fn current_version(state: &AppState) -> String {
    if let Some(configured) = state
        .config
        .current_version
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        return configured.to_owned();
    }
    let built = option_env!("WEIBO_APP_VERSION").unwrap_or("dev").trim();
    if built.is_empty() {
        "dev".to_owned()
    } else {
        built.to_owned()
    }
}

async fn fetch_latest(http: &reqwest::Client, url: &str, current: &str) -> ReleaseStatus {
    let Ok(response) = http
        .get(url)
        .header(header::USER_AGENT, "vb-weibo-plus")
        .header(header::ACCEPT, "application/vnd.github+json")
        .send()
        .await
    else {
        return unavailable(current);
    };
    if !response.status().is_success() {
        return unavailable(current);
    }
    let Ok(body) = response.json::<Value>().await else {
        return unavailable(current);
    };
    let tag = body["tag_name"].as_str().unwrap_or_default().trim();
    if tag.is_empty() {
        return unavailable(current);
    }
    let release_url = safe_http_url(body["html_url"].as_str())
        .unwrap_or(DEFAULT_RELEASES_URL)
        .to_owned();
    let asset_url = find_asset_download_url(&body["assets"]);
    let asset_name = asset_url.as_ref().map(|_| TARGET_ASSET.to_owned());
    let download_url = Some(asset_url.unwrap_or_else(|| release_url.clone()));
    let published_at = body["published_at"]
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned);
    let notes = body["body"].as_str().unwrap_or_default().trim().to_owned();
    ReleaseStatus {
        current_version: current.to_owned(),
        latest_version: Some(tag.to_owned()),
        has_update: is_newer(tag, current),
        release_url,
        download_url,
        asset_name,
        published_at,
        notes,
    }
}

fn find_asset_download_url(assets: &Value) -> Option<String> {
    assets
        .as_array()?
        .iter()
        .find(|item| item["name"].as_str().map(str::trim) == Some(TARGET_ASSET))
        .and_then(|item| safe_http_url(item["browser_download_url"].as_str()))
        .map(str::to_owned)
}

fn safe_http_url(value: Option<&str>) -> Option<&str> {
    let trimmed = value?.trim();
    if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        Some(trimmed)
    } else {
        None
    }
}

fn unavailable(current: &str) -> ReleaseStatus {
    ReleaseStatus {
        current_version: current.to_owned(),
        latest_version: None,
        has_update: false,
        release_url: DEFAULT_RELEASES_URL.to_owned(),
        download_url: None,
        asset_name: None,
        published_at: None,
        notes: String::new(),
    }
}

fn is_newer(latest: &str, current: &str) -> bool {
    match (parse_version(latest), parse_version(current)) {
        (Some(latest), Some(current)) => latest > current,
        _ => false,
    }
}

fn parse_version(value: &str) -> Option<(u32, u32)> {
    let rest = value.trim().strip_prefix("weibo-plus-")?;
    let (date_part, patch_part) = match rest.split_once('.') {
        Some((date, patch)) => (date, Some(patch)),
        None => (rest, None),
    };
    if date_part.len() != 8 || !date_part.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let date = date_part.parse::<u32>().ok()?;
    let patch = match patch_part {
        None => 0,
        Some(part)
            if !part.is_empty()
                && part.len() <= 4
                && part.bytes().all(|byte| byte.is_ascii_digit()) =>
        {
            part.parse::<u32>().ok()?
        }
        _ => return None,
    };
    Some((date, patch))
}

#[cfg(test)]
mod tests {
    use super::is_newer;

    #[test]
    fn compares_release_versions() {
        assert!(is_newer("weibo-plus-20261212", "weibo-plus-20261210"));
        assert!(is_newer("weibo-plus-20261209.02", "weibo-plus-20261209.01"));
        assert!(is_newer("weibo-plus-20261209.01", "weibo-plus-20261209"));
        assert!(!is_newer("weibo-plus-20261212", "weibo-plus-20261212"));
        assert!(!is_newer("weibo-plus-20261210", "weibo-plus-20261212"));
        assert!(!is_newer("weibo-plus-20261212", "dev"));
    }
}
