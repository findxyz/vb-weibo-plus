use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::response::Response;
use axum::{
    Json, Router,
    extract::{Query, State},
    http::HeaderMap,
    routing::{get, post},
};
use serde_json::{Value, json};
use tower::ServiceExt;
use weibo_plus::{AppState, Config, app};

async fn json_response(router: axum::Router, uri: &str) -> (StatusCode, Value) {
    let request = Request::builder().uri(uri).body(Body::empty()).unwrap();
    let response: Response = router.oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
        .await
        .unwrap();
    (status, serde_json::from_slice(&bytes).unwrap())
}

#[tokio::test]
async fn java_captured_posts_keep_media_shape_pagination_and_calendar() {
    let temp = tempfile::tempdir().unwrap();
    let config = Config {
        database_path: temp.path().join("java.db"),
        cookie_file: temp.path().join(".weibo_cookie.txt"),
        ..Config::default()
    };
    let state = AppState::new(config).await.unwrap();
    state.db.run(|db| {
        db.execute_batch(
            r#"INSERT INTO bloggers(uid, screen_name, verified) VALUES (7, '示例', 1);
               INSERT INTO posts(mblogid, post_id, uid, content, pics_json, retweeted_json, created_at, saved_at)
                   VALUES ('older', 9007199254740993, 7, 'discount 10%', '[{"pid":"p1","thumbnail":{"w":50,"h":25,"url":"https://a.sinaimg.cn/x"},"original":{"w":100,"h":50,"url":"https://a.sinaimg.cn/o"}}]', '', 1786896000000, 1);
               INSERT INTO posts(mblogid, post_id, uid, content, retweeted_json, created_at, saved_at)
                   VALUES ('newer', 9007199254740994, 7, '', '{"content":"coupon 10%","mblogid":"quoted","uid":22}', 1786896000000, 2);"#,
        )
    }).await.unwrap();
    let router = app(state);

    let (status, response) = json_response(
        router.clone(),
        "/post/list?uids=7&uids=8&keyword=%25&size=1&page=2",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(response["total"], 2);
    assert_eq!(response["items"][0]["postId"], 9_007_199_254_740_993_i64);
    assert_eq!(response["items"][0]["blogger"]["screenName"], "示例");
    assert_eq!(
        response["items"][0]["pics"][0]["originalUrl"],
        "/post/image?mblogId=older&pid=p1&variant=original"
    );
    assert_eq!(response["items"][0]["pics"][0]["thumbnailWidth"], 50);

    let (_, calendar) = json_response(router.clone(), "/post/calendar?uid=7").await;
    assert_eq!(calendar["months"][0]["count"], 2);
    assert_eq!(calendar["months"][0]["days"][0]["count"], 2);
    assert_eq!(calendar["months"][0]["days"][0]["date"], "2026-08-17");

    let (status, invalid) = json_response(router, "/post/list?uids=7,8").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(
        invalid,
        json!({"code":400,"msg":"uids 必须使用重复查询参数传递。"})
    );
}

#[tokio::test]
async fn captured_long_text_and_like_use_java_requests_without_replaying_writes() {
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };

    let like_writes = Arc::new(AtomicUsize::new(0));
    let upstream = Router::new()
        .route("/ajax/statuses/mymblog", get(|| async { Json(json!({"ok":1,"data":{"list":[{
            "id": 512, "mblogid":"long", "user":{"id":6, "screen_name":"示例"},
            "created_at":"Mon Aug 17 00:00:00 +0800 2026", "text":"简短", "isLongText":true
        }]}})) }))
        .route("/ajax/statuses/longtext", get(|| async { Json(json!({"ok":1,"data":{
            "longTextContent":"<p>完整内容</p>", "longTextContent_raw":"完整内容",
        }})) }))
        .route("/ajax/statuses/show", get(|| async { Json(json!({
            "ok":1,"idstr":"512","attitudes_status":1,"attitudes_count":2,
        })) }))
        .route("/", get(|| async { ([("set-cookie","XSRF-TOKEN=token%2Bvalue; Path=/")], "home") }))
        .route("/ajax/statuses/setLike", post(
            |State(writes): State<Arc<AtomicUsize>>, headers: HeaderMap, body: String| async move {
                assert_eq!(body, "id=512");
                assert_eq!(headers["x-xsrf-token"], "token+value");
                assert_eq!(headers["cookie"], "SUB=fixture; XSRF-TOKEN=token%2Bvalue");
                writes.fetch_add(1, Ordering::SeqCst);
                Json(json!({"ok":1}))
            },
        ))
        .with_state(like_writes.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, upstream).await.unwrap() });
    let temp = tempfile::tempdir().unwrap();
    let state = AppState::new(Config {
        database_path: temp.path().join("java.db"),
        cookie_file: temp.path().join(".weibo_cookie.txt"),
        weibo_origin: Some(origin),
        ..Config::default()
    })
    .await
    .unwrap();
    state.credential.set(Some("SUB=fixture".into())).unwrap();
    let app = app(state);
    let post_form = |uri: &str, form: &'static str| {
        Request::post(uri)
            .header("Content-Type", "application/x-www-form-urlencoded")
            .body(Body::from(form))
            .unwrap()
    };
    let created = app
        .clone()
        .oneshot(post_form("/post/bloggers", "uid=6"))
        .await
        .unwrap();
    assert_eq!(created.status(), StatusCode::OK);
    let (_, list) = json_response(app.clone(), "/post/list?uids=6").await;
    assert_eq!(list["items"][0]["content"], "<p>完整内容</p>");
    assert_eq!(list["items"][0]["contentRaw"], "完整内容");
    let read = app
        .clone()
        .oneshot(
            Request::get("/post/like?mblogId=long")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(read.status(), StatusCode::OK);
    assert_eq!(read.headers()["cache-control"], "no-store");
    let write = app
        .oneshot(post_form("/post/like", "mblogId=long&liked=true"))
        .await
        .unwrap();
    assert_eq!(write.status(), StatusCode::NO_CONTENT);
    assert_eq!(like_writes.load(Ordering::SeqCst), 1);
    server.abort();
}

