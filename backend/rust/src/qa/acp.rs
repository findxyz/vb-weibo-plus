use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::{Value, json};

use super::hidden_process::{HiddenProcess, HiddenProcessLauncher};

pub(crate) const LOOPBACK_NO_PROXY: &str = "localhost,127.0.0.1,::1";
const HANDSHAKE_TIMEOUT_SECS: u64 = 60;
const SESSION_TIMEOUT_SECS: u64 = 60;
const DEFAULT_TURN_TIMEOUT_SECS: u64 = 1800;
const MAX_STDERR_CHARS: usize = 8192;
const ERROR_DETAIL_LIMIT: usize = 400;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct QaMcpServerConfig {
    pub name: String,
    pub http_url: String,
    pub stdio_command: String,
    pub stdio_args: Vec<String>,
}

#[derive(Clone, Debug)]
pub struct QaAgentRunConfig {
    pub agent_id: String,
    pub provider: String,
    pub command_path: String,
    pub proxy: String,
    pub model: String,
    pub effort: String,
    pub timeout_seconds: u64,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct QaAgentOption {
    pub value: String,
    pub name: String,
}

#[derive(Clone, Debug, Default, Serialize, PartialEq, Eq)]
pub struct QaAgentOptions {
    pub models: Vec<QaAgentOption>,
    pub efforts: Vec<QaAgentOption>,
}

#[derive(Clone, Debug)]
pub struct QaAgentResult {
    pub external_session_id: String,
    pub answer: String,
}

pub trait QaAgentListener: Send + Sync {
    fn on_session(&self, external_session_id: &str);
    fn on_tool_call(&self, tool_name: &str);
    fn on_delta(&self, chunk: &str);
}

pub type CancelAction = Arc<dyn Fn() + Send + Sync>;
pub type CancelRegistrar = Box<dyn FnOnce(CancelAction) + Send>;

pub trait QaAgentBackend: Send + Sync {
    fn discover_options(&self, config: &QaAgentRunConfig) -> Result<QaAgentOptions, String>;

    #[allow(clippy::too_many_arguments)]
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
    ) -> Result<QaAgentResult, String>;

    fn evict(&self, config: &QaAgentRunConfig);
    fn evict_idle(&self);
    fn shutdown(&self);
}

pub struct AcpAgentClient {
    launcher: Arc<HiddenProcessLauncher>,
    working_directory: PathBuf,
    idle_timeout_millis: u64,
    connections: Mutex<HashMap<String, Arc<AcpConnection>>>,
    connection_locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
}

impl AcpAgentClient {
    pub fn new(idle_timeout: Duration) -> Self {
        let workspace = std::env::temp_dir().join("weibo-plus-qa-workspace");
        Self::with_workspace(workspace, idle_timeout)
    }

    pub fn with_workspace(working_directory: PathBuf, idle_timeout: Duration) -> Self {
        let idle_timeout_millis = idle_timeout.as_millis().max(30_000) as u64;
        Self {
            launcher: Arc::new(HiddenProcessLauncher::new()),
            working_directory,
            idle_timeout_millis,
            connections: Mutex::new(HashMap::new()),
            connection_locks: Mutex::new(HashMap::new()),
        }
    }

    #[cfg(test)]
    pub(crate) fn active_connection_count(&self) -> usize {
        self.connections
            .lock()
            .map(|guard| guard.len())
            .unwrap_or(0)
    }

    fn acquire_connection(&self, config: &QaAgentRunConfig) -> Result<Arc<AcpConnection>, String> {
        let key = connection_key(config);
        if let Ok(guard) = self.connections.lock()
            && let Some(existing) = guard.get(&key)
            && existing.is_alive()
        {
            existing.touch();
            return Ok(Arc::clone(existing));
        }

        let lock = {
            let mut locks = self
                .connection_locks
                .lock()
                .map_err(|_| "获取连接锁失败。".to_owned())?;
            Arc::clone(
                locks
                    .entry(key.clone())
                    .or_insert_with(|| Arc::new(Mutex::new(()))),
            )
        };
        let _guard = lock.lock().map_err(|_| "获取连接锁失败。".to_owned())?;

        let stale = {
            let mut map = self
                .connections
                .lock()
                .map_err(|_| "获取连接表失败。".to_owned())?;
            if let Some(current) = map.get(&key) {
                if current.is_alive() {
                    current.touch();
                    return Ok(Arc::clone(current));
                }
                map.remove(&key)
            } else {
                None
            }
        };
        if let Some(old) = stale {
            old.close();
        }

        let started = self.start_connection(config)?;
        if let Ok(mut map) = self.connections.lock() {
            map.insert(key, Arc::clone(&started));
        }
        Ok(started)
    }

    fn start_connection(&self, config: &QaAgentRunConfig) -> Result<Arc<AcpConnection>, String> {
        let command = parse_command_line(&config.command_path);
        let env = build_proxy_environment(&config.proxy);
        AcpConnection::start(
            Arc::clone(&self.launcher),
            &command,
            &self.working_directory,
            &env,
        )
    }
}

impl Drop for AcpAgentClient {
    fn drop(&mut self) {
        self.shutdown();
    }
}

impl QaAgentBackend for AcpAgentClient {
    fn discover_options(&self, config: &QaAgentRunConfig) -> Result<QaAgentOptions, String> {
        let connection = self.acquire_connection(config)?;
        connection.discover_options()
    }

    #[allow(clippy::too_many_arguments)]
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
        let connection = self.acquire_connection(config)?;
        let result = connection.run_turn(
            session_id,
            external_session_id,
            mcp_server,
            &config.model,
            &config.effort,
            prompt,
            config.timeout_seconds,
            listener,
            cancel_registrar,
            cancelled,
        );
        if result.is_err() && !connection.is_alive() {
            let key = connection_key(config);
            if let Ok(mut map) = self.connections.lock()
                && map
                    .get(&key)
                    .is_some_and(|item| Arc::ptr_eq(item, &connection))
            {
                map.remove(&key);
            }
            connection.close();
        }
        result
    }

    fn evict(&self, config: &QaAgentRunConfig) {
        let key = connection_key(config);
        let removed = self
            .connections
            .lock()
            .ok()
            .and_then(|mut map| map.remove(&key));
        if let Some(existing) = removed {
            existing.close();
        }
    }

    fn evict_idle(&self) {
        let now = now_millis();
        let to_close: Vec<Arc<AcpConnection>> = {
            let Ok(mut map) = self.connections.lock() else {
                return;
            };
            let mut expired = Vec::new();
            let keys: Vec<String> = map
                .iter()
                .filter_map(|(key, conn)| {
                    let idle_expired = !conn.has_active_turns()
                        && now.saturating_sub(conn.last_used_millis()) >= self.idle_timeout_millis;
                    if !conn.is_alive() || idle_expired {
                        Some(key.clone())
                    } else {
                        None
                    }
                })
                .collect();
            for key in keys {
                if let Some(conn) = map.remove(&key) {
                    expired.push(conn);
                }
            }
            expired
        };
        for conn in to_close {
            conn.close();
        }
    }

    fn shutdown(&self) {
        let active: Vec<Arc<AcpConnection>> = {
            let Ok(mut map) = self.connections.lock() else {
                return;
            };
            map.drain().map(|(_, conn)| conn).collect()
        };
        for conn in active {
            conn.close();
        }
    }
}

fn connection_key(config: &QaAgentRunConfig) -> String {
    format!("{}|{}", config.command_path.trim(), config.proxy.trim())
}

pub(crate) fn build_proxy_environment(proxy_value: &str) -> HashMap<String, String> {
    let mut env = HashMap::new();
    let proxy = proxy_value.trim();
    if proxy.is_empty() {
        return env;
    }
    env.insert("HTTP_PROXY".to_owned(), proxy.to_owned());
    env.insert("HTTPS_PROXY".to_owned(), proxy.to_owned());
    env.insert("ALL_PROXY".to_owned(), proxy.to_owned());
    env.insert("http_proxy".to_owned(), proxy.to_owned());
    env.insert("https_proxy".to_owned(), proxy.to_owned());
    env.insert("all_proxy".to_owned(), proxy.to_owned());
    let merged = merge_no_proxy(
        std::env::var("NO_PROXY").ok().as_deref(),
        std::env::var("no_proxy").ok().as_deref(),
    );
    env.insert("NO_PROXY".to_owned(), merged.clone());
    env.insert("no_proxy".to_owned(), merged);
    env
}

pub(crate) fn merge_no_proxy(upper: Option<&str>, lower: Option<&str>) -> String {
    let mut parts = Vec::new();
    for raw in [upper, lower, Some(LOOPBACK_NO_PROXY)]
        .into_iter()
        .flatten()
    {
        for token in raw.split(',') {
            let trimmed = token.trim();
            if !trimmed.is_empty()
                && !parts
                    .iter()
                    .any(|item: &String| item.eq_ignore_ascii_case(trimmed))
            {
                parts.push(trimmed.to_owned());
            }
        }
    }
    parts.join(",")
}

