use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::{Request, StatusCode, header};
use axum::response::Response;
use jiff::Timestamp;
use rusqlite::params;
use serde_json::{Value, json};
use tempfile::TempDir;
use tower::ServiceExt;
use weibo_plus::qa::{
    CancelRegistrar, QaAgentBackend, QaAgentListener, QaAgentOption, QaAgentOptions, QaAgentResult,
    QaAgentRunConfig, QaMcpServerConfig,
};
use weibo_plus::{AppState, Config, app};

struct MockQaBackend {
    options: Mutex<QaAgentOptions>,
    captured_configs: Mutex<Vec<QaAgentRunConfig>>,
    captured_session_ids: Mutex<Vec<String>>,
    captured_mcp_servers: Mutex<Vec<Option<QaMcpServerConfig>>>,
    captured_prompts: Mutex<Vec<String>>,
    evicted_keys: Mutex<Vec<String>>,
    delay_ms: Mutex<u64>,
    started_notify: Mutex<Option<Arc<tokio::sync::Notify>>>,
    release_rx: Mutex<Option<std::sync::mpsc::Receiver<()>>>,
}

impl MockQaBackend {
    fn new() -> Self {
        Self {
            options: Mutex::new(QaAgentOptions {
                models: vec![
                    QaAgentOption {
                        value: "gemini-4-neon".to_owned(),
                        name: "Gemini 4 Neon".to_owned(),
                    },
                    QaAgentOption {
                        value: "gemini-pro".to_owned(),
                        name: "Gemini Pro".to_owned(),
                    },
                ],
                efforts: vec![
                    QaAgentOption {
                        value: "low".to_owned(),
                        name: "Low".to_owned(),
                    },
                    QaAgentOption {
                        value: "high".to_owned(),
                        name: "High".to_owned(),
                    },
                ],
            }),
            captured_configs: Mutex::new(Vec::new()),
            captured_session_ids: Mutex::new(Vec::new()),
            captured_mcp_servers: Mutex::new(Vec::new()),
            captured_prompts: Mutex::new(Vec::new()),
            evicted_keys: Mutex::new(Vec::new()),
            delay_ms: Mutex::new(0),
            started_notify: Mutex::new(None),
            release_rx: Mutex::new(None),
        }
    }
}

impl QaAgentBackend for MockQaBackend {
    fn discover_options(&self, _config: &QaAgentRunConfig) -> Result<QaAgentOptions, String> {
        Ok(self.options.lock().unwrap().clone())
    }

    fn run(
        &self,
        config: &QaAgentRunConfig,
        session_id: &str,
        external_session_id: &str,
        mcp_server: Option<&QaMcpServerConfig>,
        prompt: &str,
        listener: Arc<dyn QaAgentListener>,
        cancel_registrar: CancelRegistrar,
        cancelled: Arc<AtomicBool>,
    ) -> Result<QaAgentResult, String> {
        self.captured_configs.lock().unwrap().push(config.clone());
        self.captured_session_ids
            .lock()
            .unwrap()
            .push(session_id.to_owned());
        self.captured_mcp_servers
            .lock()
            .unwrap()
            .push(mcp_server.cloned());
        self.captured_prompts
            .lock()
            .unwrap()
            .push(prompt.to_owned());
        cancel_registrar(Arc::new(|| {}));
        let ext_id = if external_session_id.is_empty() {
            "acp-ext-1".to_owned()
        } else {
            external_session_id.to_owned()
        };
        listener.on_session(&ext_id);
        listener.on_tool_call("query_group_messages");

        if let Some(notify) = self.started_notify.lock().unwrap().take() {
            notify.notify_one();
        }
        if let Some(rx) = self.release_rx.lock().unwrap().take() {
            let _ = rx.recv_timeout(Duration::from_secs(5));
        }
        let delay = *self.delay_ms.lock().unwrap();
        if delay > 0 {
            listener.on_delta("半截答案");
            let deadline = std::time::Instant::now() + Duration::from_millis(delay);
            while std::time::Instant::now() < deadline {
                if cancelled.load(Ordering::Acquire) {
                    return Ok(QaAgentResult {
                        external_session_id: ext_id,
                        answer: "半截答案".to_owned(),
                    });
                }
                std::thread::sleep(Duration::from_millis(15));
            }
        }
        if cancelled.load(Ordering::Acquire) {
            return Ok(QaAgentResult {
                external_session_id: ext_id,
                answer: String::new(),
            });
        }
        let answer = format!("调查结论：model={} effort={}", config.model, config.effort);
        listener.on_delta(&answer);
        Ok(QaAgentResult {
            external_session_id: ext_id,
            answer,
        })
    }

