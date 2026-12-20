package xyz.fz.weibo.client;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import xyz.fz.weibo.client.exception.WeiboException;

class AcpAgentClientTest {

    private static final QaMcpServerConfig SAMPLE_MCP =
            new QaMcpServerConfig(
                    "weibo_group_qa",
                    "http://127.0.0.1:45678/mcp/token-abc",
                    "java",
                    List.of(
                            "-jar",
                            "weibo-plus.jar",
                            "--qa-mcp-stdio",
                            "http://127.0.0.1:45678/mcp/token-abc"));

    private final ObjectMapper objectMapper = new ObjectMapper();

    @Test
    void build_command_parses_generic_acp_command_and_args(@TempDir Path tempDir) {
        AcpAgentClient client =
                new AcpAgentClient(unusedStarter(), objectMapper, tempDir.resolve("ws"), 900);
        try {
            List<String> agyAcpCmd =
                    client.buildCommand(
                            new QaAgentRunConfig(
                                    "agent-1",
                                    "acp",
                                    "C:/tools/agent.exe acp --dangerously-skip-permissions",
                                    "",
                                    "",
                                    "",
                                    120));
            assertThat(agyAcpCmd)
                    .containsExactly("C:/tools/agent.exe", "acp", "--dangerously-skip-permissions");

            List<String> genericCmd =
                    client.buildCommand(
                            new QaAgentRunConfig(
                                    "agent-2",
                                    "acp",
                                    "\"C:/Program Files/Agent/cli.exe\" --acp",
                                    "",
                                    "",
                                    "",
                                    120));
            assertThat(genericCmd).containsExactly("C:/Program Files/Agent/cli.exe", "--acp");
        } finally {
            client.shutdown();
        }
    }

    @Test
    void build_proxy_environment_only_sets_proxy_when_configured(@TempDir Path tempDir) {
        AcpAgentClient client =
                new AcpAgentClient(unusedStarter(), objectMapper, tempDir.resolve("ws"), 900);
        try {
            assertThat(client.buildProxyEnvironment("")).isEmpty();
            Map<String, String> env = client.buildProxyEnvironment("http://127.0.0.1:7897");
            assertThat(env.get("HTTP_PROXY")).isEqualTo("http://127.0.0.1:7897");
            assertThat(env.get("HTTPS_PROXY")).isEqualTo("http://127.0.0.1:7897");
            assertThat(env.get("NO_PROXY")).contains("localhost");
        } finally {
            client.shutdown();
        }
    }

    @Test
    void run_reuses_persistent_process_attaches_mcp_denies_terminals_and_enforces_permissions(
            @TempDir Path tempDir) {
        AtomicInteger agentBoots = new AtomicInteger(0);
        List<ScriptedAcpBehavior> behaviors = new ArrayList<>();
        HiddenProcessStarter starter =
                (command, cwd, env) -> {
                    agentBoots.incrementAndGet();
                    ScriptedAcpBehavior behavior =
                            new ScriptedAcpBehavior(true, true, false, false);
                    behaviors.add(behavior);
                    return InMemoryAcpProcess.start(objectMapper, behavior);
                };

        AcpAgentClient client =
                new AcpAgentClient(starter, objectMapper, tempDir.resolve("ws"), 900);
        try {
            QaAgentRunConfig config =
                    new QaAgentRunConfig(
                            "agent-1",
                            "acp",
                            "fake-acp",
                            "",
                            "Gemini 4 Neon (Medium)",
                            "medium",
                            30);

            QaAgentOptions options = client.discoverOptions(config);
            assertThat(options.models())
                    .extracting(QaAgentOption::name)
                    .containsExactly("Gemini 4 Neon (Medium)", "Gemini 4 Neon (High)");
            assertThat(options.efforts()).extracting(QaAgentOption::value).contains("medium");
            assertThat(client.activeConnectionCount()).isEqualTo(1);

            QaAgentRunConfig unsavedProbe = QaAgentRunConfig.forProbe("acp", "fake-acp", "", 30);
            QaAgentOptions probed = client.discoverOptions(unsavedProbe);
            assertThat(probed.models()).hasSize(2);
            assertThat(client.activeConnectionCount()).isEqualTo(1);

            RecordingListener listener = new RecordingListener();
            QaCancelToken firstToken = new QaCancelToken();
            QaAgentResult first =
                    client.run(config, "local-1", "", "第一轮测试", SAMPLE_MCP, listener, firstToken);
            assertThat(first.externalSessionId()).isEqualTo("acp-sess-2");
            assertThat(first.answer())
                    .contains("模型=neon-medium")
                    .contains("MCP=ALLOW")
                    .contains("SHELL=DENY")
                    .contains("TERM=-32601");
            assertThat(listener.sessions).containsExactly("acp-sess-2");
            assertThat(listener.tools).contains("query_group_messages");
            assertThat(listener.deltas).isNotEmpty();

            ScriptedAcpBehavior mainBehavior = behaviors.get(0);
            assertThat(mainBehavior.clientCapabilities.path("terminal").asBoolean(false)).isFalse();
            JsonNode attachedMcp = mainBehavior.newSessionMcpServers.get(1);
            assertThat(attachedMcp).hasSize(1);
            assertThat(attachedMcp.get(0).path("type").asText()).isEqualTo("http");
            assertThat(attachedMcp.get(0).path("name").asText()).isEqualTo("weibo_group_qa");
            assertThat(attachedMcp.get(0).path("url").asText()).isEqualTo(SAMPLE_MCP.httpUrl());

            firstToken.cancel();
            QaAgentResult second =
                    client.run(
                            config,
                            "local-1",
                            first.externalSessionId(),
                            "第二轮续聊",
                            SAMPLE_MCP,
                            listener,
                            new QaCancelToken());
            assertThat(second.externalSessionId()).isEqualTo("acp-sess-2");
            assertThat(second.answer()).contains("续聊=第二轮续聊");
            assertThat(agentBoots.get()).isEqualTo(2);

            QaAgentRunConfig unknownModel =
                    new QaAgentRunConfig("agent-1", "acp", "fake-acp", "", "bad-model", "", 30);
            assertThatThrownBy(() ->
                            client.run(
                                    unknownModel,
                                    "local-unknown",
                                    "",
                                    "测试未知模型",
                                    SAMPLE_MCP,
                                    listener,
                                    new QaCancelToken()))
                    .isInstanceOf(WeiboException.class)
                    .hasMessageContaining("Gemini 4 Neon (Medium)");

            QaAgentRunConfig secondAgentConfig =
                    new QaAgentRunConfig("agent-2", "acp", "fake-acp", "", "", "", 30);
            client.discoverOptions(secondAgentConfig);
            assertThat(client.activeConnectionCount()).isEqualTo(2);

            client.evict("agent-1");
            assertThat(client.activeConnectionCount()).isEqualTo(1);
            client.evict("agent-2");
            assertThat(client.activeConnectionCount()).isZero();
        } finally {
            client.shutdown();
        }
    }

