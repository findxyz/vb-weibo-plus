package xyz.fz.weibo.client;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.io.BufferedReader;
import java.io.FileDescriptor;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import xyz.fz.weibo.client.exception.WeiboException;

class AcpAgentClientTest {

    private final ObjectMapper objectMapper = new ObjectMapper();

    @Test
    void build_command_parses_generic_acp_command_and_args() {
        HiddenProcessLauncher launcher = new HiddenProcessLauncher();
        AcpAgentClient client =
                new AcpAgentClient(launcher, objectMapper, Path.of("target/qa-workspace"), 900);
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
            launcher.close();
        }
    }

    @Test
    void build_proxy_environment_only_sets_proxy_when_configured() {
        HiddenProcessLauncher launcher = new HiddenProcessLauncher();
        AcpAgentClient client =
                new AcpAgentClient(launcher, objectMapper, Path.of("target/qa-workspace"), 900);
        try {
            assertThat(client.buildProxyEnvironment("")).isEmpty();
            Map<String, String> env = client.buildProxyEnvironment("http://127.0.0.1:7897");
            assertThat(env.get("HTTP_PROXY")).isEqualTo("http://127.0.0.1:7897");
            assertThat(env.get("HTTPS_PROXY")).isEqualTo("http://127.0.0.1:7897");
            assertThat(env.get("NO_PROXY")).contains("localhost");
        } finally {
            client.shutdown();
            launcher.close();
        }
    }

    @Test
    void run_reuses_persistent_acp_process_streams_chunks_executes_terminal_and_discovers_models(
            @TempDir Path tempDir) throws Exception {
        Path bootCounter = tempDir.resolve("boot-count.txt");
        Path wrapper = createFakeAcpAgent(tempDir, bootCounter, true);

        HiddenProcessLauncher launcher = new HiddenProcessLauncher();
        AcpAgentClient client =
                new AcpAgentClient(launcher, objectMapper, tempDir.resolve("workspace"), 900);
        try {
            QaAgentRunConfig config =
                    new QaAgentRunConfig(
                            "agent-1",
                            "acp",
                            wrapper.toString(),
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

            QaAgentRunConfig unsavedProbe =
                    new QaAgentRunConfig("", "acp", wrapper.toString(), "", "", "", 30);
            QaAgentOptions probed = client.discoverOptions(unsavedProbe);
            assertThat(probed.models()).hasSize(2);
            assertThat(client.activeConnectionCount()).isEqualTo(1);

            List<String> sessions = new ArrayList<>();
            List<String> tools = new ArrayList<>();
            List<String> deltas = new ArrayList<>();
            QaAgentListener listener =
                    new QaAgentListener() {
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
                    };

            QaAgentResult first =
                    client.run(
                            config, "", "第一轮测试", listener, ignored -> {}, new AtomicBoolean(false));
            assertThat(first.externalSessionId()).isEqualTo("acp-sess-2");
            assertThat(first.answer()).contains("模型=neon-medium").contains("终端=TERM_OK");
            assertThat(sessions).containsExactly("acp-sess-2");
            assertThat(tools).contains("查询本地消息");
            assertThat(deltas).isNotEmpty();

            QaAgentResult second =
                    client.run(
                            config,
                            first.externalSessionId(),
                            "第二轮续聊",
                            listener,
                            ignored -> {},
                            new AtomicBoolean(false));
            assertThat(second.externalSessionId()).isEqualTo("acp-sess-2");
            assertThat(second.answer()).contains("续聊=第二轮续聊");

            assertThat(Files.readAllLines(bootCounter, StandardCharsets.UTF_8)).hasSize(2);

            QaAgentRunConfig unknownModel =
                    new QaAgentRunConfig(
                            "agent-1", "acp", wrapper.toString(), "", "bad-model", "", 30);
            assertThatThrownBy(() ->
                            client.run(
                                    unknownModel,
                                    "",
                                    "测试未知模型",
                                    listener,
                                    ignored -> {},
                                    new AtomicBoolean(false)))
                    .isInstanceOf(WeiboException.class)
                    .hasMessageContaining("Gemini 4 Neon (Medium)");

            QaAgentRunConfig secondAgentConfig =
                    new QaAgentRunConfig("agent-2", "acp", wrapper.toString(), "", "", "", 30);
            client.discoverOptions(secondAgentConfig);
            assertThat(client.activeConnectionCount()).isEqualTo(2);

            client.evict(config);
            assertThat(client.activeConnectionCount()).isEqualTo(1);
            client.evict(secondAgentConfig);
            assertThat(client.activeConnectionCount()).isZero();
        } finally {
            client.shutdown();
            launcher.close();
        }
    }

    @Test
    void run_reuses_live_session_without_load_session_capability(@TempDir Path tempDir)
            throws Exception {
        Path bootCounter = tempDir.resolve("boot-no-load.txt");
        Path wrapper = createFakeAcpAgent(tempDir, bootCounter, false);

        HiddenProcessLauncher launcher = new HiddenProcessLauncher();
        AcpAgentClient client =
                new AcpAgentClient(launcher, objectMapper, tempDir.resolve("workspace"), 900);
        try {
            QaAgentRunConfig config =
                    new QaAgentRunConfig(
                            "agent-no-load", "acp", wrapper.toString(), "", "", "", 30);
            QaAgentListener noop =
                    new QaAgentListener() {
                        @Override
                        public void onSession(String externalSessionId) {}

                        @Override
                        public void onToolCall(String toolName) {}

                        @Override
                        public void onDelta(String delta) {}
                    };

            QaAgentResult first =
                    client.run(config, "", "第一轮", noop, ignored -> {}, new AtomicBoolean(false));
            QaAgentResult second =
                    client.run(
                            config,
                            first.externalSessionId(),
                            "第二轮",
                            noop,
                            ignored -> {},
                            new AtomicBoolean(false));

            assertThat(second.externalSessionId()).isEqualTo(first.externalSessionId());
            assertThat(second.answer()).contains("续聊=第二轮");
            assertThat(Files.readAllLines(bootCounter, StandardCharsets.UTF_8)).hasSize(1);
        } finally {
            client.shutdown();
            launcher.close();
        }
    }

    @Test
    void run_sends_session_cancel_notification_when_cancelled(@TempDir Path tempDir)
            throws Exception {
        Path bootCounter = tempDir.resolve("boot-cancel.txt");
        Path wrapper = createFakeAcpAgent(tempDir, bootCounter, true);

        HiddenProcessLauncher launcher = new HiddenProcessLauncher();
        AcpAgentClient client =
                new AcpAgentClient(launcher, objectMapper, tempDir.resolve("workspace"), 900);
        try {
            QaAgentRunConfig config =
                    new QaAgentRunConfig("agent-cancel", "acp", wrapper.toString(), "", "", "", 30);
            AtomicBoolean cancelled = new AtomicBoolean(false);
            AtomicReference<Runnable> cancelHook = new AtomicReference<>();
            QaAgentListener listener =
                    new QaAgentListener() {
                        @Override
                        public void onSession(String externalSessionId) {}

                        @Override
                        public void onToolCall(String toolName) {}

                        @Override
                        public void onDelta(String delta) {
                            if (cancelled.compareAndSet(false, true)) {
                                Runnable hook = cancelHook.get();
                                if (hook != null) {
                                    hook.run();
                                }
                            }
                        }
                    };

            QaAgentResult result =
                    client.run(config, "", "CANCEL_ME", listener, cancelHook::set, cancelled);
            assertThat(cancelled.get()).isTrue();
            assertThat(result.answer()).contains("正在思考");
            assertThat(client.activeConnectionCount()).isEqualTo(1);
        } finally {
            client.shutdown();
            launcher.close();
        }
    }

    private Path createFakeAcpAgent(Path tempDir, Path bootCounter, boolean loadSessionSupported)
            throws IOException {
        String javaBin = Path.of(System.getProperty("java.home"), "bin", "java").toString();
        String classpath = System.getProperty("java.class.path");
        boolean windows =
                System.getProperty("os.name", "").toLowerCase(Locale.ROOT).contains("win");
        if (windows) {
            Path script = tempDir.resolve("fake-acp.cmd");
            String content =
                    "@echo off\r\n\""
                            + javaBin
                            + "\" -cp \""
                            + classpath
                            + "\" "
                            + FakeAcpServerMain.class.getName()
                            + " \""
                            + bootCounter
                            + "\" "
                            + loadSessionSupported
                            + "\r\n";
            Files.writeString(script, content, StandardCharsets.UTF_8);
            return script;
        }
        Path script = tempDir.resolve("fake-acp.sh");
        String content =
                "#!/bin/sh\nexec \""
                        + javaBin
                        + "\" -cp \""
                        + classpath
                        + "\" "
                        + FakeAcpServerMain.class.getName()
                        + " \""
                        + bootCounter
                        + "\" "
                        + loadSessionSupported
                        + "\n";
        Files.writeString(script, content, StandardCharsets.UTF_8);
        script.toFile().setExecutable(true);
        return script;
    }

    public static final class FakeAcpServerMain {

        private static final ObjectMapper MAPPER = new ObjectMapper();

        public static void main(String[] args) throws Exception {
            Path bootFile = Path.of(args[0]);
            boolean loadSessionSupported = args.length < 2 || Boolean.parseBoolean(args[1]);
            String existing =
                    Files.exists(bootFile)
                            ? Files.readString(bootFile, StandardCharsets.UTF_8)
                            : "";
            Files.writeString(bootFile, existing + "boot\n", StandardCharsets.UTF_8);

            boolean windows =
                    System.getProperty("os.name", "").toLowerCase(Locale.ROOT).contains("win");
            int sessionSeq = 0;
            int serverReqId = 100;
            String selectedModel = "neon-default";

            try (BufferedReader reader =
                            new BufferedReader(
                                    new InputStreamReader(System.in, StandardCharsets.UTF_8));
                    OutputStream out = new FileOutputStream(FileDescriptor.out)) {
                String line;
                while ((line = reader.readLine()) != null) {
                    if (line.isBlank()) {
                        continue;
                    }
                    JsonNode msg = MAPPER.readTree(line);
                    String method = msg.path("method").asText("");
                    JsonNode id = msg.get("id");
                    if ("initialize".equals(method)) {
                        ObjectNode result = MAPPER.createObjectNode();
                        result.put("protocolVersion", 1);
                        result.putObject("agentCapabilities")
                                .put("loadSession", loadSessionSupported);
                        writeJson(out, response(id, result));
                    } else if ("session/new".equals(method)) {
                        sessionSeq++;
                        ObjectNode result = MAPPER.createObjectNode();
                        result.put("sessionId", "acp-sess-" + sessionSeq);
                        result.set("configOptions", buildConfigOptions(selectedModel));
                        writeJson(out, response(id, result));
                    } else if ("session/load".equals(method)) {
                        ObjectNode result = MAPPER.createObjectNode();
                        result.set("configOptions", buildConfigOptions(selectedModel));
                        writeJson(out, response(id, result));
                    } else if ("session/set_config_option".equals(method)) {
                        String configId = msg.path("params").path("configId").asText("");
                        String value = msg.path("params").path("value").asText("");
                        if ("model".equals(configId)) {
                            selectedModel = value;
                        }
                        ObjectNode result = MAPPER.createObjectNode();
                        result.set("configOptions", buildConfigOptions(selectedModel));
                        writeJson(out, response(id, result));
                    } else if ("session/prompt".equals(method)) {
                        String sessionId = msg.path("params").path("sessionId").asText("");
                        String text =
                                msg.path("params").path("prompt").path(0).path("text").asText("");
                        if ("CANCEL_ME".equals(text)) {
                            writeJson(out, chunk(sessionId, "正在思考"));
                            String cancelLine = reader.readLine();
                            if (cancelLine != null && cancelLine.contains("session/cancel")) {
                                ObjectNode result = MAPPER.createObjectNode();
                                result.put("stopReason", "cancelled");
                                writeJson(out, response(id, result));
                            }
                            continue;
                        }
                        if ("第一轮测试".equals(text)) {
                            writeJson(out, toolUpdate(sessionId, "查询本地消息"));
                            int permId = serverReqId++;
                            writeJson(out, permissionRequest(permId, sessionId));
                            reader.readLine();

                            int createId = serverReqId++;
                            writeJson(out, terminalCreate(createId, sessionId, windows));
                            JsonNode createdResp = MAPPER.readTree(reader.readLine());
                            String termId =
                                    createdResp.path("result").path("terminalId").asText("");

                            int waitId = serverReqId++;
                            writeJson(
                                    out,
                                    terminalMethod(
                                            waitId, "terminal/wait_for_exit", sessionId, termId));
                            reader.readLine();

                            int outId = serverReqId++;
                            writeJson(
                                    out,
                                    terminalMethod(outId, "terminal/output", sessionId, termId));
                            JsonNode outResp = MAPPER.readTree(reader.readLine());
                            String termOut =
                                    outResp.path("result").path("output").asText("").trim();

                            int relId = serverReqId++;
                            writeJson(
                                    out,
                                    terminalMethod(relId, "terminal/release", sessionId, termId));
                            reader.readLine();

                            writeJson(
                                    out,
                                    chunk(sessionId, "模型=" + selectedModel + "，终端=" + termOut));
                        } else {
                            writeJson(out, chunk(sessionId, "续聊=" + text));
                        }
                        ObjectNode result = MAPPER.createObjectNode();
                        result.put("stopReason", "end_turn");
                        writeJson(out, response(id, result));
                    }
                }
            }
        }

        private static ArrayNode buildConfigOptions(String currentModel) {
            ArrayNode list = MAPPER.createArrayNode();
            ObjectNode model = list.addObject();
            model.put("id", "model");
            model.put("name", "Model");
            model.put("category", "model");
            model.put("type", "select");
            model.put("currentValue", currentModel);
            ArrayNode modelOpts = model.putArray("options");
            modelOpts.addObject().put("value", "neon-medium").put("name", "Gemini 4 Neon (Medium)");
            modelOpts.addObject().put("value", "neon-high").put("name", "Gemini 4 Neon (High)");

            ObjectNode effort = list.addObject();
            effort.put("id", "effort");
            effort.put("name", "Effort");
            effort.put("category", "thought_level");
            effort.put("type", "select");
            effort.put("currentValue", "medium");
            ArrayNode effortOpts = effort.putArray("options");
            effortOpts.addObject().put("value", "low").put("name", "Low");
            effortOpts.addObject().put("value", "medium").put("name", "Medium");
            return list;
        }

        private static ObjectNode response(JsonNode id, ObjectNode result) {
            ObjectNode node = MAPPER.createObjectNode();
            node.put("jsonrpc", "2.0");
            node.set("id", id);
            node.set("result", result);
            return node;
        }

        private static ObjectNode chunk(String sessionId, String text) {
            ObjectNode node = MAPPER.createObjectNode();
            node.put("jsonrpc", "2.0");
            node.put("method", "session/update");
            ObjectNode params = node.putObject("params");
            params.put("sessionId", sessionId);
            ObjectNode update = params.putObject("update");
            update.put("sessionUpdate", "agent_message_chunk");
            ObjectNode content = update.putObject("content");
            content.put("type", "text");
            content.put("text", text);
            return node;
        }

        private static ObjectNode toolUpdate(String sessionId, String title) {
            ObjectNode node = MAPPER.createObjectNode();
            node.put("jsonrpc", "2.0");
            node.put("method", "session/update");
            ObjectNode params = node.putObject("params");
            params.put("sessionId", sessionId);
            ObjectNode update = params.putObject("update");
            update.put("sessionUpdate", "tool_call");
            update.put("title", title);
            return node;
        }

        private static ObjectNode permissionRequest(int id, String sessionId) {
            ObjectNode node = MAPPER.createObjectNode();
            node.put("jsonrpc", "2.0");
            node.put("id", id);
            node.put("method", "session/request_permission");
            ObjectNode params = node.putObject("params");
            params.put("sessionId", sessionId);
            ArrayNode opts = params.putArray("options");
            opts.addObject()
                    .put("optionId", "allow-1")
                    .put("name", "Allow")
                    .put("kind", "allow_once");
            return node;
        }

        private static ObjectNode terminalCreate(int id, String sessionId, boolean windows) {
            ObjectNode node = MAPPER.createObjectNode();
            node.put("jsonrpc", "2.0");
            node.put("id", id);
            node.put("method", "terminal/create");
            ObjectNode params = node.putObject("params");
            params.put("sessionId", sessionId);
            if (windows) {
                params.put("command", "cmd.exe");
                ArrayNode args = params.putArray("args");
                args.add("/c").add("echo TERM_OK");
            } else {
                params.put("command", "sh");
                ArrayNode args = params.putArray("args");
                args.add("-c").add("printf TERM_OK");
            }
            return node;
        }

        private static ObjectNode terminalMethod(
                int id, String method, String sessionId, String terminalId) {
            ObjectNode node = MAPPER.createObjectNode();
            node.put("jsonrpc", "2.0");
            node.put("id", id);
            node.put("method", method);
            ObjectNode params = node.putObject("params");
            params.put("sessionId", sessionId);
            params.put("terminalId", terminalId);
            return node;
        }

        private static void writeJson(OutputStream out, ObjectNode node) throws IOException {
            byte[] data = (MAPPER.writeValueAsString(node) + "\n").getBytes(StandardCharsets.UTF_8);
            out.write(data);
            out.flush();
        }
    }
}