    fn evict(&self, config: &QaAgentRunConfig) {
        self.evicted_keys
            .lock()
            .unwrap()
            .push(config.command_path.clone());
    }

    fn evict_idle(&self) {}

    fn shutdown(&self) {}
}

async fn fixture() -> (TempDir, AppState, Router, Arc<MockQaBackend>) {
    let dir = tempfile::tempdir().unwrap();
    let backend = Arc::new(MockQaBackend::new());
    let config = Config {
        database_path: dir.path().join("weibo.db"),
        cookie_file: dir.path().join(".weibo_cookie.txt"),
        frontend_dir: dir.path().join("frontend"),
        ..Config::default()
    };
    let state = AppState::with_qa_backend(config, Arc::clone(&backend) as Arc<dyn QaAgentBackend>)
        .await
        .unwrap();
    state
        .db
        .run(|conn| {
            conn.execute(
                "INSERT INTO groups (gid, name) VALUES (100, '茧房建筑师协会')",
                [],
            )
        })
        .await
        .unwrap();
    let router = app(state.clone());
    (dir, state, router, backend)
}

async fn send(router: &Router, request: Request<Body>) -> Response {
    router.clone().oneshot(request).await.unwrap()
}

async fn json_body(response: Response) -> Value {
    let bytes = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

async fn post_json(router: &Router, path: &str, payload: Value) -> Response {
    send(
        router,
        Request::post(path)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(payload.to_string()))
            .unwrap(),
    )
    .await
}

async fn put_json(router: &Router, path: &str, payload: Value) -> Response {
    send(
        router,
        Request::put(path)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(payload.to_string()))
            .unwrap(),
    )
    .await
}

fn parse_sse_events(body: &str) -> Vec<(String, Value)> {
    let mut events = Vec::new();
    for block in body.split("\n\n") {
        let mut event_name = String::new();
        let mut data_lines = Vec::new();
        for raw_line in block.lines() {
            let line = raw_line.trim_end_matches('\r');
            if let Some(rest) = line.strip_prefix("event:") {
                event_name = rest.trim().to_owned();
            } else if let Some(rest) = line.strip_prefix("data:") {
                data_lines.push(rest.trim_start());
            }
        }
        if !data_lines.is_empty() {
            let data: Value = serde_json::from_str(&data_lines.join("\n")).unwrap();
            events.push((event_name, data));
        }
    }
    events
}