    @Test
    void run_falls_back_to_stdio_mcp_and_reuses_live_session_without_load_session_capability(
            @TempDir Path tempDir) {
        AtomicInteger agentBoots = new AtomicInteger(0);
        ScriptedAcpBehavior behavior = new ScriptedAcpBehavior(false, false, false, false);
        HiddenProcessStarter starter =
                (command, cwd, env) -> {
                    agentBoots.incrementAndGet();
                    return InMemoryAcpProcess.start(objectMapper, behavior);
                };

        AcpAgentClient client =
                new AcpAgentClient(starter, objectMapper, tempDir.resolve("ws"), 900);
        try {
            QaAgentRunConfig config =
                    new QaAgentRunConfig("agent-no-load", "acp", "fake-acp", "", "", "", 30);
            RecordingListener listener = new RecordingListener();

            QaAgentResult first =
                    client.run(
                            config,
                            "local-no-load",
                            "",
                            "第一轮",
                            SAMPLE_MCP,
                            listener,
                            new QaCancelToken());
            QaAgentResult second =
                    client.run(
                            config,
                            "local-no-load",
                            first.externalSessionId(),
                            "第二轮",
                            SAMPLE_MCP,
                            listener,
                            new QaCancelToken());

            assertThat(second.externalSessionId()).isEqualTo(first.externalSessionId());
            assertThat(second.answer()).contains("续聊=第二轮");
            assertThat(agentBoots.get()).isEqualTo(1);

            JsonNode attachedMcp = behavior.newSessionMcpServers.get(0);
            assertThat(attachedMcp).hasSize(1);
            assertThat(attachedMcp.get(0).has("type")).isFalse();
            assertThat(attachedMcp.get(0).path("name").asText()).isEqualTo("weibo_group_qa");
            assertThat(attachedMcp.get(0).path("command").asText()).isEqualTo("java");
            assertThat(attachedMcp.get(0).path("args").get(2).asText()).isEqualTo("--qa-mcp-stdio");
            assertThat(attachedMcp.get(0).path("env").isArray()).isTrue();
        } finally {
            client.shutdown();
        }
    }

    @Test
    void run_suppresses_replay_on_session_load_and_falls_back_when_load_fails(
            @TempDir Path tempDir) {
        HiddenProcessStarter starter =
                (command, cwd, env) ->
                        InMemoryAcpProcess.start(
                                objectMapper, new ScriptedAcpBehavior(true, true, false, false));

        AcpAgentClient client =
                new AcpAgentClient(starter, objectMapper, tempDir.resolve("ws"), 900);
        try {
            QaAgentRunConfig config =
                    new QaAgentRunConfig("agent-load", "acp", "fake-acp", "", "", "", 30);
            RecordingListener loadedListener = new RecordingListener();

            QaAgentResult resumed =
                    client.run(
                            config,
                            "local-load-1",
                            "persisted-ok",
                            "追问",
                            SAMPLE_MCP,
                            loadedListener,
                            new QaCancelToken());
            assertThat(resumed.externalSessionId()).isEqualTo("persisted-ok");
            assertThat(loadedListener.deltas).noneMatch(delta -> delta.contains("HISTORY_REPLAY"));
            assertThat(resumed.answer()).contains("续聊=追问");

            RecordingListener fallbackListener = new RecordingListener();
            QaAgentResult fellBack =
                    client.run(
                            config,
                            "local-load-2",
                            "missing-session",
                            "新问",
                            SAMPLE_MCP,
                            fallbackListener,
                            new QaCancelToken());
            assertThat(fellBack.externalSessionId()).isEqualTo("acp-sess-1");
            assertThat(fellBack.answer()).contains("模型=neon-high").contains("TERM=-32601");
        } finally {
            client.shutdown();
        }
    }

