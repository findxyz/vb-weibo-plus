use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::IntoResponse;
use axum::routing::get;
use axum::{Json, Router};
use serde_json::json;
use weibo_plus::credential::{StoredCookie, now_epoch_sec};
use weibo_plus::{AppState, Config, weibo};

#[tokio::test]
async fn cookie_refresh_recovers_expired_session_via_sso_sandbox_and_commits() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let origin_for_sso = origin.clone();

    let upstream = Router::new()
        .route(
            "/sso/login.php",
            get(move |headers: HeaderMap| {
                let target = format!("{origin_for_sso}/sso/crossdomain?ticket=ST-99");
                async move {
                    let cookie = headers
                        .get(header::COOKIE)
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    assert!(cookie.contains("ALC=alc_old"), "missing ALC: {cookie}");
                    let mut resp_headers = HeaderMap::new();
                    resp_headers.append(
                        header::SET_COOKIE,
                        HeaderValue::from_static(
                            "ALC=alc_new; Domain=login.sina.com.cn; Path=/; Max-Age=864000",
                        ),
                    );
                    (
                        StatusCode::OK,
                        resp_headers,
                        format!("<script>location.replace('{target}')</script>"),
                    )
                        .into_response()
                }
            }),
        )
        .route(
            "/sso/crossdomain",
            get(|| async {
                let mut resp_headers = HeaderMap::new();
                resp_headers.append(
                    header::SET_COOKIE,
                    HeaderValue::from_static(
                        "SUB=fresh_sub; Domain=.weibo.com; Path=/; Max-Age=604800",
                    ),
                );
                resp_headers.append(
                    header::SET_COOKIE,
                    HeaderValue::from_static(
                        "SUBP=fresh_subp; Domain=.weibo.com; Path=/; Max-Age=604800",
                    ),
                );
                (StatusCode::OK, resp_headers, "<html>ok</html>").into_response()
            }),
        )
        .route(
            "/webim/2/direct_messages/contacts.json",
            get(|headers: HeaderMap| async move {
                let cookie = headers
                    .get(header::COOKIE)
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("");
                if cookie.contains("SUB=fresh_sub") {
                    Json(json!({"totalNumber": 0, "contacts": []})).into_response()
                } else {
                    Json(json!({"error_code": 21301, "error": "relogin!"})).into_response()
                }
            }),
        );

    let server = tokio::spawn(async move { axum::serve(listener, upstream).await.unwrap() });

    let temp = tempfile::tempdir().unwrap();
    let cookie_path = temp.path().join(".weibo_cookie.txt");
    let state = AppState::new(Config {
        database_path: temp.path().join("refresh.db"),
        cookie_file: cookie_path.clone(),
        weibo_origin: Some(origin),
        ..Config::default()
    })
    .await
    .unwrap();

    let future = now_epoch_sec() + 12 * 3600;
    state
        .credential
        .set_cookies(vec![
            StoredCookie::new("SUB", "stale_sub", ".weibo.com", "/", future),
            StoredCookie::new("ALC", "alc_old", "login.sina.com.cn", "/", future),
            StoredCookie::new("SUBP", "sina_subp", ".sina.com.cn", "/", future),
        ])
        .unwrap();

    assert_eq!(state.credential.get().as_deref(), Some("SUB=stale_sub"));
    assert!(state.credential.should_proactively_renew_sso());

    let list = weibo::group_list(&state).await.unwrap();
    assert_eq!(list.total_number, 0);

    let updated = state.credential.get().unwrap();
    assert!(updated.contains("SUB=fresh_sub"));
    assert!(updated.contains("SUBP=fresh_subp"));
    assert!(!updated.contains("alc_new"));

    let reloaded = weibo_plus::Credential::load(&cookie_path);
    assert!(reloaded.get().unwrap().contains("SUB=fresh_sub"));
    assert!(
        reloaded
            .snapshot_jar()
            .cookie_header_for("login.sina.com.cn", "/", now_epoch_sec())
            .contains("ALC=alc_new")
    );

    server.abort();
}

#[tokio::test]
async fn cookie_refresh_recovers_when_weibo_sub_expired_locally_but_alc_is_valid() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let origin_for_sso = origin.clone();

    let upstream = Router::new()
        .route(
            "/sso/login.php",
            get(move || {
                let target = format!("{origin_for_sso}/sso/crossdomain?ticket=ST-100");
                async move {
                    (
                        StatusCode::OK,
                        format!("<script>location.replace('{target}')</script>"),
                    )
                        .into_response()
                }
            }),
        )
        .route(
            "/sso/crossdomain",
            get(|| async {
                let mut resp_headers = HeaderMap::new();
                resp_headers.append(
                    header::SET_COOKIE,
                    HeaderValue::from_static(
                        "SUB=reborn_sub; Domain=.weibo.com; Path=/; Max-Age=604800; Expires=Thu, 01 Jan 1970 00:00:00 GMT",
                    ),
                );
                resp_headers.append(
                    header::SET_COOKIE,
                    HeaderValue::from_static(
                        "ALC=forged; Domain=login.sina.com.cn; Path=/; Max-Age=604800",
                    ),
                );
                (StatusCode::OK, resp_headers, "<html>ok</html>").into_response()
            }),
        )
        .route(
            "/webim/2/direct_messages/contacts.json",
            get(|headers: HeaderMap| async move {
                let cookie = headers
                    .get(header::COOKIE)
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("");
                if cookie.contains("SUB=reborn_sub") {
                    Json(json!({"totalNumber": 0, "contacts": []})).into_response()
                } else {
                    Json(json!({"error_code": 21301, "error": "relogin!"})).into_response()
                }
            }),
        );

    let server = tokio::spawn(async move { axum::serve(listener, upstream).await.unwrap() });

    let temp = tempfile::tempdir().unwrap();
    let state = AppState::new(Config {
        database_path: temp.path().join("expired-sub.db"),
        cookie_file: temp.path().join(".weibo_cookie.txt"),
        weibo_origin: Some(origin),
        ..Config::default()
    })
    .await
    .unwrap();

    let now = now_epoch_sec();
    state
        .credential
        .set_cookies(vec![
            StoredCookie::new("SUB", "dead_sub", ".weibo.com", "/", now - 60),
            StoredCookie::new("ALC", "alc_valid", "login.sina.com.cn", "/", now + 86400),
        ])
        .unwrap();

    assert!(state.credential.get().is_none());
    assert!(state.credential.has_sso_cookies());

    let list = weibo::group_list(&state).await.unwrap();
    assert_eq!(list.total_number, 0);
    assert_eq!(state.credential.get().as_deref(), Some("SUB=reborn_sub"));
    assert_eq!(
        state
            .credential
            .snapshot_jar()
            .cookie_header_for("login.sina.com.cn", "/", now),
        "ALC=alc_valid"
    );

    server.abort();
}
