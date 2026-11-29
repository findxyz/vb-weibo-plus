use axum::{body::Body, http::Request};
use std::fs;
use tower::ServiceExt;
use weibo_plus::{AppState, Config, app};

#[tokio::test]
async fn serves_chat_and_post_from_the_same_origin() {
    let directory = tempfile::tempdir().unwrap();
    let frontend_dir = directory.path().join("frontend");
    for page in ["chat", "post"] {
        let page_dir = frontend_dir.join(page);
        fs::create_dir_all(&page_dir).unwrap();
        fs::write(
            page_dir.join("index.html"),
            format!("<title>{page}</title>"),
        )
        .unwrap();
    }
    let state = AppState::new(Config {
        database_path: directory.path().join("weibo.db"),
        cookie_file: directory.path().join(".weibo_cookie.txt"),
        frontend_dir,
        ..Config::default()
    })
    .await
    .unwrap();
    let router = app(state);
    for page in ["chat", "post"] {
        let response = router
            .clone()
            .oneshot(
                Request::get(format!("/{page}/index.html"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), 200);
        assert_eq!(response.headers()["content-type"], "text/html");
        let body = axum::body::to_bytes(response.into_body(), 1024)
            .await
            .unwrap();
        assert_eq!(body, format!("<title>{page}</title>"));
    }
}

#[tokio::test]
async fn reopens_an_existing_database_and_credential() {
    let directory = tempfile::tempdir().unwrap();
    let database_path = directory.path().join("weibo.db");
    let cookie_file = directory.path().join(".weibo_cookie.txt");
    let saved_credential = "SUBP=example-subp; ALF=123; SSOLoginState=456; SUB=example-sub";
    fs::write(&cookie_file, format!("  {saved_credential}\r\n")).unwrap();
    {
        let connection = rusqlite::Connection::open(&database_path).unwrap();
        connection
            .execute_batch(include_str!("../src/schema.sql"))
            .unwrap();
        connection
            .execute(
                "INSERT INTO bloggers (uid, screen_name) VALUES (17, '测试博主')",
                [],
            )
            .unwrap();
    }

    let state = AppState::new(Config {
        database_path: database_path.clone(),
        cookie_file: cookie_file.clone(),
        ..Config::default()
    })
    .await
    .unwrap();
    assert_eq!(state.credential.get().as_deref(), Some(saved_credential));
    let blogger = state
        .db
        .run(|connection| {
            connection.query_row(
                "SELECT screen_name FROM bloggers WHERE uid = 17",
                [],
                |row| row.get::<_, String>(0),
            )
        })
        .await
        .unwrap();
    assert_eq!(blogger, "测试博主");
    let replacement = "SUBP=replaced-subp; ALF=123; SSOLoginState=456; SUB=replaced-sub";
    state.credential.set(Some(replacement.to_owned())).unwrap();
    assert_eq!(fs::read_to_string(&cookie_file).unwrap(), replacement);

    let connection = rusqlite::Connection::open(database_path).unwrap();
    let journal_mode: String = connection
        .pragma_query_value(None, "journal_mode", |row| row.get(0))
        .unwrap();
    assert_eq!(journal_mode, "wal");
}

#[tokio::test]
async fn upgrades_legacy_groups_table_idempotently_and_matches_java_schema() {
    let directory = tempfile::tempdir().unwrap();
    let database_path = directory.path().join("legacy.db");
    let cookie_file = directory.path().join(".weibo_cookie.txt");
    {
        let connection = rusqlite::Connection::open(&database_path).unwrap();
        connection
            .execute_batch(
                "CREATE TABLE groups (
                    gid           BIGINT PRIMARY KEY,
                    name          VARCHAR NOT NULL DEFAULT '',
                    avatar        VARCHAR DEFAULT '',
                    member_count  INT DEFAULT 0,
                    max_member    INT DEFAULT 0,
                    owner_id      BIGINT DEFAULT 0,
                    admins        TEXT DEFAULT '[]',
                    summary       VARCHAR DEFAULT '',
                    group_type    INT DEFAULT 0,
                    min_mid       BIGINT DEFAULT 0,
                    max_mid       BIGINT DEFAULT 0,
                    created_at    BIGINT DEFAULT 0,
                    updated_at    BIGINT DEFAULT 0
                );
                INSERT INTO groups (gid, name, created_at, updated_at)
                VALUES (101, '历史老群', 1000, 2000);",
            )
            .unwrap();
    }

    let config = Config {
        database_path: database_path.clone(),
        cookie_file,
        ..Config::default()
    };
    let state = AppState::new(config.clone()).await.unwrap();
    drop(state);

    let state = AppState::new(config).await.unwrap();
    let (columns, auto_capture) = state
        .db
        .run(|connection| {
            let mut stmt = connection.prepare("PRAGMA table_info(groups)")?;
            let cols = stmt
                .query_map([], |row| row.get::<_, String>(1))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let flag: i64 = connection.query_row(
                "SELECT auto_capture FROM groups WHERE gid = 101",
                [],
                |row| row.get(0),
            )?;
            Ok((cols, flag))
        })
        .await
        .unwrap();
    assert!(columns.iter().any(|name| name == "auto_capture"));
    assert_eq!(auto_capture, 0);

    let java_db_path = directory.path().join("java-schema.db");
    {
        let connection = rusqlite::Connection::open(&java_db_path).unwrap();
        connection
            .execute_batch(include_str!("../../java/src/main/resources/schema.sql"))
            .unwrap();
        connection
            .execute(
                "INSERT INTO groups (gid, name, auto_capture, created_at, updated_at)
                 VALUES (202, 'Java 写入群', 1, 1000, 2000)",
                [],
            )
            .unwrap();
    }
    let java_state = AppState::new(Config {
        database_path: java_db_path,
        cookie_file: directory.path().join(".weibo_cookie_java.txt"),
        ..Config::default()
    })
    .await
    .unwrap();
    let router = app(java_state);
    let response = router
        .oneshot(Request::get("/chat/groups").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    let body = axum::body::to_bytes(response.into_body(), 32 * 1024)
        .await
        .unwrap();
    let groups: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(groups[0]["gid"], 202);
    assert_eq!(groups[0]["autoCapture"], true);
}

#[tokio::test]
async fn boots_cleanly_with_legacy_auto_sync_gids_property_file() {
    let directory = tempfile::tempdir().unwrap();
    fs::write(
        directory.path().join("weibo-plus.properties"),
        "server.port=18083\nweibo.database-path=legacy-config.db\nweibo.cookie-file=.legacy-cookie.txt\nweibo.chat.auto-sync-gids=4761715839862414,5046020575330655\n",
    )
    .unwrap();
    let mut config = Config::default();
    config.load_file(directory.path()).unwrap();
    assert_eq!(config.bind.port(), 18083);

    let state = AppState::new(config).await.unwrap();
    state
        .db
        .run(|connection| {
            connection.execute(
                "INSERT INTO groups (gid, name, created_at, updated_at)
                 VALUES (4761715839862414, '历史群', 1000, 2000)",
                [],
            )
        })
        .await
        .unwrap();
    let router = app(state);
    let response = router
        .oneshot(Request::get("/chat/groups").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    let body = axum::body::to_bytes(response.into_body(), 32 * 1024)
        .await
        .unwrap();
    let groups: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(groups[0]["gid"], 4761715839862414i64);
    assert_eq!(groups[0]["autoCapture"], false);
}