    @Test
    void run_supports_legacy_models_fallback_response_and_auth_error_mapping(
            @TempDir Path tempDir) {
        HiddenProcessStarter starter =
                (command, cwd, env) ->
                        InMemoryAcpProcess.start(
                                objectMapper, new ScriptedAcpBehavior(true, false, true, false));

        AcpAgentClient client =
                new AcpAgentClient(starter, objectMapper, tempDir.resolve("ws"), 900);
        try {
            QaAgentRunConfig config =
                    new QaAgentRunConfig(
                            "agent-legacy", "acp", "fake-acp", "", "Legacy Two", "", 30);
            RecordingListener listener = new RecordingListener();

            QaAgentResult result =
                    client.run(
                            config,
                            "local-legacy",
                            "",
                            "FALLBACK_ONLY",
                            SAMPLE_MCP,
                            listener,
                            new QaCancelToken());
            assertThat(result.answer()).isEqualTo("兜底回答:legacy-2");
            assertThat(listener.deltas).containsExactly("兜底回答:legacy-2");

            assertThatThrownBy(() ->
                            client.run(
                                    config,
                                    "local-auth-fail",
                                    "auth-fail-session",
                                    "问",
                                    SAMPLE_MCP,
                                    listener,
                                    new QaCancelToken()))
                    .isInstanceOf(WeiboException.class)
                    .hasMessageContaining("尚未登录");
        } finally {
            client.shutdown();
        }
    }

    @Test
    void run_sends_session_cancel_and_pre_cancelled_token_returns_without_booting(
            @TempDir Path tempDir) {
        AtomicInteger boots = new AtomicInteger(0);
        HiddenProcessStarter starter =
                (command, cwd, env) -> {
                    boots.incrementAndGet();
                    return InMemoryAcpProcess.start(
                            objectMapper, new ScriptedAcpBehavior(true, false, false, false));
                };

        AcpAgentClient client =
                new AcpAgentClient(starter, objectMapper, tempDir.resolve("ws"), 900);
        try {
            QaAgentRunConfig config =
                    new QaAgentRunConfig("agent-cancel", "acp", "fake-acp", "", "", "", 30);

            QaCancelToken preCancelled = new QaCancelToken();
            preCancelled.cancel();
            QaAgentResult skipped =
                    client.run(
                            config,
                            "local-pre",
                            "ext-pre",
                            "跳过",
                            SAMPLE_MCP,
                            new RecordingListener(),
                            preCancelled);
            assertThat(skipped.externalSessionId()).isEqualTo("ext-pre");
            assertThat(skipped.answer()).isEmpty();
            assertThat(boots.get()).isZero();

            QaCancelToken liveToken = new QaCancelToken();
            QaAgentListener listener =
                    new QaAgentListener() {
                        @Override
                        public void onSession(String externalSessionId) {}

                        @Override
                        public void onToolCall(String toolName) {}

                        @Override
                        public void onDelta(String delta) {
                            liveToken.cancel();
                        }
                    };

            QaAgentResult cancelled =
                    client.run(
                            config,
                            "local-cancel",
                            "",
                            "CANCEL_ME",
                            SAMPLE_MCP,
                            listener,
                            liveToken);
            assertThat(liveToken.isCancelled()).isTrue();
            assertThat(cancelled.answer()).contains("正在思考");
            assertThat(client.activeConnectionCount()).isEqualTo(1);
        } finally {
            client.shutdown();
        }
    }

    @Test
    void crash_reports_stderr_and_evicts_dead_connection_and_idle_reaper_cleans_up(
            @TempDir Path tempDir) {
        AtomicBoolean crashOnPrompt = new AtomicBoolean(true);
        HiddenProcessStarter starter =
                (command, cwd, env) ->
                        InMemoryAcpProcess.start(
                                objectMapper,
                                new ScriptedAcpBehavior(true, false, false, crashOnPrompt.get()));

        AcpAgentClient client =
                new AcpAgentClient(starter, objectMapper, tempDir.resolve("ws"), 30);
        try {
            QaAgentRunConfig config =
                    new QaAgentRunConfig("agent-crash", "acp", "fake-acp", "", "", "", 30);

            assertThatThrownBy(() ->
                            client.run(
                                    config,
                                    "local-crash",
                                    "",
                                    "CRASH_NOW",
                                    SAMPLE_MCP,
                                    new RecordingListener(),
                                    new QaCancelToken()))
                    .isInstanceOf(WeiboException.class)
                    .hasMessageContaining("ACP 进程意外退出")
                    .hasMessageContaining("fatal-stderr-trace");
            assertThat(client.activeConnectionCount()).isZero();

            crashOnPrompt.set(false);
            client.discoverOptions(config);
            assertThat(client.activeConnectionCount()).isEqualTo(1);

            client.evictIdleConnectionsAt(System.currentTimeMillis() + 60_000L);
            assertThat(client.activeConnectionCount()).isZero();
        } finally {
            client.shutdown();
        }
    }