pub(crate) fn parse_command_line(raw_command: &str) -> Vec<String> {
    let trimmed = raw_command.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    if !trimmed.contains('"') && !trimmed.contains('\'') && Path::new(trimmed).exists() {
        return vec![trimmed.to_owned()];
    }
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    for ch in trimmed.chars() {
        if let Some(active) = quote {
            if ch == active {
                quote = None;
            } else {
                current.push(ch);
            }
        } else if ch == '"' || ch == '\'' {
            quote = Some(ch);
        } else if ch.is_whitespace() {
            if !current.is_empty() {
                tokens.push(std::mem::take(&mut current));
            }
        } else {
            current.push(ch);
        }
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    tokens
}

struct AcpConnection {
    process: Arc<HiddenProcess>,
    working_directory: PathBuf,
    stdin_writer: Mutex<Option<Box<dyn Write + Send>>>,
    next_id: AtomicU64,
    pending_requests: Mutex<HashMap<u64, mpsc::Sender<Result<Value, String>>>>,
    active_turns: Mutex<HashMap<String, Arc<TurnContext>>>,
    live_sessions: Mutex<HashSet<String>>,
    loading_sessions: Mutex<HashSet<String>>,
    session_config_cache: Mutex<HashMap<String, Value>>,
    stderr_lines: Mutex<(Vec<String>, usize)>,
    closed: AtomicBool,
    last_used_millis: AtomicU64,
    load_session_supported: AtomicBool,
    http_mcp_supported: AtomicBool,
}

impl AcpConnection {
    fn start(
        launcher: Arc<HiddenProcessLauncher>,
        command: &[String],
        working_directory: &Path,
        env: &HashMap<String, String>,
    ) -> Result<Arc<Self>, String> {
        std::fs::create_dir_all(working_directory)
            .map_err(|error| format!("启动 ACP 智能体失败：{error}"))?;
        let process = launcher
            .start(command, Some(working_directory), env)
            .map_err(|error| format!("启动 ACP 智能体失败：{error}"))?;
        let stdin = process
            .take_stdin()
            .ok_or_else(|| "启动 ACP 智能体失败：缺少标准输入管道。".to_owned())?;
        let stdout = process
            .take_stdout()
            .ok_or_else(|| "启动 ACP 智能体失败：缺少标准输出管道。".to_owned())?;
        let stderr = process
            .take_stderr()
            .ok_or_else(|| "启动 ACP 智能体失败：缺少标准错误管道。".to_owned())?;
        let connection = Arc::new(Self {
            process,
            working_directory: working_directory.to_path_buf(),
            stdin_writer: Mutex::new(Some(stdin)),
            next_id: AtomicU64::new(1),
            pending_requests: Mutex::new(HashMap::new()),
            active_turns: Mutex::new(HashMap::new()),
            live_sessions: Mutex::new(HashSet::new()),
            loading_sessions: Mutex::new(HashSet::new()),
            session_config_cache: Mutex::new(HashMap::new()),
            stderr_lines: Mutex::new((Vec::new(), 0)),
            closed: AtomicBool::new(false),
            last_used_millis: AtomicU64::new(now_millis()),
            load_session_supported: AtomicBool::new(false),
            http_mcp_supported: AtomicBool::new(false),
        });
        connection.start_reader_threads(stdout, stderr);
        if let Err(error) = connection.initialize() {
            connection.close();
            return Err(error);
        }
        Ok(connection)
    }

    fn is_alive(&self) -> bool {
        !self.closed.load(Ordering::Acquire) && self.process.is_alive()
    }

    fn has_active_turns(&self) -> bool {
        self.active_turns
            .lock()
            .map(|turns| !turns.is_empty())
            .unwrap_or(false)
    }

    fn last_used_millis(&self) -> u64 {
        self.last_used_millis.load(Ordering::Acquire)
    }

    fn touch(&self) {
        self.last_used_millis.store(now_millis(), Ordering::Release);
    }

    fn discover_options(&self) -> Result<QaAgentOptions, String> {
        self.touch();
        let init = self.create_session(&self.working_directory, None)?;
        Ok(extract_options(
            init.config_options.as_ref(),
            init.legacy_models.as_ref(),
        ))
    }

    #[allow(clippy::too_many_arguments)]
    fn run_turn(
        self: &Arc<Self>,
        local_session_id: &str,
        external_session_id: &str,
        mcp_server: Option<&QaMcpServerConfig>,
        model: &str,
        effort: &str,
        prompt: &str,
        timeout_seconds: u64,
        listener: Arc<dyn QaAgentListener>,
        cancel_registrar: CancelRegistrar,
        cancelled: Arc<AtomicBool>,
    ) -> Result<QaAgentResult, String> {
        self.touch();
        let session_working_directory = self.prepare_session_directory(local_session_id)?;
        let session_init = self.open_or_resume_session(
            external_session_id,
            &session_working_directory,
            mcp_server,
        )?;
        let session_id = session_init.session_id.clone();
        listener.on_session(&session_id);

        self.apply_configured_options(&session_id, &session_init, model, effort)?;

        let turn = Arc::new(TurnContext::new(
            Arc::clone(&listener),
            Arc::clone(&cancelled),
        ));
        if let Ok(mut turns) = self.active_turns.lock() {
            turns.insert(session_id.clone(), Arc::clone(&turn));
        }

        let conn_for_cancel = Arc::clone(self);
        let sid_for_cancel = session_id.clone();
        cancel_registrar(Arc::new(move || {
            conn_for_cancel.cancel_turn(&sid_for_cancel);
        }));

        if cancelled.load(Ordering::Acquire) {
            self.cancel_turn(&session_id);
            self.cleanup_turn(&session_id, &turn);
            return Ok(QaAgentResult {
                external_session_id: session_id,
                answer: turn.streamed_answer(),
            });
        }

        let effective_timeout = if timeout_seconds > 0 {
            timeout_seconds
        } else {
            DEFAULT_TURN_TIMEOUT_SECS
        };
        let params = json!({
            "sessionId": session_id,
            "prompt": [{"type": "text", "text": prompt}],
        });
        let result = self.send_request("session/prompt", params, effective_timeout);
        self.cleanup_turn(&session_id, &turn);

        let result = result?;
        let mut answer = turn.streamed_answer().trim().to_owned();
        if cancelled.load(Ordering::Acquire) {
            return Ok(QaAgentResult {
                external_session_id: session_id,
                answer,
            });
        }
        if answer.is_empty() {
            let fallback = extract_fallback_response(&result);
            if !fallback.trim().is_empty() {
                listener.on_delta(&fallback);
                answer = fallback.trim().to_owned();
            }
        }
        if answer.is_empty() {
            return Err("ACP 智能体未返回有效回答内容。".to_owned());
        }
        Ok(QaAgentResult {
            external_session_id: session_id,
            answer,
        })
    }

    fn cleanup_turn(&self, session_id: &str, turn: &Arc<TurnContext>) {
        if let Ok(mut turns) = self.active_turns.lock()
            && turns
                .get(session_id)
                .is_some_and(|item| Arc::ptr_eq(item, turn))
        {
            turns.remove(session_id);
        }
        self.touch();
    }

    fn close(&self) {
        if self.closed.swap(true, Ordering::AcqRel) {
            return;
        }
        if let Ok(mut sessions) = self.live_sessions.lock() {
            sessions.clear();
        }
        if let Ok(mut writer) = self.stdin_writer.lock() {
            writer.take();
        }
        self.process.destroy_tree();
        self.fail_pending("ACP 连接已关闭。");
    }

    fn initialize(&self) -> Result<(), String> {
        let params = json!({
            "protocolVersion": 1,
            "clientCapabilities": {},
            "clientInfo": {"name": "vb-weibo-plus", "version": "1.0"},
        });
        let result = self.send_request("initialize", params, HANDSHAKE_TIMEOUT_SECS)?;
        let caps = &result["agentCapabilities"];
        let supported = caps["loadSession"].as_bool().unwrap_or(false)
            || caps["load_session"].as_bool().unwrap_or(false)
            || !caps["sessionCapabilities"]["load"].is_null()
            || !caps["session_capabilities"]["load"].is_null();
        self.load_session_supported
            .store(supported, Ordering::Release);
        let http_mcp = caps["mcpCapabilities"]["http"].as_bool().unwrap_or(false)
            || caps["mcp_capabilities"]["http"].as_bool().unwrap_or(false);
        self.http_mcp_supported.store(http_mcp, Ordering::Release);
        Ok(())
    }

    fn build_mcp_servers(&self, mcp_server: Option<&QaMcpServerConfig>) -> Value {
        let Some(cfg) = mcp_server else {
            return json!([]);
        };
        if self.http_mcp_supported.load(Ordering::Acquire) && !cfg.http_url.trim().is_empty() {
            return json!([{
                "type": "http",
                "name": cfg.name,
                "url": cfg.http_url,
                "headers": [],
            }]);
        }
        if !cfg.stdio_command.trim().is_empty() {
            return json!([{
                "name": cfg.name,
                "command": cfg.stdio_command,
                "args": cfg.stdio_args,
                "env": [],
            }]);
        }
        json!([])
    }

    fn prepare_session_directory(&self, local_session_id: &str) -> Result<PathBuf, String> {
        let target = resolve_session_directory(&self.working_directory, local_session_id);
        std::fs::create_dir_all(&target)
            .map_err(|error| format!("创建 ACP 会话工作目录失败：{error}"))?;
        Ok(target)
    }

    fn open_or_resume_session(
        &self,
        external_session_id: &str,
        session_working_directory: &Path,
        mcp_server: Option<&QaMcpServerConfig>,
    ) -> Result<SessionInitResult, String> {
        let candidate = external_session_id.trim();
        if !candidate.is_empty() {
            let is_live = self
                .live_sessions
                .lock()
                .map(|sessions| sessions.contains(candidate))
                .unwrap_or(false);
            if is_live {
                let cached = self
                    .session_config_cache
                    .lock()
                    .ok()
                    .and_then(|cache| cache.get(candidate).cloned());
                return Ok(SessionInitResult {
                    session_id: candidate.to_owned(),
                    config_options: cached,
                    legacy_models: None,
                });
            }
            if self.load_session_supported.load(Ordering::Acquire) {
                if let Ok(mut loading) = self.loading_sessions.lock() {
                    loading.insert(candidate.to_owned());
                }
                let cwd = session_working_directory.to_string_lossy().to_string();
                let params = json!({
                    "sessionId": candidate,
                    "cwd": cwd,
                    "mcpServers": self.build_mcp_servers(mcp_server),
                });
                let loaded = self.send_request("session/load", params, SESSION_TIMEOUT_SECS);
                if let Ok(mut loading) = self.loading_sessions.lock() {
                    loading.remove(candidate);
                }
                match loaded {
                    Ok(result) => {
                        let config_options = result
                            .get("configOptions")
                            .filter(|node| node.is_array())
                            .cloned();
                        if let Some(opts) = &config_options
                            && let Ok(mut cache) = self.session_config_cache.lock()
                        {
                            cache.insert(candidate.to_owned(), opts.clone());
                        }
                        if let Ok(mut live) = self.live_sessions.lock() {
                            live.insert(candidate.to_owned());
                        }
                        return Ok(SessionInitResult {
                            session_id: candidate.to_owned(),
                            config_options,
                            legacy_models: result.get("models").cloned(),
                        });
                    }
                    Err(error) => {
                        if is_auth_error_message(&error) {
                            return Err(error);
                        }
                    }
                }
            }
        }
        self.create_session(session_working_directory, mcp_server)
    }

    fn create_session(
        &self,
        session_working_directory: &Path,
        mcp_server: Option<&QaMcpServerConfig>,
    ) -> Result<SessionInitResult, String> {
        let cwd = session_working_directory.to_string_lossy().to_string();
        let params = json!({
            "cwd": cwd,
            "mcpServers": self.build_mcp_servers(mcp_server),
        });
        let result = self.send_request("session/new", params, SESSION_TIMEOUT_SECS)?;
        let session_id = result["sessionId"].as_str().unwrap_or_default().to_owned();
        if session_id.trim().is_empty() {
            return Err("ACP session/new 未返回有效的 sessionId。".to_owned());
        }
        let config_options = result
            .get("configOptions")
            .filter(|node| node.is_array())
            .cloned();
        if let Some(opts) = &config_options
            && let Ok(mut cache) = self.session_config_cache.lock()
        {
            cache.insert(session_id.clone(), opts.clone());
        }
        if let Ok(mut live) = self.live_sessions.lock() {
            live.insert(session_id.clone());
        }
        Ok(SessionInitResult {
            session_id,
            config_options,
            legacy_models: result.get("models").cloned(),
        })
    }

    fn apply_configured_options(
        &self,
        session_id: &str,
        init: &SessionInitResult,
        model: &str,
        effort: &str,
    ) -> Result<(), String> {
        let mut config_options = init.config_options.clone().or_else(|| {
            self.session_config_cache
                .lock()
                .ok()
                .and_then(|cache| cache.get(session_id).cloned())
        });
        if !model.trim().is_empty() {
            self.apply_single_option(
                session_id,
                config_options.as_ref(),
                init.legacy_models.as_ref(),
                "model",
                model.trim(),
            )?;
            if let Ok(cache) = self.session_config_cache.lock()
                && let Some(updated) = cache.get(session_id)
            {
                config_options = Some(updated.clone());
            }
        }
        if !effort.trim().is_empty() {
            self.apply_single_option(
                session_id,
                config_options.as_ref(),
                None,
                "thought_level",
                effort.trim(),
            )?;
        }
        Ok(())
    }

    fn apply_single_option(
        &self,
        session_id: &str,
        config_options: Option<&Value>,
        legacy_models: Option<&Value>,
        category: &str,
        desired_value: &str,
    ) -> Result<(), String> {
        if let Some(option_node) = find_config_option(config_options, category) {
            let current_value = option_node["currentValue"].as_str().unwrap_or_default();
            let matched = resolve_option_value(option_node, desired_value);
            let Some(matched_value) = matched else {
                if category == "thought_level" {
                    return Ok(());
                }
                let available = format_available_values(option_node);
                return Err(if available.trim().is_empty() {
                    format!("模型未在当前智能体可用列表中：{desired_value}")
                } else {
                    format!("模型未在当前智能体可用列表中：{desired_value}。可用模型：{available}")
                });
            };
            if matched_value == current_value {
                return Ok(());
            }
            let config_id = option_node["id"].as_str().unwrap_or_default();
            let params = json!({
                "sessionId": session_id,
                "configId": config_id,
                "value": matched_value,
            });
            let updated =
                self.send_request("session/set_config_option", params, SESSION_TIMEOUT_SECS)?;
            if let Some(opts) = updated.get("configOptions").filter(|node| node.is_array())
                && let Ok(mut cache) = self.session_config_cache.lock()
            {
                cache.insert(session_id.to_owned(), opts.clone());
            }
            return Ok(());
        }
        if category == "model"
            && let Some(legacy) = legacy_models
            && legacy.is_object()
        {
            let matched = resolve_legacy_model_id(legacy, desired_value);
            let current_id = legacy["currentModelId"].as_str().unwrap_or_default();
            if matched != current_id {
                let params = json!({
                    "sessionId": session_id,
                    "modelId": matched,
                });
                let _ = self.send_request("session/set_model", params, SESSION_TIMEOUT_SECS);
            }
        }
        Ok(())
    }

    fn cancel_turn(&self, session_id: &str) {
        self.send_notification("session/cancel", json!({"sessionId": session_id}));
    }

    fn start_reader_threads(
        self: &Arc<Self>,
        stdout: Box<dyn Read + Send>,
        stderr: Box<dyn Read + Send>,
    ) {
        let pid = self.process.pid();
        let conn_stdout = Arc::clone(self);
        let _ = thread::Builder::new()
            .name(format!("acp-stdout-{pid}"))
            .spawn(move || conn_stdout.read_stdout_loop(stdout));

        let conn_stderr = Arc::clone(self);
        let _ = thread::Builder::new()
            .name(format!("acp-stderr-{pid}"))
            .spawn(move || conn_stderr.read_stderr_loop(stderr));
    }

    fn read_stdout_loop(self: Arc<Self>, stdout: Box<dyn Read + Send>) {
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        loop {
            line.clear();
            match reader.read_line(&mut line) {
                Ok(0) => break,
                Ok(_) => {
                    let trimmed = line.trim();
                    if trimmed.is_empty() || !trimmed.starts_with('{') {
                        continue;
                    }
                    if let Ok(message) = serde_json::from_str::<Value>(trimmed) {
                        self.dispatch_incoming(message);
                    }
                }
                Err(_) => break,
            }
        }
        self.closed.store(true, Ordering::Release);
        if let Ok(mut live) = self.live_sessions.lock() {
            live.clear();
        }
        let err = self.stderr_snapshot();
        let msg = if err.trim().is_empty() {
            "ACP 进程意外退出。".to_owned()
        } else {
            format!("ACP 进程意外退出：{}", truncate(&err, ERROR_DETAIL_LIMIT))
        };
        self.fail_pending(&msg);
    }

    fn read_stderr_loop(&self, stderr: Box<dyn Read + Send>) {
        let mut reader = BufReader::new(stderr);
        let mut line = String::new();
        loop {
            line.clear();
            match reader.read_line(&mut line) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    let trimmed = line.trim_end_matches(['\r', '\n']);
                    if let Ok(mut guard) = self.stderr_lines.lock()
                        && guard.1 < MAX_STDERR_CHARS
                    {
                        guard.1 += trimmed.len() + 1;
                        guard.0.push(trimmed.to_owned());
                    }
                }
            }
        }
    }

    fn dispatch_incoming(self: &Arc<Self>, message: Value) {
        let has_id = message.get("id").is_some_and(|node| !node.is_null());
        let has_method = message.get("method").is_some_and(|node| !node.is_null());
        if has_id && !has_method {
            if let Some(id) = message.get("id").and_then(Value::as_u64) {
                let sender = self
                    .pending_requests
                    .lock()
                    .ok()
                    .and_then(|mut map| map.remove(&id));
                if let Some(sender) = sender {
                    let _ = sender.send(Ok(message));
                }
            }
            return;
        }
        if has_method && !has_id {
            self.handle_notification(&message);
            return;
        }
        if has_method && has_id {
            let conn = Arc::clone(self);
            let _ = thread::Builder::new()
                .name("acp-incoming".to_owned())
                .spawn(move || conn.handle_agent_request(message));
        }
    }

    fn handle_notification(&self, message: &Value) {
        if message["method"].as_str() != Some("session/update") {
            return;
        }
        let params = &message["params"];
        let session_id = params["sessionId"].as_str().unwrap_or_default();
        let update = &params["update"];
        let kind = update["sessionUpdate"].as_str().unwrap_or_default();

        if kind == "config_option_update"
            && let Some(opts) = update.get("configOptions").filter(|node| node.is_array())
        {
            if let Ok(mut cache) = self.session_config_cache.lock() {
                cache.insert(session_id.to_owned(), opts.clone());
            }
            return;
        }
        if self
            .loading_sessions
            .lock()
            .map(|set| set.contains(session_id))
            .unwrap_or(false)
        {
            return;
        }
        let turn = self
            .active_turns
            .lock()
            .ok()
            .and_then(|turns| turns.get(session_id).cloned());
        let Some(turn) = turn else {
            return;
        };
        if turn.cancelled.load(Ordering::Acquire) {
            return;
        }
        self.touch();
        if kind == "agent_message_chunk" {
            let delta = extract_text_content(&update["content"]);
            if !delta.is_empty() {
                turn.append_delta(&delta);
            }
        } else if kind == "tool_call" || kind == "tool_call_update" {
            let title = update["title"].as_str().unwrap_or_default();
            turn.record_tool_call(title);
        }
    }

    fn handle_agent_request(&self, message: Value) {
        let id_node = message.get("id").cloned().unwrap_or(Value::Null);
        let method = message["method"].as_str().unwrap_or_default();
        let params = &message["params"];
        match method {
            "session/request_permission" => {
                self.send_result_response(id_node, self.handle_permission_request(params));
            }
            _ => {
                self.send_error_response(id_node, -32601, &format!("Method not found: {method}"));
            }
        }
    }

    fn handle_permission_request(&self, params: &Value) -> Value {
        let session_id = params["sessionId"].as_str().unwrap_or_default();
        let is_cancelled = self
            .active_turns
            .lock()
            .ok()
            .and_then(|turns| turns.get(session_id).cloned())
            .is_some_and(|turn| turn.cancelled.load(Ordering::Acquire));
        if is_cancelled {
            return json!({"outcome": {"outcome": "cancelled"}});
        }
        if is_allowed_read_only_mcp_tool_call(&params["toolCall"]) {
            return match pick_allow_option_id(&params["options"]) {
                Some(option_id) => {
                    json!({"outcome": {"outcome": "selected", "optionId": option_id}})
                }
                None => json!({"outcome": {"outcome": "cancelled"}}),
            };
        }
        eprintln!(
            "拒绝非白名单 ACP 工具权限请求：{}",
            summarize_tool_call_for_log(&params["toolCall"])
        );
        match pick_reject_option_id(&params["options"]) {
            Some(option_id) => {
                json!({"outcome": {"outcome": "selected", "optionId": option_id}})
            }
            None => json!({"outcome": {"outcome": "cancelled"}}),
        }
    }

    fn send_request(
        &self,
        method: &str,
        params: Value,
        timeout_seconds: u64,
    ) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (sender, receiver) = mpsc::channel();
        if let Ok(mut pending) = self.pending_requests.lock() {
            pending.insert(id, sender);
        }

        let request = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });
        if let Err(error) = self.write_json_line(&request) {
            if let Ok(mut pending) = self.pending_requests.lock() {
                pending.remove(&id);
            }
            return Err(format!("发送 ACP 请求失败（{method}）：{error}"));
        }

        let response = match receiver.recv_timeout(Duration::from_secs(timeout_seconds)) {
            Ok(Ok(message)) => message,
            Ok(Err(error)) => return Err(error),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if let Ok(mut pending) = self.pending_requests.lock() {
                    pending.remove(&id);
                }
                return Err(format!("ACP 响应超时（{method}），请稍后重试。"));
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                if let Ok(mut pending) = self.pending_requests.lock() {
                    pending.remove(&id);
                }
                return Err(format!("ACP 连接已断开（{method}）。"));
            }
        };

        if let Some(err) = response.get("error").filter(|node| !node.is_null()) {
            let err_msg = err["message"].as_str().unwrap_or_default();
            let detail = match err.get("data").filter(|node| !node.is_null()) {
                None => err_msg.to_owned(),
                Some(Value::String(text)) => format!("{err_msg} {text}"),
                Some(other) => format!("{err_msg} {other}"),
            };
            if is_auth_error_message(&detail) {
                return Err(
                    "智能体 CLI 尚未登录，请先在终端运行一次该 CLI 完成登录授权后重试。".to_owned(),
                );
            }
            return Err(format!(
                "ACP 调用失败（{method}）：{}",
                truncate(&detail, ERROR_DETAIL_LIMIT)
            ));
        }
        Ok(response.get("result").cloned().unwrap_or(Value::Null))
    }

    fn send_notification(&self, method: &str, params: Value) {
        let notification = json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
        });
        let _ = self.write_json_line(&notification);
    }

    fn send_result_response(&self, id: Value, result: Value) {
        let response = json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": result,
        });
        let _ = self.write_json_line(&response);
    }

    fn send_error_response(&self, id: Value, code: i64, message: &str) {
        let response = json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": {"code": code, "message": message},
        });
        let _ = self.write_json_line(&response);
    }

    fn write_json_line(&self, payload: &Value) -> Result<(), String> {
        let mut serialized = serde_json::to_string(payload).map_err(|error| error.to_string())?;
        serialized.push('\n');
        let mut writer_guard = self
            .stdin_writer
            .lock()
            .map_err(|_| "获取 ACP 写入锁失败。".to_owned())?;
        if self.closed.load(Ordering::Acquire) {
            return Err("ACP 连接已关闭。".to_owned());
        }
        let writer = writer_guard
            .as_mut()
            .ok_or_else(|| "ACP 连接已关闭。".to_owned())?;
        writer
            .write_all(serialized.as_bytes())
            .and_then(|_| writer.flush())
            .map_err(|error| error.to_string())
    }

    fn fail_pending(&self, failure: &str) {
        let pending: Vec<mpsc::Sender<Result<Value, String>>> = {
            let Ok(mut map) = self.pending_requests.lock() else {
                return;
            };
            map.drain().map(|(_, sender)| sender).collect()
        };
        for sender in pending {
            let _ = sender.send(Err(failure.to_owned()));
        }
    }

    fn stderr_snapshot(&self) -> String {
        self.stderr_lines
            .lock()
            .map(|guard| guard.0.join("\n").trim().to_owned())
            .unwrap_or_default()
    }
}

