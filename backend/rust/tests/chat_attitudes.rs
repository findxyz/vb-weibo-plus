use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use axum::body::Body;
use axum::extract::Form;
use axum::http::{Request, StatusCode, header};
use axum::routing::post;
use axum::{Json, Router};
use serde_json::json;
use tower::ServiceExt;
use weibo_plus::{AppState, Config, app};

#[tokio::test]
async fn chat_attitudes_posts_add_cancel_validates_and_handles_upstream_failure() {
    let seen = Arc::new(Mutex::new(Vec::<HashMap<String, String>>::new()));
    let seen_clone = seen.clone();
    let upstream = Router::new().route(
        "/webim/groupchat/attitude.json",
        post(move |Form(form): Form<HashMap<String, String>>| {
            let seen = seen_clone.clone();
            async move {
                seen.lock().unwrap().push(form.clone());
                if form.get("attitude").map(String::as_str) == Some("失败表态") {
                    Json(json!({ "result": false, "error": "操作太频繁" }))
                } else {
                    Json(json!({ "result": true, "ts": 1797078857 }))
                }
            }
        }),
    );

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, upstream).await.unwrap() });

    let temp = tempfile::tempdir().unwrap();
    let state = AppState::new(Config {
        database_path: temp.path().join("chat-attitudes.db"),
        cookie_file: temp.path().join(".weibo_cookie.txt"),
        weibo_origin: Some(origin),
        ..Config::default()
    })
    .await
    .unwrap();
    state.credential.set(Some("SUB=fixture".into())).unwrap();
    let router = app(state);

    let add = router
        .clone()
        .oneshot(
            Request::post("/chat/attitudes")
                .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
                .body(Body::from("gid=101&mid=200&attitude=good&selected=true"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(add.status(), StatusCode::NO_CONTENT);

    let cancel = router
        .clone()
        .oneshot(
            Request::post("/chat/attitudes")
                .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
                .body(Body::from(
                    "gid=101&mid=200&attitude=%E9%BC%93%E6%8E%8C&selected=false",
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cancel.status(), StatusCode::NO_CONTENT);

    let invalid = router
        .clone()
        .oneshot(
            Request::post("/chat/attitudes")
                .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
                .body(Body::from("gid=101&mid=200&attitude=%20&selected=true"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(invalid.status(), StatusCode::BAD_REQUEST);

    let failed = router
        .oneshot(
            Request::post("/chat/attitudes")
                .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
                .body(Body::from(
                    "gid=101&mid=200&attitude=%E5%A4%B1%E8%B4%A5%E8%A1%A8%E6%80%81&selected=true",
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(failed.status(), StatusCode::BAD_GATEWAY);

    let recorded = seen.lock().unwrap();
    assert_eq!(recorded.len(), 3);
    assert_eq!(recorded[0]["gid"], "101");
    assert_eq!(recorded[0]["mid"], "200");
    assert_eq!(recorded[0]["attitude"], "good");
    assert_eq!(recorded[0]["type"], "1");
    assert_eq!(recorded[0]["source"], "209678993");
    assert_eq!(recorded[1]["attitude"], "鼓掌");
    assert_eq!(recorded[1]["type"], "2");
    server.abort();
}