    @Test
    void run_isolates_working_directory_per_session_for_new_and_load(@TempDir Path tempDir) {
        Path baseWs = tempDir.resolve("ws");
        ScriptedAcpBehavior behavior = new ScriptedAcpBehavior(true, true, false, false);
        HiddenProcessStarter starter =
                (command, cwd, env) -> InMemoryAcpProcess.start(objectMapper, behavior);

        AcpAgentClient client = new AcpAgentClient(starter, objectMapper, baseWs, 900);
        try {
            QaAgentRunConfig config =
                    new QaAgentRunConfig("agent-iso", "acp", "fake-acp", "", "", "", 30);

            client.discoverOptions(config);
            client.run(
                    config,
                    "sess-alpha",
                    "",
                    "第一会话",
                    SAMPLE_MCP,
                    new RecordingListener(),
                    new QaCancelToken());
            client.run(
                    config,
                    "sess-beta",
                    "",
                    "第二会话",
                    SAMPLE_MCP,
                    new RecordingListener(),
                    new QaCancelToken());
            client.run(
                    config,
                    "sess-gamma",
                    "persisted-ok",
                    "恢复第三会话",
                    SAMPLE_MCP,
                    new RecordingListener(),
                    new QaCancelToken());

            Path alphaDir = baseWs.resolve("sessions").resolve("sess-alpha").toAbsolutePath();
            Path betaDir = baseWs.resolve("sessions").resolve("sess-beta").toAbsolutePath();
            Path gammaDir = baseWs.resolve("sessions").resolve("sess-gamma").toAbsolutePath();

            assertThat(behavior.newSessionCwds)
                    .containsExactly(
                            baseWs.toAbsolutePath().toString(),
                            alphaDir.toString(),
                            betaDir.toString());
            assertThat(behavior.loadSessionCwds).containsExactly(gammaDir.toString());
            assertThat(behavior.loadSessionMcpServers.get(0).get(0).path("url").asText())
                    .isEqualTo(SAMPLE_MCP.httpUrl());
            assertThat(alphaDir).isDirectory();
            assertThat(betaDir).isDirectory();
            assertThat(gammaDir).isDirectory();

            Path sanitized = AcpConnection.resolveSessionDirectory(baseWs, "../escape/dir");
            assertThat(sanitized.getParent()).isEqualTo(baseWs.resolve("sessions"));
            assertThat(sanitized.getFileName().toString()).isEqualTo("___escape_dir");
        } finally {
            client.shutdown();
        }
    }

    @Test
    void run_inserts_paragraph_break_after_tool_calls_without_duplicating_newlines(
            @TempDir Path tempDir) {
        HiddenProcessStarter starter =
                (command, cwd, env) ->
                        InMemoryAcpProcess.start(
                                objectMapper, new ScriptedAcpBehavior(true, false, false, false));

        AcpAgentClient client =
                new AcpAgentClient(starter, objectMapper, tempDir.resolve("ws"), 900);
        try {
            QaAgentRunConfig config =
                    new QaAgentRunConfig("agent-break", "acp", "fake-acp", "", "", "", 30);
            RecordingListener listener = new RecordingListener();

            QaAgentResult result =
                    client.run(
                            config,
                            "local-break",
                            "",
                            "TOOL_BREAK_MARKDOWN",
                            SAMPLE_MCP,
                            listener,
                            new QaCancelToken());

            String expected =
                    "让我先调阅一下聊天记录，看看有没有相关线索。\n\n"
                            + "让我再补充查证一下。\n\n"
                            + "## 证物分析：「血肉苦弱，机械飞升」\n\n"
                            + "补充说明";
            assertThat(result.answer()).isEqualTo(expected);
            assertThat(String.join("", listener.deltas)).isEqualTo(expected);
            assertThat(AcpConnection.paragraphBreakSeparator("前文。", "## 标题")).isEqualTo("\n\n");
            assertThat(AcpConnection.paragraphBreakSeparator("前文。\n", "## 标题")).isEqualTo("\n");
            assertThat(AcpConnection.paragraphBreakSeparator("前文。\r\n", "## 标题")).isEqualTo("\n");
            assertThat(AcpConnection.paragraphBreakSeparator("前文。", "\n## 标题")).isEqualTo("\n");
            assertThat(AcpConnection.paragraphBreakSeparator("前文。", "\r\n## 标题")).isEqualTo("\n");
            assertThat(AcpConnection.paragraphBreakSeparator("前文。\n\n", "## 标题")).isEmpty();
            assertThat(AcpConnection.paragraphBreakSeparator("前文。\r\n\r\n", "## 标题")).isEmpty();
            assertThat(AcpConnection.paragraphBreakSeparator("前文。\n", "\n## 标题")).isEmpty();
            assertThat(AcpConnection.paragraphBreakSeparator("前文。", "\n\n## 标题")).isEmpty();
        } finally {
            client.shutdown();
        }
    }

    private HiddenProcessStarter unusedStarter() {
        return (command, cwd, env) -> {
            throw new IOException("unexpected process start");
        };
    }

    private static final class RecordingListener implements QaAgentListener {