struct SessionInitResult {
    session_id: String,
    config_options: Option<Value>,
    legacy_models: Option<Value>,
}

struct TurnTextState {
    text: String,
    has_visible_text: bool,
    pending_paragraph_break: bool,
}

struct TurnContext {
    listener: Arc<dyn QaAgentListener>,
    cancelled: Arc<AtomicBool>,
    state: Mutex<TurnTextState>,
}

impl TurnContext {
    fn new(listener: Arc<dyn QaAgentListener>, cancelled: Arc<AtomicBool>) -> Self {
        Self {
            listener,
            cancelled,
            state: Mutex::new(TurnTextState {
                text: String::new(),
                has_visible_text: false,
                pending_paragraph_break: false,
            }),
        }
    }

    fn record_tool_call(&self, title: &str) {
        if let Ok(mut state) = self.state.lock()
            && state.has_visible_text
        {
            state.pending_paragraph_break = true;
        }
        self.listener.on_tool_call(title);
    }

    fn append_delta(&self, delta: &str) {
        let emitted = if let Ok(mut state) = self.state.lock() {
            let separator = if state.pending_paragraph_break {
                state.pending_paragraph_break = false;
                paragraph_break_separator(&state.text, delta)
            } else {
                ""
            };
            let mut combined = String::with_capacity(separator.len() + delta.len());
            combined.push_str(separator);
            combined.push_str(delta);
            state.text.push_str(&combined);
            if !state.has_visible_text && delta.chars().any(|ch| !ch.is_whitespace()) {
                state.has_visible_text = true;
            }
            combined
        } else {
            delta.to_owned()
        };
        self.listener.on_delta(&emitted);
    }