#[tokio::test]
async fn post_like_reuses_existing_xsrf_and_overrides_cookie_without_duplicating() {
    use axum::http::HeaderMap;
    use std::sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    };

    let home_calls = Arc::new(AtomicUsize::new(0));
    let seen_headers: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(Vec::new()));
    let upstream = Router::new()
        .route(
            "/ajax/statuses/mymblog",
            get(|| async {
                Json(json!({"ok":1,"data":{"list":[{
                    "id": 512, "mblogid":"long", "user":{"id":6, "screen_name":"示例"},
                    "created_at":"Mon Aug 17 00:00:00 +0800 2026", "text":"简短", "isLongText":false
                }]}}))
            }),
        )
        .route(
            "/",
            get({
                let home_calls = home_calls.clone();
                move || async move {
                    if home_calls.fetch_add(1, Ordering::SeqCst) == 0 {
                        (HeaderMap::new(), "home")
                    } else {
                        let mut headers = HeaderMap::new();
                        headers.append(
                            "set-cookie",
                            "XSRF-TOKEN=fresh%2Ftok+1; Path=/".parse().unwrap(),
                        );
                        headers.append("set-cookie", "WBPSESS=fresh-sess; Path=/".parse().unwrap());
                        (headers, "home")
                    }
                }
            }),
        )
        .route(
            "/ajax/statuses/setLike",
            post({
                let seen_headers = seen_headers.clone();
                move |headers: HeaderMap, body: String| async move {
                    assert_eq!(body, "id=512");
                    seen_headers.lock().unwrap().push((
                        headers["x-xsrf-token"].to_str().unwrap().to_owned(),
                        headers["cookie"].to_str().unwrap().to_owned(),
                    ));
                    Json(json!({"ok": 1}))
                }
            }),
        );

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, upstream).await.unwrap() });
    let temp = tempfile::tempdir().unwrap();
    let state = AppState::new(Config {
        database_path: temp.path().join("xsrf.db"),
        cookie_file: temp.path().join(".weibo_cookie.txt"),
        weibo_origin: Some(origin),
        ..Config::default()
    })
    .await
    .unwrap();
    state
        .credential
        .set(Some(
            "SUB=fixture; XSRF-TOKEN=saved%2Btok; WBPSESS=old-sess".into(),
        ))
        .unwrap();
    let app = app(state);
    let post_form = |uri: &str, form: &'static str| {
        Request::post(uri)
            .header("Content-Type", "application/x-www-form-urlencoded")
            .body(Body::from(form))
            .unwrap()
    };
    let created = app
        .clone()
        .oneshot(post_form("/post/bloggers", "uid=6"))
        .await
        .unwrap();
    assert_eq!(created.status(), StatusCode::OK);

    let reused = app
        .clone()
        .oneshot(post_form("/post/like", "mblogId=long&liked=true"))
        .await
        .unwrap();
    assert_eq!(reused.status(), StatusCode::NO_CONTENT);

    let overridden = app
        .oneshot(post_form("/post/like", "mblogId=long&liked=true"))
        .await
        .unwrap();
    assert_eq!(overridden.status(), StatusCode::NO_CONTENT);

    let recorded = seen_headers.lock().unwrap();
    assert_eq!(recorded.len(), 2);
    assert_eq!(recorded[0].0, "saved+tok");
    assert_eq!(
        recorded[0].1,
        "SUB=fixture; XSRF-TOKEN=saved%2Btok; WBPSESS=old-sess"
    );
    assert_eq!(recorded[1].0, "fresh/tok+1");
    assert_eq!(
        recorded[1].1,
        "SUB=fixture; XSRF-TOKEN=fresh%2Ftok+1; WBPSESS=fresh-sess"
    );
    server.abort();
}