        private final List<String> sessions = new ArrayList<>();
        private final List<String> tools = new ArrayList<>();
        private final List<String> deltas = new ArrayList<>();

        @Override
        public void onSession(String externalSessionId) {
            sessions.add(externalSessionId);
        }

        @Override
        public void onToolCall(String toolName) {
            tools.add(toolName);
        }

        @Override
        public void onDelta(String delta) {
            deltas.add(delta);
        }
    }

    private static final class BytePipe {

        private static final byte[] EOF = new byte[0];

        private final BlockingQueue<byte[]> queue = new LinkedBlockingQueue<>();
        private final AtomicBoolean closed = new AtomicBoolean(false);
        private final OutputStream out =
                new OutputStream() {
                    @Override
                    public void write(int b) throws IOException {
                        write(new byte[] {(byte) b}, 0, 1);
                    }

                    @Override
                    public void write(byte[] b, int off, int len) throws IOException {
                        if (closed.get()) {
                            throw new IOException("pipe closed");
                        }
                        if (len == 0) {
                            return;
                        }
                        byte[] copy = new byte[len];
                        System.arraycopy(b, off, copy, 0, len);
                        queue.offer(copy);
                    }

                    @Override
                    public void close() {
                        closePipe();
                    }
                };
        private final InputStream in =
                new InputStream() {
                    private byte[] current;
                    private int pos;
                    private boolean eof;

                    @Override
                    public int read() throws IOException {
                        byte[] single = new byte[1];
                        int n = read(single, 0, 1);
                        return n == -1 ? -1 : single[0] & 0xFF;
                    }

                    @Override
                    public int read(byte[] b, int off, int len) throws IOException {
                        if (eof) {
                            return -1;
                        }
                        while (current == null || pos >= current.length) {
                            try {
                                byte[] next = queue.take();
                                if (next.length == 0) {
                                    eof = true;
                                    return -1;
                                }
                                current = next;
                                pos = 0;
                            } catch (InterruptedException e) {
                                Thread.currentThread().interrupt();
                                throw new IOException("interrupted", e);
                            }
                        }
                        int count = Math.min(len, current.length - pos);
                        System.arraycopy(current, pos, b, off, count);
                        pos += count;
                        return count;
                    }
                };

        private OutputStream outputStream() {
            return out;
        }

        private InputStream inputStream() {
            return in;
        }

        private void closePipe() {
            if (closed.compareAndSet(false, true)) {
                queue.offer(EOF);
            }
        }
    }

    private static final class InMemoryAcpProcess implements HiddenProcess {

        private final BytePipe clientToServer = new BytePipe();
        private final BytePipe serverToClient = new BytePipe();
        private final BytePipe serverErr = new BytePipe();
        private final AtomicBoolean alive = new AtomicBoolean(true);

        private InMemoryAcpProcess() {}

        private static InMemoryAcpProcess start(ObjectMapper mapper, ScriptedAcpBehavior behavior) {
            InMemoryAcpProcess proc = new InMemoryAcpProcess();
            Thread.ofPlatform()
                    .daemon()
                    .name("fake-acp-server")
                    .start(() -> proc.runLoop(mapper, behavior));
            return proc;
        }

        private void runLoop(ObjectMapper mapper, ScriptedAcpBehavior behavior) {
            BlockingQueue<JsonNode> incomingResponses = new LinkedBlockingQueue<>();
            AtomicBoolean cancelled = new AtomicBoolean(false);
            CountDownLatch cancelSignal = new CountDownLatch(1);
            Thread reader =
                    Thread.ofPlatform()
                            .daemon()
                            .name("fake-acp-reader")
                            .start(() -> {
                                try (BufferedReader br =
                                        new BufferedReader(
                                                new InputStreamReader(
                                                        clientToServer.inputStream(),
                                                        StandardCharsets.UTF_8))) {
                                    String line;
                                    while ((line = br.readLine()) != null) {
                                        JsonNode msg = mapper.readTree(line);
                                        if (msg.has("method")) {
                                            String method = msg.path("method").asText("");
                                            if ("session/cancel".equals(method)) {
                                                cancelled.set(true);
                                                cancelSignal.countDown();
                                            } else {
                                                Thread.ofPlatform()
                                                        .daemon()
                                                        .name("fake-acp-handler")
                                                        .start(() ->
                                                                behavior.handle(
                                                                        mapper,
                                                                        msg,
                                                                        this,
                                                                        incomingResponses,
                                                                        cancelled,
                                                                        cancelSignal));
                                            }
                                        } else if (msg.has("id")) {
                                            incomingResponses.offer(msg);
                                        }
                                    }
                                } catch (IOException ignored) {
                                    return;
                                }
                            });
            try {
                reader.join();
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            } finally {
                destroyTree();
            }
        }

        synchronized void sendJson(ObjectMapper mapper, ObjectNode payload) throws IOException {
            byte[] line =
                    (mapper.writeValueAsString(payload) + "\n").getBytes(StandardCharsets.UTF_8);
            serverToClient.outputStream().write(line);
            serverToClient.outputStream().flush();
        }

        synchronized void writeStderr(String text) throws IOException {
            serverErr.outputStream().write((text + "\n").getBytes(StandardCharsets.UTF_8));
            serverErr.outputStream().flush();
        }

