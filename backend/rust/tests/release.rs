use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};

use axum::body::Body;
use axum::extract::State;
use axum::http::{HeaderMap, Request, StatusCode};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{Value, json};
use tower::ServiceExt;
use weibo_plus::{AppState, Config, app};

async fn json_response(router: axum::Router, uri: &str) -> (StatusCode, HeaderMap, Value) {
    let response = router
        .oneshot(Request::get(uri).body(Body::empty()).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let headers = response.headers().clone();
    let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
        .await
        .unwrap();
    (status, headers, serde_json::from_slice(&bytes).unwrap())
}

#[tokio::test]
async fn release_latest_detects_update_caches_and_supports_refresh() {
    let calls = Arc::new(AtomicUsize::new(0));
    let upstream = Router::new()
        .route(
            "/latest",
            get(|State(calls): State<Arc<AtomicUsize>>, headers: HeaderMap| async move {
                assert_eq!(headers["user-agent"], "vb-weibo-plus");
                let count = calls.fetch_add(1, Ordering::SeqCst);
                let tag = if count == 0 {
                    "weibo-plus-20261215"
                } else {
                    "weibo-plus-20261216"
                };
                Json(json!({
                    "tag_name": tag,
                    "html_url": format!("https://github.com/findxyz/vb-weibo-plus/releases/tag/{tag}"),
                    "published_at": "2026-12-15T04:00:00Z",
                    "body": "### 更新内容\n\n- 新增更新提示",
                    "assets": [
                        {
                            "name": "weibo-plus-java.7z",
                            "browser_download_url": format!("https://github.com/findxyz/vb-weibo-plus/releases/download/{tag}/weibo-plus-java.7z")
                        },
                        {
                            "name": "weibo-plus-rust.7z",
                            "browser_download_url": format!("https://github.com/findxyz/vb-weibo-plus/releases/download/{tag}/weibo-plus-rust.7z")
                        }
                    ]
                }))
            }),
        )
        .with_state(calls.clone());

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let latest_url = format!("http://{}/latest", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, upstream).await.unwrap() });

    let temp = tempfile::tempdir().unwrap();
    let state = AppState::new(Config {
        database_path: temp.path().join("release.db"),
        cookie_file: temp.path().join(".weibo_cookie.txt"),
        current_version: Some("weibo-plus-20261212".into()),
        release_latest_url: Some(latest_url),
        ..Config::default()
    })
    .await
    .unwrap();
    let router = app(state);

    let (current_status, current_headers, current) =
        json_response(router.clone(), "/weibo/release/current").await;
    assert_eq!(current_status, StatusCode::OK);
    assert_eq!(current_headers["cache-control"], "no-store");
    assert_eq!(current["currentVersion"], "weibo-plus-20261212");
    assert_eq!(calls.load(Ordering::SeqCst), 0);

    let (status, headers, first) = json_response(router.clone(), "/weibo/release/latest").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(headers["cache-control"], "no-store");
    assert_eq!(first["currentVersion"], "weibo-plus-20261212");
    assert_eq!(first["latestVersion"], "weibo-plus-20261215");
    assert_eq!(first["hasUpdate"], true);
    assert_eq!(first["assetName"], "weibo-plus-rust.7z");
    assert!(
        first["downloadUrl"]
            .as_str()
            .unwrap()
            .ends_with("/weibo-plus-rust.7z")
    );

    let (_, _, second) = json_response(router.clone(), "/weibo/release/latest").await;
    assert_eq!(second, first);
    assert_eq!(calls.load(Ordering::SeqCst), 1);

    let (_, _, refreshed) = json_response(router, "/weibo/release/latest?refresh=true").await;
    assert_eq!(refreshed["latestVersion"], "weibo-plus-20261216");
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    server.abort();
}

#[tokio::test]
async fn release_latest_degrades_silently_when_upstream_fails() {
    let upstream = Router::new().route(
        "/latest",
        get(|| async { StatusCode::INTERNAL_SERVER_ERROR }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let latest_url = format!("http://{}/latest", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, upstream).await.unwrap() });

    let temp = tempfile::tempdir().unwrap();
    let state = AppState::new(Config {
        database_path: temp.path().join("release-fail.db"),
        cookie_file: temp.path().join(".weibo_cookie.txt"),
        current_version: Some("weibo-plus-20261212".into()),
        release_latest_url: Some(latest_url),
        ..Config::default()
    })
    .await
    .unwrap();
    let router = app(state);

    let (status, _, body) = json_response(router, "/weibo/release/latest").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["hasUpdate"], false);
    assert_eq!(body["latestVersion"], Value::Null);
    server.abort();
}