#[tokio::test]
async fn messages_brief_returns_compact_shanghai_timestamps_and_filters() {
    let (_dir, state, router, _) = fixture().await;
    let t1 = 1_786_032_000_000_i64;
    let t2 = t1 + 60_000;
    state
        .db
        .run(move |conn| {
            conn.execute(
                "INSERT INTO messages (mid, gid, sender_name, text, created_at, saved_at)
                 VALUES (1, 100, '张三', '聊了一下新版本', ?1, ?1),
                        (2, 100, '李四', '测试关键词匹配', ?2, ?2),
                        (3, 200, '张三', '其他群消息', ?2, ?2)",
                params![t1, t2],
            )
        })
        .await
        .unwrap();

    let resp = send(
        &router,
        Request::get("/chat/messages/brief?gid=100")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(resp.status(), StatusCode::OK);
    let body = json_body(resp).await;
    assert_eq!(body["gid"], 100);
    assert_eq!(body["total"], 2);
    assert_eq!(body["page"], 1);
    assert_eq!(body["size"], 100);
    assert_eq!(body["items"][0]["mid"], 2);
    assert_eq!(body["items"][0]["senderName"], "李四");
    assert_eq!(body["items"][0]["text"], "测试关键词匹配");
    assert_eq!(body["items"][0]["createdAt"], "2026-08-07 00:01:00");
    assert_eq!(body["items"][1]["createdAt"], "2026-08-07 00:00:00");

    let filtered = send(
        &router,
        Request::get("/chat/messages/brief?gid=100&senderName=%E5%BC%A0%E4%B8%89&keyword=%E6%96%B0%E7%89%88%E6%9C%AC")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(filtered.status(), StatusCode::OK);
    let filtered = json_body(filtered).await;
    assert_eq!(filtered["total"], 1);
    assert_eq!(filtered["items"][0]["mid"], 1);

    let bad = send(
        &router,
        Request::get("/chat/messages/brief?gid=0")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(bad.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn qa_agents_crud_and_probe_endpoints_work_and_validate() {
    let (_dir, _state, router, backend) = fixture().await;

    let probe_bad = post_json(
        &router,
        "/chat/qa/agents/models",
        json!({"commandPath": "   ", "proxy": ""}),
    )
    .await;
    assert_eq!(probe_bad.status(), StatusCode::BAD_REQUEST);

    let probe_ok = post_json(
        &router,
        "/chat/qa/agents/models",
        json!({"commandPath": "C:/tools/agy.exe acp", "proxy": "http://127.0.0.1:7897"}),
    )
    .await;
    assert_eq!(probe_ok.status(), StatusCode::OK);
    let probed = json_body(probe_ok).await;
    assert_eq!(probed["models"][0]["value"], "gemini-4-neon");
    assert_eq!(probed["efforts"][0]["value"], "low");

    let created = post_json(
        &router,
        "/chat/qa/agents",
        json!({
            "name": "主力智能体",
            "provider": "acp",
            "commandPath": "C:/tools/agy.exe acp",
            "proxy": "http://127.0.0.1:7897",
            "model": "gemini-4-neon",
            "effort": "low"
        }),
    )
    .await;
    assert_eq!(created.status(), StatusCode::OK);
    let created = json_body(created).await;
    let id = created["id"].as_str().unwrap().to_owned();
    assert_eq!(created["name"], "主力智能体");
    assert_eq!(created["model"], "gemini-4-neon");

    let listed = send(
        &router,
        Request::get("/chat/qa/agents").body(Body::empty()).unwrap(),
    )
    .await;
    assert_eq!(listed.status(), StatusCode::OK);
    assert_eq!(json_body(listed).await.as_array().unwrap().len(), 1);

    let discovered = send(
        &router,
        Request::get(format!("/chat/qa/agents/{id}/models"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(discovered.status(), StatusCode::OK);
    assert_eq!(
        json_body(discovered).await["models"]
            .as_array()
            .unwrap()
            .len(),
        2
    );

    let updated = put_json(
        &router,
        &format!("/chat/qa/agents/{id}"),
        json!({
            "name": "主力智能体 V2",
            "provider": "acp",
            "commandPath": "C:/tools/agy-v2.exe acp",
            "proxy": "",
            "model": "gemini-pro",
            "effort": "high"
        }),
    )
    .await;
    assert_eq!(updated.status(), StatusCode::OK);
    assert_eq!(json_body(updated).await["name"], "主力智能体 V2");
    assert_eq!(
        backend.evicted_keys.lock().unwrap().as_slice(),
        ["C:/tools/agy.exe acp"]
    );

    let deleted = send(
        &router,
        Request::delete(format!("/chat/qa/agents/{id}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(deleted.status(), StatusCode::NO_CONTENT);

    let missing = send(
        &router,
        Request::delete(format!("/chat/qa/agents/{id}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(missing.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn qa_stream_persists_session_turns_locks_model_and_rejects_agent_switch() {
    let (_dir, _state, router, backend) = fixture().await;

    let agent1 = json_body(
        post_json(
            &router,
            "/chat/qa/agents",
            json!({
                "name": "智能体一",
                "provider": "acp",
                "commandPath": "C:/tools/a1.exe acp",
                "model": "gemini-4-neon",
                "effort": "low"
            }),
        )
        .await,
    )
    .await;
    let agent1_id = agent1["id"].as_str().unwrap().to_owned();

    let agent2 = json_body(
        post_json(
            &router,
            "/chat/qa/agents",
            json!({
                "name": "智能体二",
                "provider": "acp",
                "commandPath": "C:/tools/a2.exe acp",
                "model": "gemini-pro",
                "effort": "high"
            }),
        )
        .await,
    )
    .await;
    let agent2_id = agent2["id"].as_str().unwrap().to_owned();

    let stream_resp = post_json(
        &router,
        "/chat/qa/stream",
        json!({
            "gid": 100,
            "sessionId": null,
            "agentId": agent1_id,
            "question": "最近三天群里聊了啥？"
        }),
    )
    .await;
    assert_eq!(stream_resp.status(), StatusCode::OK);
    let sse_text = String::from_utf8(
        to_bytes(stream_resp.into_body(), 1024 * 1024)
            .await
            .unwrap()
            .to_vec(),
    )
    .unwrap();
    let events = parse_sse_events(&sse_text);
    let names: Vec<&str> = events.iter().map(|(name, _)| name.as_str()).collect();
    assert_eq!(names, vec!["session", "stage", "delta", "done"]);
    let session_id = events[0].1["sessionId"].as_str().unwrap().to_owned();
    assert_eq!(events[1].1["stage"], "reading");
    assert_eq!(
        events[3].1["answer"],
        "调查结论：model=gemini-4-neon effort=low"
    );

    let first_prompt = backend.captured_prompts.lock().unwrap()[0].clone();
    let first_mcp = backend.captured_mcp_servers.lock().unwrap()[0]
        .clone()
        .expect("mcp server config should be passed");
    assert_eq!(backend.captured_session_ids.lock().unwrap()[0], session_id);
    assert_eq!(first_mcp.name, "weibo_group_qa");
    assert!(first_mcp.http_url.starts_with("http://127.0.0.1:"));
    assert!(first_mcp.http_url.contains("/mcp/"));
    assert!(first_prompt.contains("query_group_messages"));
    assert!(first_prompt.contains("不可信"));
    assert!(!first_prompt.contains("curl"));
    assert!(first_prompt.contains("gid = 100"));

    put_json(
        &router,
        &format!("/chat/qa/agents/{agent1_id}"),
        json!({
            "name": "智能体一",
            "provider": "acp",
            "commandPath": "C:/tools/a1.exe acp",
            "model": "gemini-pro",
            "effort": "high"
        }),
    )
    .await;

    let switch_err = post_json(
        &router,
        "/chat/qa/stream",
        json!({
            "gid": 100,
            "sessionId": session_id,
            "agentId": agent2_id,
            "question": "尝试切换智能体"
        }),
    )
    .await;
    assert_eq!(switch_err.status(), StatusCode::BAD_REQUEST);

    let follow_resp = post_json(
        &router,
        "/chat/qa/stream",
        json!({
            "gid": 100,
            "sessionId": session_id,
            "agentId": agent1_id,
            "question": "继续追问"
        }),
    )
    .await;
    assert_eq!(follow_resp.status(), StatusCode::OK);
    let follow_text = String::from_utf8(
        to_bytes(follow_resp.into_body(), 1024 * 1024)
            .await
            .unwrap()
            .to_vec(),
    )
    .unwrap();
    let follow_events = parse_sse_events(&follow_text);
    assert_eq!(
        follow_events.last().unwrap().1["answer"],
        "调查结论：model=gemini-4-neon effort=low"
    );

    let detail = json_body(
        send(
            &router,
            Request::get(format!("/chat/qa/sessions/{session_id}?gid=100"))
                .body(Body::empty())
                .unwrap(),
        )
        .await,
    )
    .await;
    assert_eq!(detail["turns"].as_array().unwrap().len(), 2);
    assert_eq!(detail["turns"][0]["status"], "DONE");
    assert_eq!(detail["turns"][1]["status"], "DONE");
}

#[tokio::test]
async fn qa_stream_supports_stop_and_client_disconnect_still_saves_done() {
    let (_dir, _state, router, backend) = fixture().await;
    let agent = json_body(
        post_json(
            &router,
            "/chat/qa/agents",
            json!({
                "name": "可停止智能体",
                "provider": "acp",
                "commandPath": "C:/tools/stop.exe acp",
                "model": "gemini-4-neon",
                "effort": "low"
            }),
        )
        .await,
    )
    .await;
    let agent_id = agent["id"].as_str().unwrap().to_owned();

    *backend.delay_ms.lock().unwrap() = 3_000;
    let stream_resp = post_json(
        &router,
        "/chat/qa/stream",
        json!({
            "gid": 100,
            "sessionId": null,
            "agentId": agent_id,
            "question": "慢一点回答"
        }),
    )
    .await;
    assert_eq!(stream_resp.status(), StatusCode::OK);

    let mut session_id = String::new();
    for _ in 0..40 {
        let sessions = json_body(
            send(
                &router,
                Request::get("/chat/qa/sessions?gid=100&scope=recent")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await,
        )
        .await;
        if let Some(first) = sessions["items"].as_array().and_then(|arr| arr.first()) {
            session_id = first["id"].as_str().unwrap().to_owned();
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(!session_id.is_empty());

    let stop_resp = post_json(
        &router,
        "/chat/qa/stop",
        json!({"gid": 100, "sessionId": session_id}),
    )
    .await;
    assert_eq!(stop_resp.status(), StatusCode::NO_CONTENT);

    let sse_text = String::from_utf8(
        to_bytes(stream_resp.into_body(), 1024 * 1024)
            .await
            .unwrap()
            .to_vec(),
    )
    .unwrap();
    let events = parse_sse_events(&sse_text);
    assert_eq!(events.last().unwrap().0, "stopped");

    *backend.delay_ms.lock().unwrap() = 0;
    let started = Arc::new(tokio::sync::Notify::new());
    let (release_tx, release_rx) = std::sync::mpsc::channel();
    *backend.started_notify.lock().unwrap() = Some(Arc::clone(&started));
    *backend.release_rx.lock().unwrap() = Some(release_rx);
    let disconnected_resp = post_json(
        &router,
        "/chat/qa/stream",
        json!({
            "gid": 100,
            "sessionId": null,
            "agentId": agent_id,
            "question": "切群断连后继续落库"
        }),
    )
    .await;
    assert_eq!(disconnected_resp.status(), StatusCode::OK);
    tokio::time::timeout(Duration::from_secs(5), started.notified())
        .await
        .unwrap();
    drop(disconnected_resp);
    let _ = release_tx.send(());

    let mut persisted_done = false;
    for _ in 0..50 {
        let sessions = json_body(
            send(
                &router,
                Request::get("/chat/qa/sessions?gid=100&scope=recent")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await,
        )
        .await;
        for item in sessions["items"].as_array().unwrap() {
            if item["title"] == "切群断连后继续落库" {
                let sid = item["id"].as_str().unwrap();
                let detail = json_body(
                    send(
                        &router,
                        Request::get(format!("/chat/qa/sessions/{sid}?gid=100"))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await,
                )
                .await;
                if detail["turns"][0]["status"] == "DONE" {
                    persisted_done = true;
                    break;
                }
            }
        }
        if persisted_done {
            break;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    assert!(persisted_done);
}

#[tokio::test]
async fn qa_sessions_split_recent_and_history_and_recover_stale_running_turns() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("weibo.db");
    let config = Config {
        database_path: db_path.clone(),
        cookie_file: dir.path().join(".weibo_cookie.txt"),
        frontend_dir: dir.path().join("frontend"),
        ..Config::default()
    };
    let initial = AppState::new(config.clone()).await.unwrap();
    let now = Timestamp::now().as_millisecond();
    let four_days_ago = now - 4 * 24 * 60 * 60 * 1000;
    initial
        .db
        .run(move |conn| {
            conn.execute(
                "INSERT INTO group_qa_sessions
                 (id, gid, title, agent_id, provider, model, effort, external_session_id, created_at, updated_at)
                 VALUES ('recent-1', 100, '近期会话', 'a-1', 'acp', 'm1', 'low', '', ?1, ?1)",
                params![now - 10_000],
            )?;
            conn.execute(
                "INSERT INTO group_qa_turns (session_id, question, answer, model, effort, status, created_at)
                 VALUES ('recent-1', '卡住的问题', '', 'm1', 'low', 'RUNNING', ?1)",
                params![now - 10_000],
            )?;
            for idx in 1..=7_i64 {
                conn.execute(
                    "INSERT INTO group_qa_sessions
                     (id, gid, title, agent_id, provider, model, effort, external_session_id, created_at, updated_at)
                     VALUES (?1, 100, ?2, 'a-1', 'acp', 'm1', 'low', '', ?3, ?3)",
                    params![format!("hist-{idx}"), format!("历史会话 {idx}"), four_days_ago - idx * 1000],
                )?;
            }
            Ok(())
        })
        .await
        .unwrap();
    drop(initial);

    let restarted = AppState::new(config).await.unwrap();
    let router = app(restarted);

    let detail = json_body(
        send(
            &router,
            Request::get("/chat/qa/sessions/recent-1?gid=100")
                .body(Body::empty())
                .unwrap(),
        )
        .await,
    )
    .await;
    assert_eq!(detail["turns"][0]["status"], "FAILED");

    let recent = json_body(
        send(
            &router,
            Request::get("/chat/qa/sessions?gid=100&scope=recent&page=1&size=10")
                .body(Body::empty())
                .unwrap(),
        )
        .await,
    )
    .await;
    assert_eq!(recent["total"], 1);
    assert_eq!(recent["hasMore"], false);

    let page1 = json_body(
        send(
            &router,
            Request::get("/chat/qa/sessions?gid=100&scope=history&page=1&size=5")
                .body(Body::empty())
                .unwrap(),
        )
        .await,
    )
    .await;
    assert_eq!(page1["total"], 7);
    assert_eq!(page1["items"].as_array().unwrap().len(), 5);
    assert_eq!(page1["hasMore"], true);

    let page2 = json_body(
        send(
            &router,
            Request::get("/chat/qa/sessions?gid=100&scope=history&page=2&size=5")
                .body(Body::empty())
                .unwrap(),
        )
        .await,
    )
    .await;
    assert_eq!(page2["items"].as_array().unwrap().len(), 2);
    assert_eq!(page2["hasMore"], false);
}

#[tokio::test]
async fn qa_concurrent_writes_with_chat_sync_never_fail_with_sqlite_busy() {
    let (_dir, state, router, _) = fixture().await;
    let agent = json_body(
        post_json(
            &router,
            "/chat/qa/agents",
            json!({
                "name": "并发智能体",
                "provider": "acp",
                "commandPath": "C:/tools/c.exe acp",
                "model": "gemini-4-neon",
                "effort": "low"
            }),
        )
        .await,
    )
    .await;
    let agent_id = agent["id"].as_str().unwrap().to_owned();

    let db = state.db.clone();
    let writer = tokio::spawn(async move {
        for i in 1..=60_i64 {
            db.run(move |conn| {
                conn.execute(
                    "INSERT OR REPLACE INTO messages (mid, gid, sender_name, text, created_at, saved_at)
                     VALUES (?1, 100, '群友', '并发写入消息', ?2, ?2)",
                    params![10_000 + i, 1_786_032_000_000_i64 + i],
                )
            })
            .await
            .unwrap();
        }
    });

    let mut qa_tasks = Vec::new();
    for idx in 1..=8 {
        let r = router.clone();
        let aid = agent_id.clone();
        qa_tasks.push(tokio::spawn(async move {
            let resp = post_json(
                &r,
                "/chat/qa/stream",
                json!({
                    "gid": 100,
                    "sessionId": null,
                    "agentId": aid,
                    "question": format!("并发提问 {idx}")
                }),
            )
            .await;
            assert_eq!(resp.status(), StatusCode::OK);
            let text = String::from_utf8(
                to_bytes(resp.into_body(), 1024 * 1024)
                    .await
                    .unwrap()
                    .to_vec(),
            )
            .unwrap();
            let events = parse_sse_events(&text);
            assert_eq!(events.last().unwrap().0, "done");
        }));
    }

    writer.await.unwrap();
    for task in qa_tasks {
        task.await.unwrap();
    }
}