        @Override
        public OutputStream stdin() {
            return clientToServer.outputStream();
        }

        @Override
        public InputStream stdout() {
            return serverToClient.inputStream();
        }

        @Override
        public InputStream stderr() {
            return serverErr.inputStream();
        }

        @Override
        public boolean isAlive() {
            return alive.get();
        }

        @Override
        public long pid() {
            return 42L;
        }

        @Override
        public void destroyTree() {
            if (!alive.compareAndSet(true, false)) {
                return;
            }
            serverToClient.closePipe();
            serverErr.closePipe();
            clientToServer.closePipe();
        }
    }

    private static final class ScriptedAcpBehavior {

        private final boolean loadSessionSupported;
        private final boolean httpMcpSupported;
        private final boolean legacyModelsMode;
        private final boolean crashOnPrompt;
        private final AtomicInteger sessionSeq = new AtomicInteger(0);
        private final AtomicInteger serverReqId = new AtomicInteger(100);
        private final Map<String, String> sessionModels = new HashMap<>();
        private final Map<String, Integer> sessionTurns = new HashMap<>();
        private final List<String> newSessionCwds = new ArrayList<>();
        private final List<String> loadSessionCwds = new ArrayList<>();
        private final List<JsonNode> newSessionMcpServers = new ArrayList<>();
        private final List<JsonNode> loadSessionMcpServers = new ArrayList<>();
        private volatile JsonNode clientCapabilities;

        private ScriptedAcpBehavior(
                boolean loadSessionSupported,
                boolean httpMcpSupported,
                boolean legacyModelsMode,
                boolean crashOnPrompt) {
            this.loadSessionSupported = loadSessionSupported;
            this.httpMcpSupported = httpMcpSupported;
            this.legacyModelsMode = legacyModelsMode;
            this.crashOnPrompt = crashOnPrompt;
        }

        private void handle(
                ObjectMapper mapper,
                JsonNode msg,
                InMemoryAcpProcess proc,
                BlockingQueue<JsonNode> responses,
                AtomicBoolean cancelled,
                CountDownLatch cancelSignal) {
            String method = msg.path("method").asText("");
            JsonNode id = msg.get("id");
            JsonNode params = msg.path("params");
            try {
                switch (method) {
                    case "initialize" -> handleInitialize(mapper, proc, id, params);
                    case "session/new" -> handleSessionNew(mapper, proc, id, params);
                    case "session/load" -> handleSessionLoad(mapper, proc, id, params);
                    case "session/set_config_option" -> handleSetConfig(mapper, proc, id, params);
                    case "session/set_model" -> handleSetLegacyModel(mapper, proc, id, params);
                    case "session/prompt" ->
                            handlePrompt(
                                    mapper, proc, id, params, responses, cancelled, cancelSignal);
                    default -> sendError(mapper, proc, id, -32601, "Method not found: " + method);
                }
            } catch (Exception ignored) {
                proc.destroyTree();
            }
        }

        private void handleInitialize(
                ObjectMapper mapper, InMemoryAcpProcess proc, JsonNode id, JsonNode params)
                throws IOException {
            this.clientCapabilities = params.path("clientCapabilities");
            ObjectNode result = mapper.createObjectNode();
            result.put("protocolVersion", 1);
            ObjectNode agentCaps = result.putObject("agentCapabilities");
            agentCaps.put("loadSession", loadSessionSupported);
            agentCaps.putObject("mcpCapabilities").put("http", httpMcpSupported);
            sendResult(mapper, proc, id, result);
        }

        private void handleSessionNew(
                ObjectMapper mapper, InMemoryAcpProcess proc, JsonNode id, JsonNode params)
                throws IOException {
            newSessionCwds.add(params.path("cwd").asText(""));
            newSessionMcpServers.add(params.path("mcpServers"));
            String sessionId = "acp-sess-" + sessionSeq.incrementAndGet();
            sessionModels.put(sessionId, legacyModelsMode ? "legacy-1" : "neon-high");
            sessionTurns.put(sessionId, 0);
            ObjectNode result = mapper.createObjectNode();
            result.put("sessionId", sessionId);
            if (legacyModelsMode) {
                ObjectNode models = result.putObject("models");
                models.put("currentModelId", "legacy-1");
                ArrayNode available = models.putArray("availableModels");
                available.addObject().put("modelId", "legacy-1").put("name", "Legacy One");
                available.addObject().put("modelId", "legacy-2").put("name", "Legacy Two");
            } else {
                result.set("configOptions", buildConfigOptions(mapper, "neon-high", "medium"));
            }
            sendResult(mapper, proc, id, result);
        }

        private void handleSessionLoad(
                ObjectMapper mapper, InMemoryAcpProcess proc, JsonNode id, JsonNode params)
                throws IOException {
            loadSessionCwds.add(params.path("cwd").asText(""));
            loadSessionMcpServers.add(params.path("mcpServers"));
            String sessionId = params.path("sessionId").asText("");
            if ("auth-fail-session".equals(sessionId)) {
                sendError(mapper, proc, id, -32001, "Authentication required");
                return;
            }
            if ("missing-session".equals(sessionId)) {
                sendError(mapper, proc, id, -32002, "Session not found");
                return;
            }
            sendTextChunk(mapper, proc, sessionId, "HISTORY_REPLAY");
            sessionModels.putIfAbsent(sessionId, "neon-high");
            sessionTurns.putIfAbsent(sessionId, 1);
            ObjectNode result = mapper.createObjectNode();
            result.set("configOptions", buildConfigOptions(mapper, "neon-high", "medium"));
            sendResult(mapper, proc, id, result);
        }

