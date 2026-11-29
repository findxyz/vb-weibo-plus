use axum::{
    Json, Router,
    body::{Body, to_bytes},
    extract::Query,
    http::{Request, StatusCode},
    routing::get,
};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, AtomicUsize, Ordering},
};
use std::time::{Duration, Instant};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Notify, mpsc};
use tokio::time::{sleep, timeout};
use tokio_tungstenite::{
    accept_hdr_async,
    tungstenite::{
        Message as WsMessage,
        handshake::server::{Request as WsRequest, Response as WsResponse},
        http::header as ws_header,
    },
};
use tower::ServiceExt;
use weibo_plus::{AppState, Config, app, start_background};

#[tokio::test]
async fn shared_weibo_routes_resolve_the_original_and_keep_missing_covers_out_of_the_card() {
    let upstream = Router::new()
        .route(
            "/ajax/statuses/longtext",
            get(|Query(query): Query<HashMap<String, String>>| async move {
                assert_eq!(query["id"], "123");
                Json(json!({"ok": 1, "data": {"longTextContent_raw": "原微博全文。"}}))
            }),
        )
        .route(
            "/ajax/statuses/show",
            get(|Query(query): Query<HashMap<String, String>>| async move {
                assert_eq!(query["id"], "123");
                Json(json!({"ok": 1, "idstr": "123", "page_info": {"page_pic": "https://example.com/not-a-video.jpg"}}))
            }),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, upstream).await.unwrap() });
    let directory = tempfile::tempdir().unwrap();
    let state = AppState::new(Config {
        database_path: directory.path().join("weibo.db"),
        cookie_file: directory.path().join(".weibo_cookie.txt"),
        weibo_origin: Some(origin),
        ..Config::default()
    })
    .await
    .unwrap();
    state.credential.set(Some("SUB=fixture".into())).unwrap();
    state.db.run(|db| {
        let urls = json!([{"status": {"text": "转发评论。", "retweeted_status": {"idstr": "123", "isLongText": true}}}]);
        db.execute(
            "INSERT INTO messages (mid, gid, media_type, url_objects, created_at, saved_at) VALUES (7, 3, 14, ?, 10, 20)",
            [urls.to_string()],
        )
    }).await.unwrap();
    let router = app(state);
    assert_eq!(
        response(&router, "/chat/messages/weiboText?gid=3&mid=7").await,
        json!({"text": "转发评论。"}),
    );
    assert_eq!(
        response(
            &router,
            "/chat/messages/weiboText?gid=3&mid=7&retweeted=true"
        )
        .await,
        json!({"text": "原微博全文。"}),
    );
    let cover = router
        .oneshot(
            Request::get("/chat/media?gid=3&mid=7&variant=weiboCover&retweeted=true")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cover.status(), StatusCode::NOT_FOUND);
    server.abort();
}