    fn streamed_answer(&self) -> String {
        self.state
            .lock()
            .map(|state| state.text.clone())
            .unwrap_or_default()
    }
}

fn paragraph_break_separator(existing: &str, next: &str) -> &'static str {
    let existing_breaks = trailing_newline_count(existing);
    let next_breaks = leading_newline_count(next);
    match existing_breaks + next_breaks {
        0 => "\n\n",
        1 => "\n",
        _ => "",
    }
}

fn trailing_newline_count(text: &str) -> usize {
    let mut count = 0;
    for ch in text.chars().rev() {
        if ch == '\n' {
            count += 1;
            if count >= 2 {
                break;
            }
        } else if ch != '\r' {
            break;
        }
    }
    count
}

fn leading_newline_count(text: &str) -> usize {
    let mut count = 0;
    for ch in text.chars() {
        if ch == '\n' {
            count += 1;
            if count >= 2 {
                break;
            }
        } else if ch != '\r' {
            break;
        }
    }
    count
}

fn resolve_session_directory(base_working_directory: &Path, local_session_id: &str) -> PathBuf {
    let trimmed = local_session_id.trim();
    if trimmed.is_empty() {
        return base_working_directory.to_path_buf();
    }
    let sanitized: String = trimmed
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
                ch
            } else {
                '_'
            }
        })
        .collect();
    base_working_directory.join("sessions").join(sanitized)
}