        private void handleSetConfig(
                ObjectMapper mapper, InMemoryAcpProcess proc, JsonNode id, JsonNode params)
                throws IOException {
            String sessionId = params.path("sessionId").asText("");
            String value = params.path("value").asText("");
            if ("model".equals(params.path("configId").asText(""))) {
                sessionModels.put(sessionId, value);
            }
            ObjectNode result = mapper.createObjectNode();
            result.set(
                    "configOptions",
                    buildConfigOptions(
                            mapper, sessionModels.getOrDefault(sessionId, "neon-high"), "medium"));
            sendResult(mapper, proc, id, result);
        }

        private void handleSetLegacyModel(
                ObjectMapper mapper, InMemoryAcpProcess proc, JsonNode id, JsonNode params)
                throws IOException {
            sessionModels.put(
                    params.path("sessionId").asText(""), params.path("modelId").asText(""));
            sendResult(mapper, proc, id, mapper.createObjectNode());
        }

        private void handlePrompt(
                ObjectMapper mapper,
                InMemoryAcpProcess proc,
                JsonNode id,
                JsonNode params,
                BlockingQueue<JsonNode> responses,
                AtomicBoolean cancelled,
                CountDownLatch cancelSignal)
                throws Exception {
            String sessionId = params.path("sessionId").asText("");
            String prompt = params.path("prompt").path(0).path("text").asText("");

            if (crashOnPrompt && prompt.contains("CRASH_NOW")) {
                proc.writeStderr("fatal-stderr-trace");
                TimeUnit.MILLISECONDS.sleep(30L);
                proc.destroyTree();
                return;
            }
            if (prompt.contains("CANCEL_ME")) {
                sendTextChunk(mapper, proc, sessionId, "正在思考...");
                cancelSignal.await(5, TimeUnit.SECONDS);
                ObjectNode result = mapper.createObjectNode();
                result.put("stopReason", cancelled.get() ? "cancelled" : "end_turn");
                sendResult(mapper, proc, id, result);
                return;
            }
            if (prompt.contains("TOOL_BREAK_MARKDOWN")) {
                sendToolCall(mapper, proc, sessionId, "initial_lookup");
                sendTextChunk(mapper, proc, sessionId, "让我先调阅一下聊天记录，看看有没有相关线索。");
                sendToolCall(mapper, proc, sessionId, "first_lookup");
                sendToolCallUpdate(mapper, proc, sessionId, "first_lookup");
                sendTextChunk(mapper, proc, sessionId, "让我再补充查证一下。\n");
                sendToolCall(mapper, proc, sessionId, "second_lookup");
                sendTextChunk(mapper, proc, sessionId, "## 证物分析：「血肉苦弱，机械飞升」");
                sendToolCall(mapper, proc, sessionId, "third_lookup");
                sendTextChunk(mapper, proc, sessionId, "\n\n补充说明");
                ObjectNode result = mapper.createObjectNode();
                result.put("stopReason", "end_turn");
                sendResult(mapper, proc, id, result);
                return;
            }
            if (prompt.contains("FALLBACK_ONLY")) {
                ObjectNode result = mapper.createObjectNode();
                result.put("response", "兜底回答:" + sessionModels.getOrDefault(sessionId, "legacy-1"));
                sendResult(mapper, proc, id, result);
                return;
            }

            int turn = sessionTurns.merge(sessionId, 1, Integer::sum);
            if (turn == 1) {
                sendToolCall(mapper, proc, sessionId, "query_group_messages");
                JsonNode mcpPermResp =
                        callClient(
                                mapper,
                                proc,
                                responses,
                                "session/request_permission",
                                buildPermissionParams(
                                        mapper,
                                        sessionId,
                                        "read",
                                        "mcp__weibo_group_qa__query_group_messages"));
                String mcpDecision =
                        "allow-once"
                                        .equals(
                                                mcpPermResp
                                                        .path("result")
                                                        .path("outcome")
                                                        .path("optionId")
                                                        .asText())
                                ? "ALLOW"
                                : "DENY";

                JsonNode shellPermResp =
                        callClient(
                                mapper,
                                proc,
                                responses,
                                "session/request_permission",
                                buildPermissionParams(
                                        mapper, sessionId, "execute", "run_shell_command"));
                String shellDecision =
                        "reject-once"
                                        .equals(
                                                shellPermResp
                                                        .path("result")
                                                        .path("outcome")
                                                        .path("optionId")
                                                        .asText())
                                ? "DENY"
                                : "ALLOW";

                ObjectNode createParams = mapper.createObjectNode();
                createParams.put("sessionId", sessionId);
                createParams.put("command", "curl.exe");
                JsonNode createResp =
                        callClient(mapper, proc, responses, "terminal/create", createParams);
                int termErrorCode = createResp.path("error").path("code").asInt(0);

                sendTextChunk(
                        mapper,
                        proc,
                        sessionId,
                        "模型="
                                + sessionModels.getOrDefault(sessionId, "neon-high")
                                + "，MCP="
                                + mcpDecision
                                + "，SHELL="
                                + shellDecision
                                + "，TERM="
                                + termErrorCode);
            } else {
                sendTextChunk(mapper, proc, sessionId, "续聊=" + prompt);
            }
            ObjectNode result = mapper.createObjectNode();
            result.put("stopReason", "end_turn");
            sendResult(mapper, proc, id, result);
        }