#[tokio::test]
async fn preserved_messages_are_paginated_in_both_directions_without_duplicate_boundaries() {
    let directory = tempfile::tempdir().unwrap();
    let state = AppState::new(Config {
        database_path: directory.path().join("weibo.db"),
        cookie_file: directory.path().join(".weibo_cookie.txt"),
        ..Config::default()
    })
    .await
    .unwrap();
    state
        .db
        .run(|db| {
            db.execute_batch(
                "INSERT INTO groups (gid, name, min_mid, max_mid) VALUES (2, '群聊', 1, 4);
        INSERT INTO messages (mid, gid, text, sender_name, created_at, saved_at, fid, media_type)
        VALUES (1, 2, 'hello_1', 'A', 10, 100, '', 0), (2, 2, 'hello_2', 'A', 20, 100, '', 0),
            (3, 2, '', 'B', 20, 100, 'opaque:3', 1), (4, 2, 'helloB', 'B', 30, 100, '', 0);",
            )
        })
        .await
        .unwrap();
    let router = app(state);
    let page = response(&router, "/chat/messages/cursor?gid=2&size=2").await;
    assert_eq!(page["group"]["name"], "群聊");
    assert_eq!(page["items"][0]["mid"], 4);
    assert_eq!(
        page["items"][1]["originalUrl"],
        "/chat/media?gid=2&mid=3&variant=original"
    );
    assert!(page["items"][1].get("fid").is_none());
    assert_eq!(page["nextBeforeCreatedAt"], 20);
    assert_eq!(page["nextBeforeMid"], 3);
    let older = response(
        &router,
        "/chat/messages/cursor?gid=2&size=2&beforeCreatedAt=20&beforeMid=3",
    )
    .await;
    assert_eq!(older["items"][0]["mid"], 2);
    assert_eq!(older["items"][1]["mid"], 1);
    assert_eq!(older["hasMore"], false);
    let newer = response(
        &router,
        "/chat/messages/cursor?gid=2&size=2&afterCreatedAt=10&afterMid=1",
    )
    .await;
    assert_eq!(newer["items"][0]["mid"], 3);
    assert_eq!(newer["items"][1]["mid"], 2);
    assert_eq!(newer["nextAfterMid"], 3);
    let history = response(&router, "/chat/messages?gid=2&page=1&size=1&keyword=hello_").await;
    assert_eq!(history["total"], 2);
    assert_eq!(history["items"][0]["mid"], 2);
    let groups = response(&router, "/chat/groups").await;
    assert_eq!(
        (
            groups[0]["autoCapture"].clone(),
            groups[0]["latestSenderName"].clone(),
            groups[0]["messageCount"].clone()
        ),
        (json!(false), json!("B"), json!(4))
    );
}