pub(crate) fn extract_options(
    config_options: Option<&Value>,
    legacy_models: Option<&Value>,
) -> QaAgentOptions {
    let mut models = Vec::new();
    let mut efforts = Vec::new();

    if let Some(model_option) = find_config_option(config_options, "model") {
        collect_select_options(model_option.get("options"), &mut models);
    } else if let Some(available) = legacy_models
        .and_then(|node| node.get("availableModels"))
        .and_then(Value::as_array)
    {
        for item in available {
            let id = item["modelId"].as_str().unwrap_or_default();
            let name = item["name"].as_str().unwrap_or(id);
            if !id.trim().is_empty() {
                models.push(QaAgentOption {
                    value: id.to_owned(),
                    name: name.to_owned(),
                });
            }
        }
    }

    if let Some(effort_option) = find_config_option(config_options, "thought_level") {
        collect_select_options(effort_option.get("options"), &mut efforts);
    }
    QaAgentOptions { models, efforts }
}

fn find_config_option<'a>(config_options: Option<&'a Value>, category: &str) -> Option<&'a Value> {
    let items = config_options?.as_array()?;
    for item in items {
        if item["category"].as_str() == Some(category) {
            return Some(item);
        }
    }
    for item in items {
        let id = item["id"].as_str().unwrap_or_default().to_ascii_lowercase();
        if category == "model" && id == "model" {
            return Some(item);
        }
        if category == "thought_level"
            && matches!(id.as_str(), "effort" | "thought_level" | "reasoning_effort")
        {
            return Some(item);
        }
    }
    None
}

fn collect_select_options(options_node: Option<&Value>, out: &mut Vec<QaAgentOption>) {
    let Some(items) = options_node.and_then(Value::as_array) else {
        return;
    };
    for item in items {
        if item.get("options").is_some_and(Value::is_array) {
            collect_select_options(item.get("options"), out);
        } else {
            let value = item["value"].as_str().unwrap_or_default();
            let name = item["name"].as_str().unwrap_or(value);
            if !value.trim().is_empty() {
                out.push(QaAgentOption {
                    value: value.to_owned(),
                    name: name.to_owned(),
                });
            }
        }
    }
}

fn resolve_option_value(option_node: &Value, desired: &str) -> Option<String> {
    let mut options = Vec::new();
    collect_select_options(option_node.get("options"), &mut options);
    if let Some(exact) = options.iter().find(|item| item.value == desired) {
        return Some(exact.value.clone());
    }
    options
        .iter()
        .find(|item| {
            item.value.eq_ignore_ascii_case(desired) || item.name.eq_ignore_ascii_case(desired)
        })
        .map(|item| item.value.clone())
}

fn resolve_legacy_model_id(legacy_models: &Value, desired: &str) -> String {
    let Some(available) = legacy_models["availableModels"].as_array() else {
        return desired.to_owned();
    };
    for item in available {
        let id = item["modelId"].as_str().unwrap_or_default();
        let name = item["name"].as_str().unwrap_or_default();
        if id.eq_ignore_ascii_case(desired) || name.eq_ignore_ascii_case(desired) {
            return id.to_owned();
        }
    }
    desired.to_owned()
}

fn format_available_values(option_node: &Value) -> String {
    let mut options = Vec::new();
    collect_select_options(option_node.get("options"), &mut options);
    options
        .into_iter()
        .map(|item| item.name)
        .collect::<Vec<_>>()
        .join(" / ")
}

fn is_allowed_read_only_mcp_tool_call(tool_call: &Value) -> bool {
    if !tool_call.is_object() {
        return false;
    }
    let kind = tool_call["kind"]
        .as_str()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    if matches!(kind.as_str(), "execute" | "edit" | "delete" | "move") {
        return false;
    }
    if tool_call
        .get("locations")
        .and_then(Value::as_array)
        .is_some_and(|items| !items.is_empty())
    {
        return false;
    }
    let raw_input = tool_call.get("rawInput");
    let candidates = extract_tool_name_candidates(tool_call);
    if candidates
        .iter()
        .any(|name| matches_read_only_mcp_tool_name(name, false))
        && has_safe_query_args(raw_input)
    {
        return true;
    }
    is_allowed_wrapped_mcp_call(raw_input)
}

fn summarize_tool_call_for_log(tool_call: &Value) -> String {
    let kind = tool_call["kind"].as_str().unwrap_or_default().trim();
    let names = extract_tool_name_candidates(tool_call).join(", ");
    let keys = tool_call
        .get("rawInput")
        .and_then(Value::as_object)
        .map(|map| map.keys().cloned().collect::<Vec<_>>().join(", "))
        .unwrap_or_default();
    format!("kind = {kind}，toolNames = [{names}]，inputKeys = [{keys}]")
}

fn extract_tool_name_candidates(tool_call: &Value) -> Vec<String> {
    let mut names = Vec::new();
    if let Some(meta) = tool_call.get("_meta").and_then(Value::as_object) {
        collect_meta_tool_names(meta, 0, &mut names);
    }
    if let Some(name) = tool_call["name"]
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        names.push(name.to_owned());
    }
    if names.is_empty()
        && let Some(title) = tool_call["title"]
            .as_str()
            .map(str::trim)
            .filter(|value| !value.is_empty())
    {
        names.push(title.to_owned());
    }
    names
}

fn collect_meta_tool_names(
    map: &serde_json::Map<String, Value>,
    depth: usize,
    out: &mut Vec<String>,
) {
    for (key, value) in map {
        if is_tool_name_meta_key(key)
            && let Some(text) = value
                .as_str()
                .map(str::trim)
                .filter(|item| !item.is_empty())
        {
            out.push(text.to_owned());
        } else if depth == 0
            && let Some(nested) = value.as_object()
        {
            collect_meta_tool_names(nested, depth + 1, out);
        }
    }
}

fn is_tool_name_meta_key(key: &str) -> bool {
    let lower = key.trim().to_ascii_lowercase();
    lower == "toolname"
        || lower == "tool_name"
        || lower.ends_with("/toolname")
        || lower.ends_with("/tool_name")
        || lower.ends_with(".toolname")
        || lower.ends_with(".tool_name")
        || lower.ends_with(":toolname")
        || lower.ends_with(":tool_name")
}

fn is_allowed_wrapped_mcp_call(raw_input: Option<&Value>) -> bool {
    let Some(input_map) = raw_input.and_then(Value::as_object) else {
        return false;
    };
    let mut server_matched = false;
    let mut has_server_field = false;
    let mut single_target: Option<&str> = None;
    let mut multi_targets: Option<&Vec<Value>> = None;

    for (key, value) in input_map {
        match normalize_key(key).as_str() {
            "server" | "servername" => {
                has_server_field = true;
                let Some(server) = value.as_str() else {
                    return false;
                };
                if !matches_mcp_server_name(server) {
                    return false;
                }
                server_matched = true;
            }
            "tool" | "toolname" => {
                let Some(target) = value.as_str() else {
                    return false;
                };
                single_target = Some(target);
            }
            "tools" | "toolnames" => {
                let Some(items) = value.as_array() else {
                    return false;
                };
                if items.is_empty() {
                    return false;
                }
                multi_targets = Some(items);
            }
            "params" | "arguments" | "input" => {
                if !has_safe_query_args(Some(value)) {
                    return false;
                }
            }
            _ => return false,
        }
    }

    if single_target.is_none() && multi_targets.is_none() {
        return false;
    }
    let require_server = !(has_server_field && server_matched);
    if let Some(target) = single_target
        && !matches_read_only_mcp_tool_name(target, require_server)
    {
        return false;
    }
    if let Some(items) = multi_targets
        && !items.iter().all(|item| {
            item.as_str()
                .is_some_and(|name| matches_read_only_mcp_tool_name(name, require_server))
        })
    {
        return false;
    }
    true
}

fn has_safe_query_args(raw_input: Option<&Value>) -> bool {
    let Some(node) = raw_input.filter(|value| !value.is_null()) else {
        return true;
    };
    let Some(input_map) = node.as_object() else {
        return false;
    };
    input_map.keys().all(|key| !is_disallowed_input_key(key))
}