        private JsonNode callClient(
                ObjectMapper mapper,
                InMemoryAcpProcess proc,
                BlockingQueue<JsonNode> responses,
                String method,
                ObjectNode params)
                throws Exception {
            int reqId = serverReqId.incrementAndGet();
            ObjectNode req = mapper.createObjectNode();
            req.put("jsonrpc", "2.0");
            req.put("id", reqId);
            req.put("method", method);
            req.set("params", params);
            proc.sendJson(mapper, req);
            return responses.poll(5, TimeUnit.SECONDS);
        }

        private ObjectNode buildPermissionParams(
                ObjectMapper mapper, String sessionId, String kind, String title) {
            ObjectNode params = mapper.createObjectNode();
            params.put("sessionId", sessionId);
            ObjectNode toolCall = params.putObject("toolCall");
            toolCall.put("kind", kind);
            toolCall.put("title", title);
            ArrayNode options = params.putArray("options");
            options.addObject().put("optionId", "allow-once").put("kind", "allow_once");
            options.addObject().put("optionId", "reject-once").put("kind", "reject_once");
            return params;
        }

        private ArrayNode buildConfigOptions(
                ObjectMapper mapper, String currentModel, String currentEffort) {
            ArrayNode options = mapper.createArrayNode();
            ObjectNode modelOpt = options.addObject();
            modelOpt.put("id", "model");
            modelOpt.put("category", "model");
            modelOpt.put("currentValue", currentModel);
            ArrayNode modelChoices = modelOpt.putArray("options");
            modelChoices
                    .addObject()
                    .put("value", "neon-medium")
                    .put("name", "Gemini 4 Neon (Medium)");
            modelChoices.addObject().put("value", "neon-high").put("name", "Gemini 4 Neon (High)");

            ObjectNode effortOpt = options.addObject();
            effortOpt.put("id", "thought_level");
            effortOpt.put("category", "thought_level");
            effortOpt.put("currentValue", currentEffort);
            ArrayNode effortChoices = effortOpt.putArray("options");
            effortChoices.addObject().put("value", "low").put("name", "Low");
            effortChoices.addObject().put("value", "medium").put("name", "Medium");
            effortChoices.addObject().put("value", "high").put("name", "High");
            return options;
        }

        private void sendTextChunk(
                ObjectMapper mapper, InMemoryAcpProcess proc, String sessionId, String text)
                throws IOException {
            ObjectNode notif = mapper.createObjectNode();
            notif.put("jsonrpc", "2.0");
            notif.put("method", "session/update");
            ObjectNode params = notif.putObject("params");
            params.put("sessionId", sessionId);
            ObjectNode update = params.putObject("update");
            update.put("sessionUpdate", "agent_message_chunk");
            update.putObject("content").put("type", "text").put("text", text);
            proc.sendJson(mapper, notif);
        }

        private void sendToolCall(
                ObjectMapper mapper, InMemoryAcpProcess proc, String sessionId, String title)
                throws IOException {
            sendToolUpdate(mapper, proc, sessionId, "tool_call", title);
        }

        private void sendToolCallUpdate(
                ObjectMapper mapper, InMemoryAcpProcess proc, String sessionId, String title)
                throws IOException {
            sendToolUpdate(mapper, proc, sessionId, "tool_call_update", title);
        }

        private void sendToolUpdate(
                ObjectMapper mapper,
                InMemoryAcpProcess proc,
                String sessionId,
                String kind,
                String title)
                throws IOException {
            ObjectNode notif = mapper.createObjectNode();
            notif.put("jsonrpc", "2.0");
            notif.put("method", "session/update");
            ObjectNode params = notif.putObject("params");
            params.put("sessionId", sessionId);
            ObjectNode update = params.putObject("update");
            update.put("sessionUpdate", kind);
            update.put("title", title);
            proc.sendJson(mapper, notif);
        }

        private void sendResult(
                ObjectMapper mapper, InMemoryAcpProcess proc, JsonNode id, ObjectNode result)
                throws IOException {
            ObjectNode resp = mapper.createObjectNode();
            resp.put("jsonrpc", "2.0");
            resp.set("id", id);
            resp.set("result", result);
            proc.sendJson(mapper, resp);
        }

        private void sendError(
                ObjectMapper mapper, InMemoryAcpProcess proc, JsonNode id, int code, String message)
                throws IOException {
            ObjectNode resp = mapper.createObjectNode();
            resp.put("jsonrpc", "2.0");
            resp.set("id", id);
            resp.putObject("error").put("code", code).put("message", message);
            proc.sendJson(mapper, resp);
        }
    }
}