#[tokio::test]
async fn group_auto_capture_toggle_persists_validates_and_survives_group_sync() {
    let upstream = Router::new().route(
        "/webim/2/direct_messages/contacts.json",
        get(|| async {
            Json(json!({
                "totalNumber": 2,
                "contacts": [
                    {
                        "user": {
                            "id": 101,
                            "type": 2,
                            "name": "改名后的群",
                            "member_count": 15,
                            "max_member_count": 500,
                            "avatar_large": "https://example.test/101.jpg",
                            "creator": 9,
                            "admins": [9],
                            "description": "新简介",
                            "group_type": 3
                        }
                    },
                    {
                        "user": {
                            "id": 202,
                            "type": 2,
                            "name": "新同步群",
                            "member_count": 5,
                            "max_member_count": 200,
                            "avatar_large": "",
                            "creator": 8,
                            "admins": [8],
                            "description": "",
                            "group_type": 1
                        }
                    }
                ]
            }))
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, upstream).await.unwrap() });
    let directory = tempfile::tempdir().unwrap();
    let state = AppState::new(Config {
        database_path: directory.path().join("weibo.db"),
        cookie_file: directory.path().join(".weibo_cookie.txt"),
        weibo_origin: Some(origin),
        ..Config::default()
    })
    .await
    .unwrap();
    state.credential.set(Some("SUB=fixture".into())).unwrap();
    state
        .db
        .run(|db| {
            db.execute(
                "INSERT INTO groups (gid, name, created_at, updated_at) VALUES (101, '老群', 100, 200)",
                [],
            )
        })
        .await
        .unwrap();
    let router = app(state.clone());

    let enable = router
        .clone()
        .oneshot(
            Request::post("/chat/groups/autoCapture")
                .header(
                    axum::http::header::CONTENT_TYPE,
                    "application/x-www-form-urlencoded",
                )
                .body(Body::from("gid=101&enabled=true"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(enable.status(), StatusCode::OK);
    let enable_body: Value =
        serde_json::from_slice(&to_bytes(enable.into_body(), 32 * 1024).await.unwrap()).unwrap();
    assert_eq!(enable_body, json!({"gid": 101, "autoCapture": true}));

    let sync = router
        .clone()
        .oneshot(
            Request::post("/chat/groups/sync")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(sync.status(), StatusCode::OK);

    let groups = response(&router, "/chat/groups").await;
    let first = groups
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["gid"] == 101)
        .unwrap();
    let second = groups
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["gid"] == 202)
        .unwrap();
    assert_eq!(first["name"], "改名后的群");
    assert_eq!(first["autoCapture"], true);
    assert_eq!(second["name"], "新同步群");
    assert_eq!(second["autoCapture"], false);

    let disable = router
        .clone()
        .oneshot(
            Request::post("/chat/groups/autoCapture?gid=101&enabled=false")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(disable.status(), StatusCode::OK);
    let disable_body: Value =
        serde_json::from_slice(&to_bytes(disable.into_body(), 32 * 1024).await.unwrap()).unwrap();
    assert_eq!(disable_body, json!({"gid": 101, "autoCapture": false}));

    let missing = router
        .clone()
        .oneshot(
            Request::post("/chat/groups/autoCapture?gid=999999&enabled=true")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(missing.status(), StatusCode::NOT_FOUND);

    let invalid = router
        .oneshot(
            Request::post("/chat/groups/autoCapture?gid=0&enabled=true")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(invalid.status(), StatusCode::BAD_REQUEST);

    let persisted: i64 = state
        .db
        .run(|db| {
            db.query_row(
                "SELECT auto_capture FROM groups WHERE gid = 101",
                [],
                |row| row.get(0),
            )
        })
        .await
        .unwrap();
    assert_eq!(persisted, 0);
    server.abort();
}

async fn response(router: &axum::Router, uri: &str) -> Value {
    let response = router
        .clone()
        .oneshot(Request::get(uri).body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    serde_json::from_slice(&to_bytes(response.into_body(), 32 * 1024).await.unwrap()).unwrap()
}

#[tokio::test]
async fn historical_sticker_uses_the_same_origin_image_proxy() {
    let directory = tempfile::tempdir().unwrap();
    let state = AppState::new(Config {
        database_path: directory.path().join("weibo.db"),
        cookie_file: directory.path().join("test-weibo-cookie.txt"),
        ..Config::default()
    })
    .await
    .unwrap();
    let original = "http://wx2.sinaimg.cn/large/sticker.jpg?size=large&name=a%20b";
    let pic_infos = json!([{"original_pic": original}]).to_string();
    state
        .db
        .run(move |db| {
            db.execute(
                "INSERT INTO messages (mid, gid, media_type, pic_infos, created_at, saved_at)
                 VALUES (7, 3, 15, ?, 10, 20)",
                [pic_infos],
            )
        })
        .await
        .unwrap();
    let router = app(state);

    for route in [
        "/chat/messages?gid=3&page=1&size=10",
        "/chat/messages/cursor?gid=3&size=10",
    ] {
        let body = response(&router, route).await;
        let item = &body["items"][0];
        let preview = item["previewUrl"].as_str().unwrap();
        assert!(preview.starts_with("/chat/image?"), "{preview}");
        let parsed = reqwest::Url::parse(&format!("http://localhost{preview}")).unwrap();
        assert_eq!(
            parsed.query_pairs().next().unwrap(),
            ("url".into(), original.into())
        );
        assert_eq!(item["originalUrl"], preview);
    }
}

struct MockWeiboUpstream {
    origin: String,
    profile_requests: Arc<AtomicUsize>,
    message_requests: Arc<Mutex<Vec<i64>>>,
    message_notify: Arc<Notify>,
    ws_connects: Arc<AtomicUsize>,
    ws_disconnects: Arc<AtomicUsize>,
    ws_notify: Arc<Notify>,
    ws_push_sender: Arc<Mutex<Option<mpsc::UnboundedSender<Value>>>>,
    fail_messages: Arc<AtomicBool>,
    delay_messages_ms: Arc<AtomicUsize>,
    tasks: Vec<tokio::task::JoinHandle<()>>,
}

impl Drop for MockWeiboUpstream {
    fn drop(&mut self) {
        for task in &self.tasks {
            task.abort();
        }
    }
}

impl MockWeiboUpstream {
    #[allow(clippy::result_large_err)]
    async fn start(uid: i64, expected_cookie: Option<&'static str>) -> Self {
        let profile_requests = Arc::new(AtomicUsize::new(0));
        let message_requests = Arc::new(Mutex::new(Vec::new()));
        let message_notify = Arc::new(Notify::new());
        let ws_connects = Arc::new(AtomicUsize::new(0));
        let ws_disconnects = Arc::new(AtomicUsize::new(0));
        let ws_notify = Arc::new(Notify::new());
        let ws_push_sender = Arc::new(Mutex::new(None));
        let fail_messages = Arc::new(AtomicBool::new(false));
        let delay_messages_ms = Arc::new(AtomicUsize::new(0));
        let next_mid_by_gid: Arc<Mutex<HashMap<i64, i64>>> = Arc::new(Mutex::new(HashMap::new()));

        let http_router = Router::new()
            .route(
                "/webim/2/direct_messages/contacts.json",
                get(|| async {
                    Json(json!({
                        "totalNumber": 2,
                        "contacts": [
                            {"user": {"id": 101, "type": 2, "name": "动态群甲"}},
                            {"user": {"id": 202, "type": 2, "name": "动态群乙"}}
                        ]
                    }))
                }),
            )
            .route(
                "/webim/query_primary_info.json",
                get({
                    let profile_requests = profile_requests.clone();
                    move || {
                        let profile_requests = profile_requests.clone();
                        async move {
                            profile_requests.fetch_add(1, Ordering::SeqCst);
                            Json(json!({"websocket_gray": true, "profile": {"id": uid}}))
                        }
                    }
                }),
            )
            .route(
                "/webim/groupchat/query_messages.json",
                get({
                    let message_requests = message_requests.clone();
                    let message_notify = message_notify.clone();
                    let fail_messages = fail_messages.clone();
                    let delay_messages_ms = delay_messages_ms.clone();
                    let next_mid_by_gid = next_mid_by_gid.clone();
                    move |Query(query): Query<HashMap<String, String>>| {
                        let message_requests = message_requests.clone();
                        let message_notify = message_notify.clone();
                        let fail_messages = fail_messages.clone();
                        let delay_messages_ms = delay_messages_ms.clone();
                        let next_mid_by_gid = next_mid_by_gid.clone();
                        async move {
                            let delay = delay_messages_ms.load(Ordering::SeqCst);
                            if delay > 0 {
                                sleep(Duration::from_millis(delay as u64)).await;
                            }
                            if query.contains_key("max_mid") {
                                return (
                                    StatusCode::OK,
                                    Json(json!({"result": true, "messages": []})),
                                );
                            }
                            let gid: i64 = query["id"].parse().unwrap();
                            message_requests.lock().unwrap().push(gid);
                            message_notify.notify_waiters();
                            if fail_messages.load(Ordering::SeqCst) {
                                return (
                                    StatusCode::INTERNAL_SERVER_ERROR,
                                    Json(json!({"error": "upstream failure"})),
                                );
                            }
                            let (prev, mid) = {
                                let mut counters = next_mid_by_gid.lock().unwrap();
                                let entry = counters.entry(gid).or_insert(gid * 10);
                                let prev = (*entry > gid * 10).then_some(*entry);
                                *entry += 1;
                                (prev, *entry)
                            };
                            let mut page = Vec::new();
                            for item_mid in prev.into_iter().chain(std::iter::once(mid)) {
                                page.push(json!({
                                    "id": item_mid,
                                    "gid": gid,
                                    "type": 321,
                                    "media_type": 0,
                                    "content": format!("msg-{item_mid}"),
                                    "time": 1_700_000_000_000i64 + item_mid,
                                    "from_user": {"id": 1, "screen_name": "测试用户", "avatar_large": ""}
                                }));
                            }
                            (
                                StatusCode::OK,
                                Json(json!({
                                    "result": true,
                                    "messages": page
                                })),
                            )
                        }
                    }
                }),
            );

        let http_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let http_addr = http_listener.local_addr().unwrap();
        let http_task = tokio::spawn(async move {
            axum::serve(http_listener, http_router).await.unwrap();
        });

        let front_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let front_addr = front_listener.local_addr().unwrap();
        let front_task = tokio::spawn({
            let ws_connects = ws_connects.clone();
            let ws_disconnects = ws_disconnects.clone();
            let ws_notify = ws_notify.clone();
            let ws_push_sender = ws_push_sender.clone();
            async move {
                while let Ok((mut stream, _)) = front_listener.accept().await {
                    let ws_connects = ws_connects.clone();
                    let ws_disconnects = ws_disconnects.clone();
                    let ws_notify = ws_notify.clone();
                    let ws_push_sender = ws_push_sender.clone();
                    tokio::spawn(async move {
                        let mut head = [0u8; 32];
                        let n = stream.peek(&mut head).await.unwrap_or(0);
                        if head[..n].starts_with(b"GET /im ") {
                            let socket = accept_hdr_async(
                                stream,
                                |request: &WsRequest, response: WsResponse| {
                                    assert_eq!(request.uri().path(), "/im");
                                    if let Some(cookie) = expected_cookie {
                                        assert_eq!(request.headers()[ws_header::COOKIE], cookie);
                                    }
                                    Ok(response)
                                },
                            )
                            .await
                            .unwrap();
                            serve_mock_ws(
                                socket,
                                uid,
                                ws_connects,
                                ws_disconnects,
                                ws_notify,
                                ws_push_sender,
                            )
                            .await;
                        } else if let Ok(mut backend) = TcpStream::connect(http_addr).await {
                            let _ = tokio::io::copy_bidirectional(&mut stream, &mut backend).await;
                        }
                    });
                }
            }
        });

        Self {
            origin: format!("http://{front_addr}"),
            profile_requests,
            message_requests,
            message_notify,
            ws_connects,
            ws_disconnects,
            ws_notify,
            ws_push_sender,
            fail_messages,
            delay_messages_ms,
            tasks: vec![http_task, front_task],
        }
    }

    fn push_groupchat(&self, uid: i64, gid: i64) {
        let sender = self
            .ws_push_sender
            .lock()
            .unwrap()
            .clone()
            .expect("active WebSocket push sender");
        sender
            .send(json!([
                {
                    "channel": format!("/im/{uid}"),
                    "data": {"type": "groupchat", "info": {"gid": gid}}
                }
            ]))
            .unwrap();
    }

    fn request_count_for(&self, gid: i64) -> usize {
        self.message_requests
            .lock()
            .unwrap()
            .iter()
            .filter(|&&requested| requested == gid)
            .count()
    }

    async fn wait_for_request_count(&self, gid: i64, expected: usize) {
        timeout(Duration::from_secs(4), async {
            loop {
                let notified = self.message_notify.notified();
                if self.request_count_for(gid) >= expected {
                    break;
                }
                notified.await;
            }
        })
        .await
        .unwrap();
    }

    async fn wait_for_ws_connects(&self, expected: usize) {
        timeout(Duration::from_secs(4), async {
            loop {
                let notified = self.ws_notify.notified();
                if self.ws_connects.load(Ordering::SeqCst) >= expected {
                    break;
                }
                notified.await;
            }
        })
        .await
        .unwrap();
    }

    async fn wait_for_ws_disconnects(&self, expected: usize) {
        timeout(Duration::from_secs(4), async {
            loop {
                let notified = self.ws_notify.notified();
                if self.ws_disconnects.load(Ordering::SeqCst) >= expected {
                    break;
                }
                notified.await;
            }
        })
        .await
        .unwrap();
    }
}

async fn serve_mock_ws(
    mut socket: tokio_tungstenite::WebSocketStream<TcpStream>,
    uid: i64,
    ws_connects: Arc<AtomicUsize>,
    ws_disconnects: Arc<AtomicUsize>,
    ws_notify: Arc<Notify>,
    ws_push_sender: Arc<Mutex<Option<mpsc::UnboundedSender<Value>>>>,
) {
    let handshake = next_ws_frame(&mut socket).await;
    assert_eq!(handshake["channel"], "/meta/handshake");
    send_ws_frames(
        &mut socket,
        json!([{"channel": "/meta/handshake", "successful": true, "clientId": "mock-ws"}]),
    )
    .await;
    let subscribe = next_ws_frame(&mut socket).await;
    assert_eq!(subscribe["channel"], "/meta/subscribe");
    assert_eq!(subscribe["subscription"], format!("/im/{uid}"));
    let connect = next_ws_frame(&mut socket).await;
    assert_eq!(connect["channel"], "/meta/connect");
    send_ws_frames(
        &mut socket,
        json!([
            {"channel": "/meta/subscribe", "successful": true},
            {"channel": "/meta/connect", "successful": true}
        ]),
    )
    .await;
    let follow_up = next_ws_frame(&mut socket).await;
    assert_eq!(follow_up["channel"], "/meta/connect");

    let (push_tx, mut push_rx) = mpsc::unbounded_channel();
    *ws_push_sender.lock().unwrap() = Some(push_tx);
    ws_connects.fetch_add(1, Ordering::SeqCst);
    ws_notify.notify_waiters();

    loop {
        tokio::select! {
            Some(frames) = push_rx.recv() => {
                if socket
                    .send(WsMessage::Text(frames.to_string().into()))
                    .await
                    .is_err()
                {
                    break;
                }
            }
            incoming = socket.next() => {
                match incoming {
                    Some(Ok(WsMessage::Close(_))) | Some(Err(_)) | None => break,
                    Some(Ok(_)) => {}
                }
            }
        }
    }
    ws_disconnects.fetch_add(1, Ordering::SeqCst);
    ws_notify.notify_waiters();
}

async fn next_ws_frame(socket: &mut tokio_tungstenite::WebSocketStream<TcpStream>) -> Value {
    let message = socket.next().await.unwrap().unwrap();
    let frames: Vec<Value> = serde_json::from_str(message.to_text().unwrap()).unwrap();
    frames.into_iter().next().unwrap()
}

async fn send_ws_frames(socket: &mut tokio_tungstenite::WebSocketStream<TcpStream>, frames: Value) {
    socket
        .send(WsMessage::Text(frames.to_string().into()))
        .await
        .unwrap();
}

async fn toggle_auto_capture(router: &Router, gid: i64, enabled: bool) -> Value {
    let response = router
        .clone()
        .oneshot(
            Request::post("/chat/groups/autoCapture")
                .header(
                    axum::http::header::CONTENT_TYPE,
                    "application/x-www-form-urlencoded",
                )
                .body(Body::from(format!("gid={gid}&enabled={enabled}")))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    serde_json::from_slice(&to_bytes(response.into_body(), 32 * 1024).await.unwrap()).unwrap()
}

#[tokio::test]
async fn dynamic_background_capture_connects_filters_and_disconnects_on_toggle() {
    let upstream = MockWeiboUpstream::start(123, Some("SUB=dynamic-test")).await;
    let directory = tempfile::tempdir().unwrap();
    let state = AppState::new(Config {
        database_path: directory.path().join("weibo.db"),
        cookie_file: directory.path().join(".weibo_cookie.txt"),
        weibo_origin: Some(upstream.origin.clone()),
        sync_group_fixed_delay: Duration::from_secs(60),
        ..Config::default()
    })
    .await
    .unwrap();
    state
        .credential
        .set(Some("SUB=dynamic-test".into()))
        .unwrap();
    start_background(state.clone());
    let router = app(state.clone());

    timeout(Duration::from_secs(4), async {
        loop {
            let groups = response(&router, "/chat/groups").await;
            if groups.as_array().is_some_and(|items| items.len() == 2) {
                break;
            }
            sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .unwrap();
    sleep(Duration::from_millis(2300)).await;
    assert!(upstream.message_requests.lock().unwrap().is_empty());
    assert_eq!(upstream.profile_requests.load(Ordering::SeqCst), 0);
    assert_eq!(upstream.ws_connects.load(Ordering::SeqCst), 0);

    assert_eq!(
        toggle_auto_capture(&router, 101, true).await,
        json!({"gid": 101, "autoCapture": true})
    );
    upstream.wait_for_request_count(101, 1).await;
    upstream.wait_for_ws_connects(1).await;
    timeout(Duration::from_secs(3), async {
        loop {
            let page = response(&router, "/chat/messages/cursor?gid=101&size=10").await;
            if page["items"]
                .as_array()
                .is_some_and(|items| !items.is_empty())
            {
                assert_eq!(page["items"][0]["mid"], 1011);
                break;
            }
            sleep(Duration::from_millis(30)).await;
        }
    })
    .await
    .unwrap();

    upstream.push_groupchat(123, 202);
    sleep(Duration::from_millis(200)).await;
    assert_eq!(upstream.request_count_for(202), 0);

    upstream.push_groupchat(123, 101);
    upstream.wait_for_request_count(101, 2).await;

    assert_eq!(
        toggle_auto_capture(&router, 202, true).await,
        json!({"gid": 202, "autoCapture": true})
    );
    upstream.wait_for_request_count(202, 1).await;
    assert_eq!(upstream.ws_connects.load(Ordering::SeqCst), 1);
    assert_eq!(upstream.ws_disconnects.load(Ordering::SeqCst), 0);

    upstream.push_groupchat(123, 202);
    upstream.wait_for_request_count(202, 2).await;

    assert_eq!(
        toggle_auto_capture(&router, 101, false).await,
        json!({"gid": 101, "autoCapture": false})
    );
    sleep(Duration::from_millis(150)).await;
    assert_eq!(upstream.ws_disconnects.load(Ordering::SeqCst), 0);
    upstream.push_groupchat(123, 101);
    sleep(Duration::from_millis(200)).await;
    assert_eq!(upstream.request_count_for(101), 2);

    assert_eq!(
        toggle_auto_capture(&router, 202, false).await,
        json!({"gid": 202, "autoCapture": false})
    );
    upstream.wait_for_ws_disconnects(1).await;
    sleep(Duration::from_millis(200)).await;
    assert_eq!(upstream.ws_connects.load(Ordering::SeqCst), 1);

    let captured_101 = response(&router, "/chat/messages/cursor?gid=101&size=10").await;
    let captured_202 = response(&router, "/chat/messages/cursor?gid=202&size=10").await;
    assert_eq!(captured_101["items"].as_array().unwrap().len(), 2);
    assert_eq!(captured_202["items"].as_array().unwrap().len(), 2);

    assert_eq!(
        toggle_auto_capture(&router, 101, true).await,
        json!({"gid": 101, "autoCapture": true})
    );
    upstream.wait_for_ws_connects(2).await;
}

#[tokio::test]
async fn auto_capture_toggle_does_not_block_or_rollback_on_missing_credential_or_upstream_error() {
    let upstream = MockWeiboUpstream::start(456, None).await;
    upstream.fail_messages.store(true, Ordering::SeqCst);
    upstream.delay_messages_ms.store(300, Ordering::SeqCst);
    let directory = tempfile::tempdir().unwrap();
    let state = AppState::new(Config {
        database_path: directory.path().join("weibo.db"),
        cookie_file: directory.path().join(".weibo_cookie.txt"),
        weibo_origin: Some(upstream.origin.clone()),
        sync_group_fixed_delay: Duration::from_millis(200),
        ..Config::default()
    })
    .await
    .unwrap();
    state
        .db
        .run(|db| {
            db.execute(
                "INSERT INTO groups (gid, name, created_at, updated_at) VALUES (303, '离线群', 100, 200)",
                [],
            )
        })
        .await
        .unwrap();
    start_background(state.clone());
    let router = app(state.clone());

    let started = Instant::now();
    assert_eq!(
        toggle_auto_capture(&router, 303, true).await,
        json!({"gid": 303, "autoCapture": true})
    );
    assert!(started.elapsed() < Duration::from_millis(200));
    sleep(Duration::from_millis(250)).await;
    let groups = response(&router, "/chat/groups").await;
    assert_eq!(groups[0]["autoCapture"], true);
    assert_eq!(upstream.ws_connects.load(Ordering::SeqCst), 0);

    state
        .credential
        .set(Some("SUB=restored-test".into()))
        .unwrap();
    upstream.wait_for_ws_connects(1).await;
    upstream.wait_for_request_count(303, 1).await;
    let groups = response(&router, "/chat/groups").await;
    assert_eq!(groups[0]["autoCapture"], true);

    upstream.delay_messages_ms.store(0, Ordering::SeqCst);
    upstream.fail_messages.store(false, Ordering::SeqCst);
    timeout(Duration::from_secs(4), async {
        loop {
            let page = response(&router, "/chat/messages/cursor?gid=303&size=10").await;
            if page["items"]
                .as_array()
                .is_some_and(|items| !items.is_empty())
            {
                assert_eq!(page["items"][0]["mid"], 3031);
                break;
            }
            sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .unwrap();
}