fn is_disallowed_input_key(key: &str) -> bool {
    matches!(
        normalize_key(key).as_str(),
        "gid"
            | "groupid"
            | "command"
            | "commands"
            | "cmd"
            | "script"
            | "code"
            | "shell"
            | "args"
            | "argv"
            | "cwd"
            | "workdir"
            | "workingdirectory"
            | "env"
            | "path"
            | "filepath"
            | "file"
            | "files"
            | "dir"
            | "directory"
            | "content"
            | "contents"
            | "patch"
            | "diff"
            | "url"
            | "uri"
            | "endpoint"
            | "host"
            | "hostname"
            | "headers"
            | "method"
            | "body"
    )
}

fn normalize_key(key: &str) -> String {
    key.trim()
        .chars()
        .filter(|ch| *ch != '_' && *ch != '-')
        .map(|ch| ch.to_ascii_lowercase())
        .collect()
}

fn strip_leading_separators(text: &str) -> Option<&str> {
    let trimmed = text.trim_start_matches(|ch: char| !ch.is_ascii_alphanumeric());
    (trimmed.len() < text.len()).then_some(trimmed)
}

fn matches_mcp_server_name(raw: &str) -> bool {
    let lower = raw.trim().to_ascii_lowercase();
    let stripped = lower
        .strip_prefix("mcp")
        .and_then(strip_leading_separators)
        .unwrap_or(lower.as_str());
    stripped == super::mcp::MCP_SERVER_NAME
}

fn matches_read_only_mcp_tool_name(raw: &str, require_server_qualifier: bool) -> bool {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return false;
    }
    let after_mcp = lower
        .strip_prefix("mcp")
        .and_then(strip_leading_separators)
        .unwrap_or(lower.as_str());
    let (has_server, tool_part) = match after_mcp
        .strip_prefix(super::mcp::MCP_SERVER_NAME)
        .and_then(strip_leading_separators)
    {
        Some(rest) => (true, rest),
        None => (false, after_mcp),
    };
    if require_server_qualifier && !has_server {
        return false;
    }
    tool_part == super::mcp::QUERY_MESSAGES_TOOL_NAME
        || tool_part
            .strip_prefix(super::mcp::QUERY_MESSAGES_TOOL_NAME)
            .is_some_and(|rest| rest.starts_with('('))
}

fn pick_allow_option_id(options: &Value) -> Option<String> {
    let items = options.as_array()?;
    let mut always_id: Option<String> = None;
    for item in items {
        let id = item["optionId"].as_str().unwrap_or_default();
        if id.trim().is_empty() {
            continue;
        }
        match item["kind"].as_str().unwrap_or_default() {
            "allow_once" => return Some(id.to_owned()),
            "allow_always" if always_id.is_none() => always_id = Some(id.to_owned()),
            _ => {}
        }
    }
    always_id
}

fn pick_reject_option_id(options: &Value) -> Option<String> {
    let items = options.as_array()?;
    let mut always_id: Option<String> = None;
    for item in items {
        let id = item["optionId"].as_str().unwrap_or_default();
        if id.trim().is_empty() {
            continue;
        }
        match item["kind"].as_str().unwrap_or_default() {
            "reject_once" => return Some(id.to_owned()),
            "reject_always" if always_id.is_none() => always_id = Some(id.to_owned()),
            _ => {}
        }
    }
    always_id
}

fn extract_text_content(content: &Value) -> String {
    match content {
        Value::String(text) => text.clone(),
        Value::Object(map) => {
            let kind = map.get("type").and_then(Value::as_str).unwrap_or("text");
            if kind == "text" {
                map.get("text")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned()
            } else {
                String::new()
            }
        }
        Value::Array(items) => {
            let mut out = String::new();
            for item in items {
                out.push_str(&extract_text_content(item));
            }
            out
        }
        _ => String::new(),
    }
}

fn extract_fallback_response(result: &Value) -> String {
    if let Some(content) = result.get("content") {
        let text = extract_text_content(content);
        if !text.trim().is_empty() {
            return text;
        }
    }
    result["response"].as_str().unwrap_or_default().to_owned()
}

fn is_auth_error_message(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    lower.contains("authentication required")
        || lower.contains("please sign in")
        || lower.contains("not authenticated")
}