#[tokio::test]
async fn history_range_reports_progress_conflict_partial_failure_and_zero_success() {
    use std::{collections::HashMap, sync::Arc, time::Duration};
    use tokio::sync::Notify;

    let started = Arc::new(Notify::new());
    let release = Arc::new(Notify::new());
    let upstream = Router::new().route(
        "/ajax/statuses/searchProfile",
        get({
            let (started, release) = (started.clone(), release.clone());
            move |Query(query): Query<HashMap<String, String>>| {
                let (started, release) = (started.clone(), release.clone());
                async move {
                    if query["uid"] == "7" && query["starttime"] == "1783612800" {
                        if query["page"] == "1" {
                            started.notify_one();
                            release.notified().await;
                            return Json(json!({"ok":1,"data":{"list":[{
                                "id":512,"mblogid":"captured","user":{"id":7,"screen_name":"示例"},
                                "created_at":"Fri Jul 10 08:00:00 +0800 2026","text":"已保存"
                            }]}}));
                        }
                    } else if query["uid"] == "7" {
                        return Json(json!({"ok":0,"msg":"模拟失败"}));
                    }
                    Json(json!({"ok":1,"data":{"list":[]}}))
                }
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, upstream).await.unwrap() });
    let temp = tempfile::tempdir().unwrap();
    let config = Config {
        database_path: temp.path().join("history.db"),
        cookie_file: temp.path().join("cookie.txt"),
        weibo_origin: Some(origin),
        ..Config::default()
    };
    let state = AppState::new(config.clone()).await.unwrap();
    state.credential.set(Some("SUB=fixture".into())).unwrap();
    let router = app(state);
    let status_request = || Request::get("/post/range").body(Body::empty()).unwrap();
    let submit = |uid| {
        Request::post(format!(
            "/post/range?uid={uid}&start=2026-07-10%2000:00:00&end=2026-07-11%2023:59:59"
        ))
        .body(Body::empty())
        .unwrap()
    };

    let idle = router.clone().oneshot(status_request()).await.unwrap();
    assert_eq!(idle.status(), StatusCode::NO_CONTENT);
    assert_eq!(idle.headers()["cache-control"], "no-store");
    let accepted = router.clone().oneshot(submit(7)).await.unwrap();
    assert_eq!(accepted.status(), StatusCode::NO_CONTENT);
    tokio::time::timeout(Duration::from_secs(5), started.notified())
        .await
        .unwrap();
    let (_, running) = json_response(router.clone(), "/post/range").await;
    assert_eq!(running["phase"], "RUNNING");
    assert_eq!(running["uid"], 7);
    assert_eq!(running["start"], "2026-07-10");
    assert_eq!(running["end"], "2026-07-11");
    assert_eq!(running["currentDate"], "2026-07-10");
    let conflict = router.clone().oneshot(submit(8)).await.unwrap();
    assert_eq!(conflict.status(), StatusCode::CONFLICT);
    release.notify_one();

    let terminal = |router: axum::Router| async move {
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                let (_, task) = json_response(router.clone(), "/post/range").await;
                if matches!(task["phase"].as_str(), Some("SUCCEEDED" | "FAILED")) {
                    break task;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap()
    };
    let failure = terminal(router.clone()).await;
    assert_eq!(failure["phase"], "FAILED");
    assert_eq!(failure["uid"], 7);
    assert_eq!(failure["currentDate"], "2026-07-11");
    assert_eq!(failure["insertedCount"], 1);
    assert_eq!(failure["failureReason"], "微博请求失败。");
    let (_, list) = json_response(router.clone(), "/post/list?uids=7").await;
    assert_eq!(list["items"][0]["mblogId"], "captured");

    let accepted = router.clone().oneshot(submit(8)).await.unwrap();
    assert_eq!(accepted.status(), StatusCode::NO_CONTENT);
    let success = terminal(router).await;
    assert_eq!(success["phase"], "SUCCEEDED");
    assert_eq!(success["uid"], 8);
    assert_eq!(success["insertedCount"], 0);
    assert_eq!(success["fetchedCount"], 0);
    let restarted = app(AppState::new(config).await.unwrap());
    assert_eq!(
        restarted.oneshot(status_request()).await.unwrap().status(),
        StatusCode::NO_CONTENT
    );
    server.abort();
}

#[tokio::test]
async fn post_comments_replies_and_comment_likes_match_java_contract() {
    use std::collections::HashMap;
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };

    let comment_like_writes = Arc::new(AtomicUsize::new(0));
    let upstream = Router::new()
        .route(
            "/ajax/statuses/show",
            get(|| async {
                Json(json!({
                    "ok": 1,
                    "idstr": "5316949752945053",
                    "attitudes_status": 1,
                    "attitudes_count": 7,
                    "comments_count": 42
                }))
            }),
        )
        .route(
            "/ajax/statuses/buildComments",
            get(|Query(query): Query<HashMap<String, String>>| async move {
                if query.get("fetch_level").map(String::as_str) == Some("0") {
                    assert_eq!(query.get("uid").map(String::as_str), Some("1401527553"));
                    assert_eq!(query.get("flow").map(String::as_str), Some("0"));
                    if query.get("id").map(String::as_str) == Some("5316949752945054") {
                        return Json(json!({
                            "ok": 1,
                            "total_number": 5,
                            "max_id": 5_375_639_815_195_355_i64,
                            "data": [
                                {
                                    "idstr": "5375291369456401",
                                    "rootidstr": "5375291369456401",
                                    "created_at": "Sat Dec 12 10:54:42 +0800 2026",
                                    "text": "第一条",
                                    "text_raw": "第一条",
                                    "total_number": 2,
                                    "user": {"id": 201, "screen_name": "用户甲", "verified": false}
                                },
                                {
                                    "idstr": "5375291369456402",
                                    "rootidstr": "5375291369456402",
                                    "created_at": "Sat Dec 12 10:55:42 +0800 2026",
                                    "text": "第二条",
                                    "text_raw": "第二条",
                                    "total_number": 1,
                                    "user": {"id": 202, "screen_name": "用户乙", "verified": false}
                                }
                            ]
                        }));
                    }
                    assert_eq!(query.get("id").map(String::as_str), Some("5316949752945053"));
                    return Json(json!({
                        "ok": 1,
                        "total_number": 52,
                        "max_id": 207_616_128_982_982_i64,
                        "data": [
                            {
                                "idstr": "5375291369456401",
                                "rootidstr": "5375291369456401",
                                "created_at": "Sat Dec 12 10:54:42 +0800 2026",
                                "text": "热评内容",
                                "text_raw": "热评内容",
                                "source": "四川",
                                "liked": true,
                                "like_counts": 57,
                                "isLikedByMblogAuthor": true,
                                "total_number": 3,
                                "user": {
                                    "id": 3_256_752_651_i64,
                                    "screen_name": "热评用户",
                                    "avatar_large": "https://tvax2.sinaimg.cn/avatar.jpg",
                                    "profile_url": "/u/3256752651",
                                    "verified": true
                                },
                                "url_struct": [
                                    {
                                        "pic_ids": ["pid1", "pid2"],
                                        "pic_infos": {
                                            "pid1": {
                                                "bmiddle": {"url": "https://wx2.sinaimg.cn/bmiddle/pid1.jpg", "width": 440, "height": 661},
                                                "woriginal": {"url": "https://wx2.sinaimg.cn/woriginal/pid1.jpg", "width": "1290", "height": "1940"}
                                            },
                                            "pid2": {
                                                "thumbnail": {"url": "https://wx4.sinaimg.cn/thumbnail/pid2.jpg", "width": 100, "height": 120},
                                                "large": {"url": "https://wx4.sinaimg.cn/large/pid2.jpg", "width": 1080, "height": 1278}
                                            }
                                        }
                                    },
                                    {
                                        "pic_ids": ["pid1"],
                                        "pic_infos": {
                                            "pid1": {
                                                "bmiddle": {"url": "https://wx2.sinaimg.cn/bmiddle/pid1.jpg", "width": 440, "height": 661}
                                            }
                                        }
                                    }
                                ],
                                "comments": [
                                    {
                                        "idstr": "5375332557262127",
                                        "rootidstr": "5375291369456401",
                                        "created_at": "Sat Dec 12 11:00:00 +0800 2026",
                                        "text": "博主回复",
                                        "text_raw": "博主回复",
                                        "source": "北京",
                                        "liked": false,
                                        "like_count": 9,
                                        "user": {
                                            "id": 1_401_527_553_i64,
                                            "screen_name": "博主本人",
                                            "profile_image_url": "https://tvax1.sinaimg.cn/author.jpg",
                                            "profile_url": "/u/1401527553",
                                            "verified": false
                                        },
                                        "reply_comment": {
                                            "idstr": "5375291369456401",
                                            "user": {"id": 3_256_752_651_i64, "screen_name": "热评用户"}
                                        }
                                    }
                                ]
                            }
                        ]
                    }));
                }
                assert_eq!(query.get("fetch_level").map(String::as_str), Some("1"));
                assert_eq!(query.get("id").map(String::as_str), Some("5375291369456401"));
                if query.get("max_id").map(String::as_str) == Some("0") {
                    return Json(json!({
                        "ok": 1,
                        "total_number": 2,
                        "max_id": 0,
                        "data": [
                            {
                                "idstr": "5375332557262127",
                                "rootidstr": "5375291369456401",
                                "created_at": "Sat Dec 12 11:00:00 +0800 2026",
                                "text": "好图",
                                "text_raw": "好图",
                                "pic_num": 0,
                                "user": {"id": 1_401_527_553_i64, "screen_name": "博主本人"},
                                "url_struct": [
                                    {
                                        "short_url": "http://t.cn/AXQPn5nW",
                                        "pic_ids": ["parent-pid"],
                                        "pic_infos": {
                                            "parent-pid": {
                                                "bmiddle": {"url": "https://wx3.sinaimg.cn/bmiddle/parent-pid.jpg", "width": 440, "height": 146}
                                            }
                                        },
                                        "vip_gif": {"comment_id": 5_375_291_369_456_401_i64}
                                    }
                                ]
                            },
                            {
                                "idstr": "5375332557262128",
                                "rootidstr": "5375291369456401",
                                "created_at": "Sat Dec 12 11:05:00 +0800 2026",
                                "text": "我也发一张 ",
                                "text_raw": "我也发一张 http://t.cn/AXOwnPic",
                                "pic_num": 1,
                                "mix_media_ids": ["http://t.cn/AXOwnPic"],
                                "user": {"id": 202, "screen_name": "带图回复"},
                                "url_struct": [
                                    {
                                        "short_url": "http://t.cn/AXQPn5nW",
                                        "pic_ids": ["parent-pid"],
                                        "pic_infos": {
                                            "parent-pid": {
                                                "bmiddle": {"url": "https://wx3.sinaimg.cn/bmiddle/parent-pid.jpg", "width": 440, "height": 146}
                                            }
                                        },
                                        "vip_gif": {"comment_id": 5_375_291_369_456_401_i64}
                                    },
                                    {
                                        "short_url": "http://t.cn/AXOwnPic",
                                        "pic_ids": ["own-pid"],
                                        "pic_infos": {
                                            "own-pid": {
                                                "bmiddle": {"url": "https://wx4.sinaimg.cn/bmiddle/own-pid.jpg", "width": 440, "height": 440}
                                            }
                                        },
                                        "vip_gif": {"comment_id": 5_375_332_557_262_128_i64}
                                    }
                                ]
                            }
                        ]
                    }));
                }
                assert_eq!(query.get("max_id").map(String::as_str), Some("12345"));
                Json(json!({
                    "ok": 1,
                    "total_number": 2,
                    "max_id": 0,
                    "data": [
                        {
                            "idstr": "5375332557262999",
                            "rootidstr": "5375291369456401",
                            "created_at": "Sat Dec 12 11:10:00 +0800 2026",
                            "text": "楼中楼回复",
                            "text_raw": "楼中楼回复",
                            "source": "广东",
                            "liked": false,
                            "like_counts": 4,
                            "user": {"id": 999, "screen_name": "路人"}
                        }
                    ]
                }))
            }),
        )
        .route(
            "/",
            get(|| async { ([("set-cookie", "XSRF-TOKEN=token%2Bvalue; Path=/")], "home") }),
        )
        .route(
            "/ajax/statuses/updateLike",
            post(
                |State(writes): State<Arc<AtomicUsize>>, headers: HeaderMap, body: String| async move {
                    assert_eq!(body, "object_id=5375291369456401&object_type=comment");
                    assert_eq!(headers["x-xsrf-token"], "token+value");
                    writes.fetch_add(1, Ordering::SeqCst);
                    Json(json!({"ok": 1}))
                },
            ),
        )
        .route(
            "/ajax/statuses/destroyLike",
            post(
                |State(writes): State<Arc<AtomicUsize>>, headers: HeaderMap, body: String| async move {
                    assert_eq!(body, "object_id=5375332557262127&object_type=comment");
                    assert_eq!(headers["x-xsrf-token"], "token+value");
                    writes.fetch_add(1, Ordering::SeqCst);
                    Json(json!({"ok": 1}))
                },
            ),
        )
        .with_state(comment_like_writes.clone());

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, upstream).await.unwrap() });
    let temp = tempfile::tempdir().unwrap();
    let state = AppState::new(Config {
        database_path: temp.path().join("comments.db"),
        cookie_file: temp.path().join(".weibo_cookie.txt"),
        weibo_origin: Some(origin),
        ..Config::default()
    })
    .await
    .unwrap();
    state.credential.set(Some("SUB=fixture".into())).unwrap();
    state
        .db
        .run(|db| {
            db.execute_batch(
                "INSERT INTO bloggers(uid, screen_name, verified) VALUES (1401527553, '博主本人', 1);
                 INSERT INTO posts(mblogid, post_id, uid, content, comments_count, created_at, saved_at)
                     VALUES ('local-post', 5316949752945053, 1401527553, '正文', 5, 1786896000000, 1),
                            ('local-post-complete', 5316949752945054, 1401527553, '正文二', 5, 1786896000001, 1);",
            )
        })
        .await
        .unwrap();
    let router = app(state);

    let (status, like_state) = json_response(router.clone(), "/post/like?mblogId=local-post").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(like_state["liked"], true);
    assert_eq!(like_state["count"], 7);
    assert_eq!(like_state["commentsCount"], 42);

    let response = router
        .clone()
        .oneshot(
            Request::get("/post/comments?mblogId=local-post")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["cache-control"], "no-store");
    let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
        .await
        .unwrap();
    let comments: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(comments["total"], 52);
    assert_eq!(comments["nextMaxId"], "207616128982982");
    assert_eq!(comments["hasMore"], true);
    assert_eq!(comments["items"][0]["id"], "5375291369456401");
    assert_eq!(comments["items"][0]["likeCount"], 57);
    assert_eq!(comments["items"][0]["likedByAuthor"], true);
    assert_eq!(comments["items"][0]["pics"].as_array().unwrap().len(), 2);
    assert_eq!(
        comments["items"][0]["pics"][0]["thumbnailUrl"],
        "/chat/image?url=https%3A%2F%2Fwx2.sinaimg.cn%2Fbmiddle%2Fpid1.jpg"
    );
    assert_eq!(comments["items"][0]["replies"][0]["author"], true);
    assert_eq!(comments["items"][0]["replies"][0]["likeCount"], 9);

    let (status, complete) =
        json_response(router.clone(), "/post/comments?mblogId=local-post-complete").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(complete["total"], 5);
    assert_eq!(complete["items"].as_array().unwrap().len(), 2);
    assert_eq!(complete["hasMore"], false);
    assert_eq!(complete["nextMaxId"], Value::Null);

    let (status, replies) = json_response(
        router.clone(),
        "/post/commentReplies?mblogId=local-post&rootCommentId=5375291369456401&maxId=12345&count=10",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(replies["total"], 2);
    assert_eq!(replies["hasMore"], false);
    assert_eq!(replies["nextMaxId"], Value::Null);
    assert_eq!(replies["items"][0]["id"], "5375332557262999");

    let (status, filtered_replies) = json_response(
        router.clone(),
        "/post/commentReplies?mblogId=local-post&rootCommentId=5375291369456401",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        filtered_replies["items"][0]["pics"]
            .as_array()
            .unwrap()
            .len(),
        0
    );
    assert_eq!(
        filtered_replies["items"][1]["pics"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(filtered_replies["items"][1]["pics"][0]["pid"], "own-pid");

    let post_form = |uri: &str, form: &'static str| {
        Request::post(uri)
            .header("Content-Type", "application/x-www-form-urlencoded")
            .body(Body::from(form))
            .unwrap()
    };
    let liked = router
        .clone()
        .oneshot(post_form(
            "/post/commentLike",
            "commentId=5375291369456401&liked=true",
        ))
        .await
        .unwrap();
    assert_eq!(liked.status(), StatusCode::NO_CONTENT);
    let cancelled = router
        .clone()
        .oneshot(post_form(
            "/post/commentLike",
            "commentId=5375332557262127&liked=false",
        ))
        .await
        .unwrap();
    assert_eq!(cancelled.status(), StatusCode::NO_CONTENT);
    assert_eq!(comment_like_writes.load(Ordering::SeqCst), 2);

    let (status, _) = json_response(router.clone(), "/post/comments?mblogId=missing").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) =
        json_response(router, "/post/comments?mblogId=local-post&maxId=invalid").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    server.abort();
}