fn truncate(text: &str, max_chars: usize) -> String {
    text.trim().chars().take(max_chars).collect()
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    struct RecordingListener {
        sessions: Mutex<Vec<String>>,
        tools: Mutex<Vec<String>>,
        deltas: Mutex<Vec<String>>,
    }

    impl RecordingListener {
        fn new() -> Self {
            Self {
                sessions: Mutex::new(Vec::new()),
                tools: Mutex::new(Vec::new()),
                deltas: Mutex::new(Vec::new()),
            }
        }
    }

    impl QaAgentListener for RecordingListener {
        fn on_session(&self, external_session_id: &str) {
            self.sessions
                .lock()
                .unwrap()
                .push(external_session_id.to_owned());
        }

        fn on_tool_call(&self, tool_name: &str) {
            self.tools.lock().unwrap().push(tool_name.to_owned());
        }

        fn on_delta(&self, chunk: &str) {
            self.deltas.lock().unwrap().push(chunk.to_owned());
        }
    }

    #[test]
    fn parse_command_line_handles_quotes_and_existing_path_with_spaces() {
        assert_eq!(
            parse_command_line("C:/tools/agent.exe acp --flag"),
            vec!["C:/tools/agent.exe", "acp", "--flag"]
        );
        assert_eq!(
            parse_command_line("\"C:/Program Files/agent.exe\" acp 'arg two'"),
            vec!["C:/Program Files/agent.exe", "acp", "arg two"]
        );
        let temp = tempfile::tempdir().unwrap();
        let spaced = temp.path().join("my agent.exe");
        std::fs::write(&spaced, b"stub").unwrap();
        assert_eq!(
            parse_command_line(&spaced.to_string_lossy()),
            vec![spaced.to_string_lossy().into_owned()]
        );
    }

    #[test]
    fn build_proxy_environment_sets_proxy_and_preserves_loopback_no_proxy() {
        assert!(build_proxy_environment("   ").is_empty());
        let env = build_proxy_environment("http://127.0.0.1:7897");
        assert_eq!(env["HTTP_PROXY"], "http://127.0.0.1:7897");
        assert_eq!(env["https_proxy"], "http://127.0.0.1:7897");
        assert!(env["NO_PROXY"].contains("localhost"));
        assert!(env["NO_PROXY"].contains("127.0.0.1"));
        assert!(env["no_proxy"].contains("::1"));
        assert_eq!(
            merge_no_proxy(Some("example.com,LOCALHOST"), Some("127.0.0.1")),
            "example.com,LOCALHOST,127.0.0.1,::1"
        );
    }

    #[test]
    fn extract_options_parses_grouped_config_options_and_legacy_models() {
        let grouped = json!([
            {
                "id": "model",
                "category": "model",
                "currentValue": "m1",
                "options": [
                    {
                        "group": "default",
                        "options": [
                            {"value": "m1", "name": "Model One"},
                            {"value": "m2", "name": "Model Two"}
                        ]
                    }
                ]
            },
            {
                "id": "reasoning_effort",
                "currentValue": "low",
                "options": [
                    {"value": "low", "name": "Low"},
                    {"value": "high", "name": "High"}
                ]
            }
        ]);
        let parsed = extract_options(Some(&grouped), None);
        assert_eq!(parsed.models.len(), 2);
        assert_eq!(parsed.models[0].value, "m1");
        assert_eq!(parsed.efforts.len(), 2);
        assert_eq!(parsed.efforts[1].value, "high");

        let legacy = json!({
            "currentModelId": "legacy-1",
            "availableModels": [{"modelId": "legacy-1", "name": "Legacy One"}]
        });
        let parsed_legacy = extract_options(None, Some(&legacy));
        assert_eq!(parsed_legacy.models.len(), 1);
        assert_eq!(parsed_legacy.models[0].value, "legacy-1");
        assert!(parsed_legacy.efforts.is_empty());
    }

    #[test]
    fn turn_context_inserts_paragraph_break_only_when_needed_after_tool_calls() {
        let listener = Arc::new(RecordingListener::new());
        let turn = TurnContext::new(
            Arc::clone(&listener) as Arc<dyn QaAgentListener>,
            Arc::new(AtomicBool::new(false)),
        );
        turn.record_tool_call("initial_lookup");
        turn.append_delta("第一段查证说明。");
        turn.record_tool_call("second_lookup");
        turn.record_tool_call("second_lookup_update");
        turn.append_delta("第二段查证说明。\n");
        turn.record_tool_call("third_lookup");
        turn.append_delta("## 最终结论");
        turn.record_tool_call("fourth_lookup");
        turn.append_delta("\n\n补充说明");

        let expected = "第一段查证说明。\n\n第二段查证说明。\n\n## 最终结论\n\n补充说明";
        assert_eq!(turn.streamed_answer(), expected);
        assert_eq!(listener.deltas.lock().unwrap().concat(), expected);
        assert_eq!(listener.tools.lock().unwrap().len(), 5);
    }

    #[test]
    fn paragraph_break_separator_handles_existing_and_crlf_newlines() {
        assert_eq!(paragraph_break_separator("前文。", "## 标题"), "\n\n");
        assert_eq!(paragraph_break_separator("前文。\n", "## 标题"), "\n");
        assert_eq!(paragraph_break_separator("前文。\r\n", "## 标题"), "\n");
        assert_eq!(paragraph_break_separator("前文。", "\n## 标题"), "\n");
        assert_eq!(paragraph_break_separator("前文。", "\r\n## 标题"), "\n");
        assert_eq!(paragraph_break_separator("前文。\n\n", "## 标题"), "");
        assert_eq!(paragraph_break_separator("前文。\r\n\r\n", "## 标题"), "");
        assert_eq!(paragraph_break_separator("前文。\n", "\n## 标题"), "");
        assert_eq!(paragraph_break_separator("前文。", "\n\n## 标题"), "");
    }

    #[test]
    fn hidden_process_runs_command_and_captures_output() {
        let launcher = HiddenProcessLauncher::new();
        let command = if cfg!(windows) {
            vec![
                "cmd.exe".to_owned(),
                "/c".to_owned(),
                "echo hello-hidden".to_owned(),
            ]
        } else {
            vec![
                "sh".to_owned(),
                "-c".to_owned(),
                "echo hello-hidden".to_owned(),
            ]
        };
        let proc = launcher.start(&command, None, &HashMap::new()).unwrap();
        let mut stdout = proc.take_stdout().unwrap();
        let mut text = String::new();
        stdout.read_to_string(&mut text).unwrap();
        assert!(proc.wait_for(Duration::from_secs(5)));
        assert_eq!(proc.exit_code(), Some(0));
        assert!(!proc.is_alive());
        assert!(text.contains("hello-hidden"));
    }

    #[test]
    fn permission_policy_allows_only_read_only_mcp_tool_and_rejects_everything_else() {
        assert!(is_allowed_read_only_mcp_tool_call(&json!({
            "title": "mcp__weibo_group_qa__query_group_messages",
            "kind": "read",
            "rawInput": {"keyword": "发布", "page": 1, "size": 50}
        })));
        assert!(is_allowed_read_only_mcp_tool_call(&json!({
            "title": "weibo_group_qa: query_group_messages",
            "kind": "other"
        })));
        assert!(is_allowed_read_only_mcp_tool_call(&json!({
            "title": "查询消息",
            "kind": "fetch",
            "_meta": {"claudeCode": {"toolName": "mcp__weibo_group_qa__query_group_messages"}},
            "rawInput": {"start": "2026-12-01 00:00:00"}
        })));
        assert!(is_allowed_read_only_mcp_tool_call(&json!({
            "name": "mcp_weibo_group_qa_query_group_messages",
            "title": "Run mcp_weibo_group_qa_query_group_messages",
            "kind": "other",
            "rawInput": {"page": 1, "size": 50, "toolSummary": "Query recent group messages"}
        })));
        assert!(is_allowed_read_only_mcp_tool_call(&json!({
            "toolCallId": "chatcmpl-tool-1",
            "_meta": {"codebuddy.ai/toolName": "DeferExecuteTool"},
            "rawInput": {
                "toolName": "mcp__weibo_group_qa__query_group_messages",
                "params": {"start": "2026-12-20 00:00:00", "page": 1}
            }
        })));
        assert!(is_allowed_read_only_mcp_tool_call(&json!({
            "_meta": {"codebuddy.ai/toolName": "ToolSearch"},
            "rawInput": {"tool_names": ["mcp__weibo_group_qa__query_group_messages"]}
        })));
        assert!(!is_allowed_read_only_mcp_tool_call(&json!({
            "_meta": {"codebuddy.ai/toolName": "DeferExecuteTool"},
            "rawInput": {
                "toolName": "Bash",
                "params": {"command": "whoami"}
            }
        })));
        assert!(!is_allowed_read_only_mcp_tool_call(&json!({
            "_meta": {"codebuddy.ai/toolName": "DeferExecuteTool"},
            "rawInput": {
                "toolName": "mcp__weibo_group_qa__query_group_messages",
                "params": {"gid": 200}
            }
        })));
        assert!(!is_allowed_read_only_mcp_tool_call(&json!({
            "_meta": {"codebuddy.ai/toolName": "ToolSearch"},
            "rawInput": {"tool_names": ["mcp__weibo_group_qa__query_group_messages", "Bash"]}
        })));
        assert!(!is_allowed_read_only_mcp_tool_call(&json!({
            "title": "query_group_messages",
            "kind": "execute",
            "rawInput": {"command": "calc.exe"}
        })));
        assert!(!is_allowed_read_only_mcp_tool_call(&json!({
            "title": "query_group_messages && rm -rf /",
            "kind": "other"
        })));
        assert!(!is_allowed_read_only_mcp_tool_call(&json!({
            "title": "bash -c query_group_messages",
            "kind": "other"
        })));
        assert!(is_allowed_read_only_mcp_tool_call(&json!({
            "_meta": {"future-vendor/tool_name": "mcp/weibo_group_qa/query_group_messages"},
            "rawInput": {"page": 1, "reasoning": "check messages"}
        })));
        assert!(is_allowed_read_only_mcp_tool_call(&json!({
            "name": "call_mcp_tool",
            "rawInput": {
                "serverName": "weibo_group_qa",
                "toolName": "query_group_messages",
                "arguments": {"page": 1, "size": 20}
            }
        })));
        assert!(!is_allowed_read_only_mcp_tool_call(&json!({
            "name": "call_mcp_tool",
            "rawInput": {
                "serverName": "other_server",
                "toolName": "query_group_messages"
            }
        })));
        assert!(!is_allowed_read_only_mcp_tool_call(&json!({
            "name": "wrapper",
            "rawInput": {
                "toolName": "query_group_messages"
            }
        })));
        assert!(!is_allowed_read_only_mcp_tool_call(&json!({
            "title": "mcp__weibo_group_qa__query_group_messages",
            "kind": "read",
            "locations": [{"path": "cookie.txt"}]
        })));
        assert!(!is_allowed_read_only_mcp_tool_call(&json!({
            "title": "mcp__weibo_group_qa__query_group_messages",
            "kind": "read",
            "rawInput": {"path": "C:/Users/secret.txt"}
        })));
        assert!(!is_allowed_read_only_mcp_tool_call(&Value::Null));

        let opts = json!([
            {"optionId": "deny-1", "kind": "reject_once"},
            {"optionId": "allow-1", "kind": "allow_once"},
            {"optionId": "allow-all", "kind": "allow_always"}
        ]);
        assert_eq!(pick_allow_option_id(&opts).as_deref(), Some("allow-1"));
        assert_eq!(pick_reject_option_id(&opts).as_deref(), Some("deny-1"));
        assert_eq!(
            pick_allow_option_id(&json!([{"optionId": "custom", "kind": "custom"}])),
            None
        );
    }

    #[test]
    fn acp_client_attaches_mcp_denies_terminals_and_enforces_permissions() {
        let node_available = std::process::Command::new("node")
            .arg("--version")
            .output()
            .is_ok_and(|out| out.status.success());
        if !node_available {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let script_path = temp.path().join("fake-acp.cjs");
        let fake_acp_script = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let nextReqId = 100;
const pending = new Map();
let sessionSeq = 0;
const sessionCwds = new Map();
const sessionMcp = new Map();
let clientCaps = null;
let currentModel = 'gemini-4-neon';
let currentEffort = 'low';
let cancelledSessions = new Set();

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function callHost(method, params) {
  const id = nextReqId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    send({ jsonrpc: '2.0', id, method, params });
  });
}

rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const msg = JSON.parse(trimmed);
  if (msg.id != null && !msg.method) {
    const waiter = pending.get(msg.id);
    if (waiter) {
      pending.delete(msg.id);
      if (msg.error) waiter.reject(new Error(msg.error.message));
      else waiter.resolve(msg.result);
    }
    return;
  }
  if (msg.method === 'initialize') {
    clientCaps = msg.params && msg.params.clientCapabilities ? msg.params.clientCapabilities : {};
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } }
      }
    });
  } else if (msg.method === 'session/new') {
    sessionSeq += 1;
    const newSid = 'acp-sess-' + sessionSeq;
    sessionCwds.set(newSid, msg.params && msg.params.cwd ? msg.params.cwd : '');
    sessionMcp.set(newSid, msg.params && msg.params.mcpServers ? msg.params.mcpServers : []);
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: newSid,
        configOptions: [
          {
            id: 'model',
            category: 'model',
            currentValue: currentModel,
            options: [
              { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
              { value: 'gemini-pro', name: 'Gemini Pro' }
            ]
          },
          {
            id: 'thought_level',
            category: 'thought_level',
            currentValue: currentEffort,
            options: [
              { value: 'low', name: 'Low' },
              { value: 'high', name: 'High' }
            ]
          }
        ]
      }
    });
  } else if (msg.method === 'session/set_config_option') {
    if (msg.params.configId === 'model') currentModel = msg.params.value;
    if (msg.params.configId === 'thought_level') currentEffort = msg.params.value;
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        configOptions: [
          {
            id: 'model',
            category: 'model',
            currentValue: currentModel,
            options: [
              { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
              { value: 'gemini-pro', name: 'Gemini Pro' }
            ]
          },
          {
            id: 'thought_level',
            category: 'thought_level',
            currentValue: currentEffort,
            options: [
              { value: 'low', name: 'Low' },
              { value: 'high', name: 'High' }
            ]
          }
        ]
      }
    });
  } else if (msg.method === 'session/cancel') {
    cancelledSessions.add(msg.params.sessionId);
  } else if (msg.method === 'session/prompt') {
    const sid = msg.params.sessionId;
    const promptText = (msg.params.prompt && msg.params.prompt[0] && msg.params.prompt[0].text) || '';
    if (promptText.includes('TOOL_BREAK_MARKDOWN')) {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: '让我先调阅一下聊天记录，看看有没有相关线索。' }
          }
        }
      });
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: sid,
          update: { sessionUpdate: 'tool_call', title: 'query_group_messages' }
        }
      });
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: sid,
          update: { sessionUpdate: 'tool_call_update', title: 'query_group_messages' }
        }
      });
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: '## 证物分析：「血肉苦弱，机械飞升」' }
          }
        }
      });
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
      return;
    }
    if (promptText.includes('SLOW_CANCEL')) {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'partial-' }
          }
        }
      });
      const timer = setInterval(() => {
        if (cancelledSessions.has(sid)) {
          clearInterval(timer);
          send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'cancelled' } });
        }
      }, 20);
      return;
    }
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: { sessionUpdate: 'tool_call', title: 'query_group_messages' }
      }
    });
    const allowedPerm = await callHost('session/request_permission', {
      sessionId: sid,
      toolCall: {
        title: 'mcp__weibo_group_qa__query_group_messages',
        kind: 'read',
        rawInput: { page: 1, size: 50 }
      },
      options: [
        { optionId: 'deny-1', kind: 'reject_once' },
        { optionId: 'allow-1', kind: 'allow_once' }
      ]
    });
    const deniedPerm = await callHost('session/request_permission', {
      sessionId: sid,
      toolCall: {
        title: 'run_shell',
        kind: 'execute',
        rawInput: { command: 'whoami' }
      },
      options: [
        { optionId: 'deny-1', kind: 'reject_once' },
        { optionId: 'allow-1', kind: 'allow_once' }
      ]
    });
    let termDenied = 'no';
    try {
      await callHost('terminal/create', { sessionId: sid, command: 'cmd.exe', args: ['/c', 'echo hi'] });
    } catch (e) {
      termDenied = 'rejected';
    }
    const mcpList = sessionMcp.get(sid) || [];
    const mcpInfo = mcpList[0] ? `${mcpList[0].type}:${mcpList[0].name}:${mcpList[0].url}` : 'none';
    const text = `model=${currentModel},effort=${currentEffort},capsTerminal=${Boolean(clientCaps && clientCaps.terminal)},allow=${allowedPerm.outcome.optionId},deny=${deniedPerm.outcome.optionId},term=${termDenied},mcp=${mcpInfo},cwd=${sessionCwds.get(sid) || ''}`;
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text }
        }
      }
    });
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
  }
});
"#;
        std::fs::write(&script_path, fake_acp_script).unwrap();

        let base_workspace = temp.path().join("workspace");
        let client =
            AcpAgentClient::with_workspace(base_workspace.clone(), Duration::from_secs(60));
        let config = QaAgentRunConfig {
            agent_id: "a-1".to_owned(),
            provider: "acp".to_owned(),
            command_path: format!("node \"{}\"", script_path.to_string_lossy()),
            proxy: String::new(),
            model: "gemini-pro".to_owned(),
            effort: "high".to_owned(),
            timeout_seconds: 30,
        };
        let mcp_cfg = QaMcpServerConfig {
            name: "weibo_group_qa".to_owned(),
            http_url: "http://127.0.0.1:19999/mcp/tok-alpha".to_owned(),
            stdio_command: "weibo-plus".to_owned(),
            stdio_args: vec![
                "--qa-mcp-stdio".to_owned(),
                "http://127.0.0.1:19999/mcp/tok-alpha".to_owned(),
            ],
        };

        let options = client.discover_options(&config).unwrap();
        assert_eq!(options.models.len(), 2);
        assert_eq!(options.efforts.len(), 2);
        assert_eq!(client.active_connection_count(), 1);

        let listener = Arc::new(RecordingListener::new());
        let cancelled = Arc::new(AtomicBool::new(false));
        let result = client
            .run(
                &config,
                "sess-alpha",
                "",
                Some(&mcp_cfg),
                "first question",
                Arc::clone(&listener) as Arc<dyn QaAgentListener>,
                Box::new(|_| {}),
                cancelled,
            )
            .unwrap();
        let alpha_dir = base_workspace.join("sessions").join("sess-alpha");
        let alpha_dir_str = alpha_dir.to_string_lossy();
        assert_eq!(client.active_connection_count(), 1);
        assert!(alpha_dir.is_dir());
        assert!(result.answer.contains("model=gemini-pro"));
        assert!(result.answer.contains("effort=high"));
        assert!(result.answer.contains("capsTerminal=false"));
        assert!(result.answer.contains("allow=allow-1"));
        assert!(result.answer.contains("deny=deny-1"));
        assert!(result.answer.contains("term=rejected"));
        assert!(
            result
                .answer
                .contains("mcp=http:weibo_group_qa:http://127.0.0.1:19999/mcp/tok-alpha")
        );
        assert!(result.answer.contains(&format!("cwd={alpha_dir_str}")));
        assert_eq!(
            listener.tools.lock().unwrap().as_slice(),
            ["query_group_messages"]
        );

        let second_result = client
            .run(
                &config,
                "sess-beta",
                "",
                Some(&mcp_cfg),
                "second session question",
                Arc::new(RecordingListener::new()),
                Box::new(|_| {}),
                Arc::new(AtomicBool::new(false)),
            )
            .unwrap();
        let beta_dir = base_workspace.join("sessions").join("sess-beta");
        let beta_dir_str = beta_dir.to_string_lossy();
        assert!(beta_dir.is_dir());
        assert!(
            second_result
                .answer
                .contains(&format!("cwd={beta_dir_str}"))
        );

        let sanitized = resolve_session_directory(&base_workspace, "../escape/dir");
        assert_eq!(
            sanitized,
            base_workspace.join("sessions").join("___escape_dir")
        );

        let break_listener = Arc::new(RecordingListener::new());
        let break_result = client
            .run(
                &config,
                "sess-alpha",
                &result.external_session_id,
                Some(&mcp_cfg),
                "TOOL_BREAK_MARKDOWN",
                Arc::clone(&break_listener) as Arc<dyn QaAgentListener>,
                Box::new(|_| {}),
                Arc::new(AtomicBool::new(false)),
            )
            .unwrap();
        let expected_break =
            "让我先调阅一下聊天记录，看看有没有相关线索。\n\n## 证物分析：「血肉苦弱，机械飞升」";
        assert_eq!(break_result.answer, expected_break);
        assert_eq!(
            break_listener.deltas.lock().unwrap().concat(),
            expected_break
        );

        let cancel_flag = Arc::new(AtomicBool::new(false));
        let cancel_slot: Arc<Mutex<Option<CancelAction>>> = Arc::new(Mutex::new(None));
        let cancel_slot_ref = Arc::clone(&cancel_slot);
        let cancel_flag_ref = Arc::clone(&cancel_flag);
        let delta_hits = Arc::new(AtomicUsize::new(0));
        let delta_hits_ref = Arc::clone(&delta_hits);

        struct CancelTriggerListener {
            hits: Arc<AtomicUsize>,
            flag: Arc<AtomicBool>,
            slot: Arc<Mutex<Option<CancelAction>>>,
        }
        impl QaAgentListener for CancelTriggerListener {
            fn on_session(&self, _: &str) {}
            fn on_tool_call(&self, _: &str) {}
            fn on_delta(&self, _: &str) {
                self.hits.fetch_add(1, Ordering::Relaxed);
                self.flag.store(true, Ordering::Release);
                if let Some(action) = self.slot.lock().unwrap().clone() {
                    action();
                }
            }
        }

        let cancel_result = client
            .run(
                &config,
                "sess-alpha",
                &result.external_session_id,
                Some(&mcp_cfg),
                "SLOW_CANCEL",
                Arc::new(CancelTriggerListener {
                    hits: delta_hits_ref,
                    flag: cancel_flag_ref,
                    slot: cancel_slot_ref,
                }),
                Box::new(move |action| {
                    *cancel_slot.lock().unwrap() = Some(action);
                }),
                cancel_flag,
            )
            .unwrap();
        assert!(delta_hits.load(Ordering::Relaxed) >= 1);
        assert_eq!(cancel_result.answer, "partial-");

        client.evict(&config);
        assert_eq!(client.active_connection_count(), 0);
    }
}
