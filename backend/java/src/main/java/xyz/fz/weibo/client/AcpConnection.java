package xyz.fz.weibo.client;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.io.BufferedReader;
import java.io.BufferedWriter;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Consumer;
import xyz.fz.weibo.client.exception.WeiboException;

final class AcpConnection {

    private static final int MAX_STDERR_CHARS = 4000;
    private static final int HANDSHAKE_TIMEOUT_SECONDS = 30;
    private static final int SESSION_TIMEOUT_SECONDS = 30;
    private static final int ERROR_DETAIL_LIMIT = 1200;

    private final ObjectMapper objectMapper;
    private final HiddenProcess process;
    private final Path workingDirectory;
    private final AcpTerminalManager terminalManager;
    private final BufferedWriter stdinWriter;
    private final Object writeLock = new Object();
    private final AtomicLong nextId = new AtomicLong(1L);
    private final ConcurrentMap<Long, CompletableFuture<JsonNode>> pendingRequests =
            new ConcurrentHashMap<>();
    private final ConcurrentMap<String, TurnContext> activeTurns = new ConcurrentHashMap<>();
    private final Set<String> liveSessions = ConcurrentHashMap.newKeySet();
    private final Set<String> loadingSessions = ConcurrentHashMap.newKeySet();
    private final ConcurrentMap<String, JsonNode> sessionConfigCache = new ConcurrentHashMap<>();
    private final ExecutorService incomingExecutor =
            Executors.newCachedThreadPool(runnable -> {
                Thread thread = new Thread(runnable, "acp-incoming");
                thread.setDaemon(true);
                return thread;
            });
    private final List<String> stderrLines = new ArrayList<>();
    private int stderrLength;
    private final Object stderrLock = new Object();
    private final AtomicBoolean closed = new AtomicBoolean(false);
    private final AtomicLong lastUsedMillis = new AtomicLong(System.currentTimeMillis());

    private volatile boolean loadSessionSupported;

    private AcpConnection(
            ObjectMapper objectMapper,
            HiddenProcess process,
            Path workingDirectory,
            AcpTerminalManager terminalManager) {
        this.objectMapper = objectMapper;
        this.process = process;
        this.workingDirectory = workingDirectory;
        this.terminalManager = terminalManager;
        this.stdinWriter =
                new BufferedWriter(new OutputStreamWriter(process.stdin(), StandardCharsets.UTF_8));
    }

    static AcpConnection start(
            HiddenProcessLauncher launcher,
            ObjectMapper objectMapper,
            List<String> command,
            Path workingDirectory,
            Map<String, String> env)
            throws IOException {
        Files.createDirectories(workingDirectory);
        HiddenProcess process = launcher.start(command, workingDirectory, env);
        AcpTerminalManager terminals =
                new AcpTerminalManager(launcher, objectMapper, workingDirectory);
        AcpConnection connection =
                new AcpConnection(objectMapper, process, workingDirectory, terminals);
        connection.startReaderThreads();
        try {
            connection.initialize();
            return connection;
        } catch (RuntimeException e) {
            connection.close();
            throw e;
        }
    }

    boolean isAlive() {
        return !closed.get() && process.isAlive();
    }

    boolean hasActiveTurns() {
        return !activeTurns.isEmpty();
    }

    long lastUsedMillis() {
        return lastUsedMillis.get();
    }

    void touch() {
        lastUsedMillis.set(System.currentTimeMillis());
    }

    QaAgentOptions discoverOptions() {
        touch();
        SessionInitResult init = createSession();
        return extractOptions(init.configOptions(), init.legacyModels());
    }

    QaAgentResult runTurn(
            String externalSessionId,
            String model,
            String effort,
            String prompt,
            int timeoutSeconds,
            QaAgentListener listener,
            Consumer<Runnable> cancelRegistrar,
            AtomicBoolean cancelled) {
        touch();
        SessionInitResult sessionInit = openOrResumeSession(externalSessionId);
        String sessionId = sessionInit.sessionId();
        listener.onSession(sessionId);

        applyConfiguredOptions(sessionId, sessionInit, model, effort);

        TurnContext turn = new TurnContext(listener, cancelled);
        activeTurns.put(sessionId, turn);
        cancelRegistrar.accept(() -> cancelTurn(sessionId));
        if (cancelled.get()) {
            cancelTurn(sessionId);
            activeTurns.remove(sessionId, turn);
            return new QaAgentResult(sessionId, turn.streamedAnswer());
        }

        try {
            ObjectNode params = objectMapper.createObjectNode();
            params.put("sessionId", sessionId);
            ArrayNode promptBlocks = params.putArray("prompt");
            ObjectNode textBlock = promptBlocks.addObject();
            textBlock.put("type", "text");
            textBlock.put("text", prompt);

            int effectiveTimeout = timeoutSeconds > 0 ? timeoutSeconds : 1800;
            JsonNode result = sendRequest("session/prompt", params, effectiveTimeout);
            touch();
            String answer = turn.streamedAnswer().trim();
            if (cancelled.get()) {
                return new QaAgentResult(sessionId, answer);
            }
            if (answer.isEmpty()) {
                String fallback = extractFallbackResponse(result);
                if (!fallback.isBlank()) {
                    listener.onDelta(fallback);
                    answer = fallback.trim();
                }
            }
            if (answer.isEmpty()) {
                throw new WeiboException("ACP 智能体未返回有效回答内容。");
            }
            return new QaAgentResult(sessionId, answer);
        } finally {
            activeTurns.remove(sessionId, turn);
            terminalManager.releaseSession(sessionId);
            touch();
        }
    }

    void close() {
        if (!closed.compareAndSet(false, true)) {
            return;
        }
        liveSessions.clear();
        terminalManager.closeAll();
        try {
            stdinWriter.close();
        } catch (IOException ignored) {
            process.destroyTree();
        }
        process.destroyTree();
        failPending(new WeiboException("ACP 连接已关闭。"));
        incomingExecutor.shutdownNow();
    }

    private void initialize() {
        ObjectNode params = objectMapper.createObjectNode();
        params.put("protocolVersion", 1);
        ObjectNode capabilities = params.putObject("clientCapabilities");
        capabilities.put("terminal", true);
        ObjectNode clientInfo = params.putObject("clientInfo");
        clientInfo.put("name", "vb-weibo-plus");
        clientInfo.put("version", "1.0");

        JsonNode result = sendRequest("initialize", params, HANDSHAKE_TIMEOUT_SECONDS);
        JsonNode agentCaps = result.path("agentCapabilities");
        this.loadSessionSupported =
                agentCaps.path("loadSession").asBoolean(false)
                        || agentCaps.path("load_session").asBoolean(false)
                        || agentCaps.path("sessionCapabilities").has("load")
                        || agentCaps.path("session_capabilities").has("load");
    }

    private SessionInitResult openOrResumeSession(String externalSessionId) {
        if (externalSessionId != null && !externalSessionId.isBlank()) {
            String candidateId = externalSessionId.trim();
            if (liveSessions.contains(candidateId)) {
                return new SessionInitResult(
                        candidateId, sessionConfigCache.get(candidateId), null);
            }
            if (loadSessionSupported) {
                loadingSessions.add(candidateId);
                try {
                    ObjectNode params = objectMapper.createObjectNode();
                    params.put("sessionId", candidateId);
                    params.put("cwd", workingDirectory.toAbsolutePath().toString());
                    params.putArray("mcpServers");
                    JsonNode result = sendRequest("session/load", params, SESSION_TIMEOUT_SECONDS);
                    JsonNode configOptions = result.path("configOptions");
                    if (configOptions.isArray()) {
                        sessionConfigCache.put(candidateId, configOptions);
                    }
                    liveSessions.add(candidateId);
                    return new SessionInitResult(candidateId, configOptions, result.path("models"));
                } catch (WeiboException e) {
                    if (AcpTerminalManager.isAuthErrorMessage(e.getMessage())) {
                        throw e;
                    }
                } finally {
                    loadingSessions.remove(candidateId);
                }
            }
        }
        return createSession();
    }

    private SessionInitResult createSession() {
        ObjectNode params = objectMapper.createObjectNode();
        params.put("cwd", workingDirectory.toAbsolutePath().toString());
        params.putArray("mcpServers");
        JsonNode result = sendRequest("session/new", params, SESSION_TIMEOUT_SECONDS);
        String sessionId = result.path("sessionId").asText("");
        if (sessionId.isBlank()) {
            throw new WeiboException("ACP session/new 未返回有效的 sessionId。");
        }
        JsonNode configOptions = result.path("configOptions");
        if (configOptions.isArray()) {
            sessionConfigCache.put(sessionId, configOptions);
        }
        liveSessions.add(sessionId);
        return new SessionInitResult(sessionId, configOptions, result.path("models"));
    }

    private void applyConfiguredOptions(
            String sessionId, SessionInitResult init, String model, String effort) {
        JsonNode configOptions =
                init.configOptions() != null && init.configOptions().isArray()
                        ? init.configOptions()
                        : sessionConfigCache.get(sessionId);

        if (model != null && !model.isBlank()) {
            applySingleOption(sessionId, configOptions, init.legacyModels(), "model", model.trim());
            configOptions = sessionConfigCache.getOrDefault(sessionId, configOptions);
        }
        if (effort != null && !effort.isBlank()) {
            applySingleOption(sessionId, configOptions, null, "thought_level", effort.trim());
        }
    }

    private void applySingleOption(
            String sessionId,
            JsonNode configOptions,
            JsonNode legacyModels,
            String category,
            String desiredValue) {
        JsonNode optionNode = findConfigOption(configOptions, category);
        if (optionNode != null) {
            String currentValue = optionNode.path("currentValue").asText("");
            String matchedValue = resolveOptionValue(optionNode, desiredValue);
            if (matchedValue == null) {
                if ("thought_level".equals(category)) {
                    return;
                }
                String available = formatAvailableValues(optionNode);
                throw new WeiboException(
                        available.isBlank()
                                ? "模型未在当前智能体可用列表中：" + desiredValue
                                : "模型未在当前智能体可用列表中：" + desiredValue + "。可用模型：" + available);
            }
            if (matchedValue.equals(currentValue)) {
                return;
            }
            String configId = optionNode.path("id").asText("");
            ObjectNode params = objectMapper.createObjectNode();
            params.put("sessionId", sessionId);
            params.put("configId", configId);
            params.put("value", matchedValue);
            JsonNode updated =
                    sendRequest("session/set_config_option", params, SESSION_TIMEOUT_SECONDS);
            if (updated.path("configOptions").isArray()) {
                sessionConfigCache.put(sessionId, updated.path("configOptions"));
            }
            return;
        }
        if ("model".equals(category) && legacyModels != null && legacyModels.isObject()) {
            String matched = resolveLegacyModelId(legacyModels, desiredValue);
            if (matched != null
                    && !matched.equals(legacyModels.path("currentModelId").asText(""))) {
                ObjectNode params = objectMapper.createObjectNode();
                params.put("sessionId", sessionId);
                params.put("modelId", matched);
                try {
                    sendRequest("session/set_model", params, SESSION_TIMEOUT_SECONDS);
                } catch (WeiboException ignored) {
                    return;
                }
            }
        }
    }

    private void cancelTurn(String sessionId) {
        terminalManager.releaseSession(sessionId);
        ObjectNode params = objectMapper.createObjectNode();
        params.put("sessionId", sessionId);
        sendNotification("session/cancel", params);
    }

    private void startReaderThreads() {
        Thread stdoutThread = new Thread(this::readStdoutLoop, "acp-stdout-" + process.pid());
        stdoutThread.setDaemon(true);
        stdoutThread.start();

        Thread stderrThread = new Thread(this::readStderrLoop, "acp-stderr-" + process.pid());
        stderrThread.setDaemon(true);
        stderrThread.start();
    }

    private void readStdoutLoop() {
        try (BufferedReader reader =
                new BufferedReader(
                        new InputStreamReader(process.stdout(), StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                String trimmed = line.trim();
                if (trimmed.isEmpty() || !trimmed.startsWith("{")) {
                    continue;
                }
                JsonNode message = tryParseJson(trimmed);
                if (message != null) {
                    dispatchIncoming(message);
                }
            }
        } catch (IOException ignored) {
            if (closed.get()) {
                return;
            }
        } finally {
            closed.set(true);
            liveSessions.clear();
            terminalManager.closeAll();
            String err = stderrSnapshot();
            String msg =
                    err.isBlank()
                            ? "ACP 进程意外退出。"
                            : "ACP 进程意外退出：" + truncate(err, ERROR_DETAIL_LIMIT);
            failPending(new WeiboException(msg));
        }
    }

    private void readStderrLoop() {
        try (BufferedReader reader =
                new BufferedReader(
                        new InputStreamReader(process.stderr(), StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                synchronized (stderrLock) {
                    if (stderrLength < MAX_STDERR_CHARS) {
                        stderrLines.add(line);
                        stderrLength += line.length() + 1;
                    }
                }
            }
        } catch (IOException ignored) {
            return;
        }
    }

    private void dispatchIncoming(JsonNode message) {
        boolean hasId = message.has("id") && !message.get("id").isNull();
        boolean hasMethod = message.has("method") && !message.get("method").isNull();
        if (hasId && !hasMethod) {
            long id = message.get("id").asLong();
            CompletableFuture<JsonNode> pending = pendingRequests.remove(id);
            if (pending != null) {
                pending.complete(message);
            }
            return;
        }
        if (hasMethod && !hasId) {
            handleNotification(message);
            return;
        }
        if (hasMethod && hasId) {
            incomingExecutor.execute(() -> handleAgentRequest(message));
        }
    }

    private void handleNotification(JsonNode message) {
        if (!"session/update".equals(message.path("method").asText(""))) {
            return;
        }
        JsonNode params = message.path("params");
        String sessionId = params.path("sessionId").asText("");
        JsonNode update = params.path("update");
        String kind = update.path("sessionUpdate").asText("");

        if ("config_option_update".equals(kind) && update.path("configOptions").isArray()) {
            sessionConfigCache.put(sessionId, update.path("configOptions"));
            return;
        }
        if (loadingSessions.contains(sessionId)) {
            return;
        }
        TurnContext turn = activeTurns.get(sessionId);
        if (turn == null || turn.cancelled().get()) {
            return;
        }
        touch();
        if ("agent_message_chunk".equals(kind)) {
            String delta = extractTextContent(update.path("content"));
            if (!delta.isEmpty()) {
                turn.appendDelta(delta);
            }
        } else if ("tool_call".equals(kind) || "tool_call_update".equals(kind)) {
            String title = update.path("title").asText("");
            turn.listener().onToolCall(title);
        }
    }

    private void handleAgentRequest(JsonNode message) {
        JsonNode idNode = message.get("id");
        String method = message.path("method").asText("");
        JsonNode params = message.path("params");
        try {
            ObjectNode result;
            if ("session/request_permission".equals(method)) {
                result = handlePermissionRequest(params);
            } else if ("terminal/create".equals(method)) {
                result = terminalManager.create(params);
            } else if ("terminal/output".equals(method)) {
                result = terminalManager.output(params);
            } else if ("terminal/wait_for_exit".equals(method)) {
                result = terminalManager.waitForExit(params);
            } else if ("terminal/kill".equals(method)) {
                result = terminalManager.kill(params);
            } else if ("terminal/release".equals(method)) {
                result = terminalManager.release(params);
            } else {
                sendErrorResponse(idNode, -32601, "Method not found: " + method);
                return;
            }
            sendResultResponse(idNode, result);
        } catch (Exception e) {
            sendErrorResponse(
                    idNode,
                    -32000,
                    e.getMessage() == null ? "Agent request failed" : e.getMessage());
        }
    }

    private ObjectNode handlePermissionRequest(JsonNode params) {
        String sessionId = params.path("sessionId").asText("");
        TurnContext turn = activeTurns.get(sessionId);
        ObjectNode result = objectMapper.createObjectNode();
        ObjectNode outcome = result.putObject("outcome");
        if (turn != null && turn.cancelled().get()) {
            outcome.put("outcome", "cancelled");
            return result;
        }
        String selectedOptionId = pickAllowOptionId(params.path("options"));
        if (selectedOptionId == null) {
            outcome.put("outcome", "cancelled");
        } else {
            outcome.put("outcome", "selected");
            outcome.put("optionId", selectedOptionId);
        }
        return result;
    }

    private String pickAllowOptionId(JsonNode options) {
        if (!options.isArray()) {
            return null;
        }
        String fallback = null;
        for (JsonNode option : options) {
            String id = option.path("optionId").asText("");
            String kind = option.path("kind").asText("");
            if ("allow_once".equals(kind) || "allow_always".equals(kind)) {
                return id;
            }
            if (fallback == null && !id.isBlank()) {
                fallback = id;
            }
        }
        return fallback;
    }

    private JsonNode sendRequest(String method, ObjectNode params, int timeoutSeconds) {
        long id = nextId.getAndIncrement();
        CompletableFuture<JsonNode> future = new CompletableFuture<>();
        pendingRequests.put(id, future);

        ObjectNode request = objectMapper.createObjectNode();
        request.put("jsonrpc", "2.0");
        request.put("id", id);
        request.put("method", method);
        request.set("params", params);

        try {
            writeJsonLine(request);
        } catch (IOException e) {
            pendingRequests.remove(id);
            throw new WeiboException("发送 ACP 请求失败（" + method + "）：" + e.getMessage(), e);
        }

        JsonNode response;
        try {
            response = future.get(timeoutSeconds, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            pendingRequests.remove(id);
            Thread.currentThread().interrupt();
            throw new WeiboException("ACP 请求被中断（" + method + "）。", e);
        } catch (TimeoutException e) {
            pendingRequests.remove(id);
            throw new WeiboException("ACP 响应超时（" + method + "），请稍后重试。", e);
        } catch (ExecutionException e) {
            pendingRequests.remove(id);
            Throwable cause = e.getCause();
            if (cause instanceof WeiboException) {
                throw new WeiboException(cause.getMessage(), e);
            }
            throw new WeiboException("ACP 调用失败（" + method + "）：" + e.getMessage(), e);
        }

        if (response.has("error") && !response.get("error").isNull()) {
            JsonNode err = response.get("error");
            String errMsg = err.path("message").asText("");
            JsonNode data = err.path("data");
            String detail =
                    data.isMissingNode() || data.isNull()
                            ? errMsg
                            : errMsg + " " + (data.isTextual() ? data.asText() : data.toString());
            if (AcpTerminalManager.isAuthErrorMessage(detail)) {
                throw new WeiboException("智能体 CLI 尚未登录，请先在终端运行一次该 CLI 完成登录授权后重试。");
            }
            throw new WeiboException(
                    "ACP 调用失败（" + method + "）：" + truncate(detail, ERROR_DETAIL_LIMIT));
        }
        return response.path("result");
    }

    private void sendNotification(String method, ObjectNode params) {
        ObjectNode notification = objectMapper.createObjectNode();
        notification.put("jsonrpc", "2.0");
        notification.put("method", method);
        notification.set("params", params);
        try {
            writeJsonLine(notification);
        } catch (IOException ignored) {
            return;
        }
    }

    private void sendResultResponse(JsonNode idNode, ObjectNode result) {
        ObjectNode response = objectMapper.createObjectNode();
        response.put("jsonrpc", "2.0");
        response.set("id", idNode);
        response.set("result", result);
        try {
            writeJsonLine(response);
        } catch (IOException ignored) {
            return;
        }
    }

    private void sendErrorResponse(JsonNode idNode, int code, String message) {
        ObjectNode response = objectMapper.createObjectNode();
        response.put("jsonrpc", "2.0");
        response.set("id", idNode);
        ObjectNode error = response.putObject("error");
        error.put("code", code);
        error.put("message", message);
        try {
            writeJsonLine(response);
        } catch (IOException ignored) {
            return;
        }
    }

    private void writeJsonLine(ObjectNode payload) throws IOException {
        String serialized = objectMapper.writeValueAsString(payload);
        synchronized (writeLock) {
            if (closed.get()) {
                throw new IOException("ACP 连接已关闭。");
            }
            stdinWriter.write(serialized);
            stdinWriter.newLine();
            stdinWriter.flush();
        }
    }

    private void failPending(WeiboException failure) {
        pendingRequests.forEach((id, future) -> {
            CompletableFuture<JsonNode> removed = pendingRequests.remove(id);
            if (removed != null) {
                removed.completeExceptionally(failure);
            }
        });
    }

    private JsonNode tryParseJson(String line) {
        try {
            return objectMapper.readTree(line);
        } catch (IOException ignored) {
            return null;
        }
    }

    private String stderrSnapshot() {
        synchronized (stderrLock) {
            return String.join("\n", stderrLines).trim();
        }
    }

    static QaAgentOptions extractOptions(JsonNode configOptions, JsonNode legacyModels) {
        List<QaAgentOption> models = new ArrayList<>();
        List<QaAgentOption> efforts = new ArrayList<>();

        JsonNode modelOption = findConfigOption(configOptions, "model");
        if (modelOption != null) {
            collectSelectOptions(modelOption.path("options"), models);
        } else if (legacyModels != null && legacyModels.path("availableModels").isArray()) {
            for (JsonNode item : legacyModels.path("availableModels")) {
                String id = item.path("modelId").asText("");
                String name = item.path("name").asText(id);
                if (!id.isBlank()) {
                    models.add(new QaAgentOption(id, name));
                }
            }
        }

        JsonNode effortOption = findConfigOption(configOptions, "thought_level");
        if (effortOption != null) {
            collectSelectOptions(effortOption.path("options"), efforts);
        }
        return new QaAgentOptions(models, efforts);
    }

    private static JsonNode findConfigOption(JsonNode configOptions, String category) {
        if (configOptions == null || !configOptions.isArray()) {
            return null;
        }
        for (JsonNode item : configOptions) {
            if (category.equals(item.path("category").asText(""))) {
                return item;
            }
        }
        for (JsonNode item : configOptions) {
            String id = item.path("id").asText("").toLowerCase(Locale.ROOT);
            if ("model".equals(category) && "model".equals(id)) {
                return item;
            }
            if ("thought_level".equals(category)
                    && ("effort".equals(id)
                            || "thought_level".equals(id)
                            || "reasoning_effort".equals(id))) {
                return item;
            }
        }
        return null;
    }

    private static void collectSelectOptions(JsonNode optionsNode, List<QaAgentOption> out) {
        if (optionsNode == null || !optionsNode.isArray()) {
            return;
        }
        for (JsonNode item : optionsNode) {
            if (item.has("options") && item.path("options").isArray()) {
                collectSelectOptions(item.path("options"), out);
            } else {
                String value = item.path("value").asText("");
                String name = item.path("name").asText(value);
                if (!value.isBlank()) {
                    out.add(new QaAgentOption(value, name));
                }
            }
        }
    }

    private static String resolveOptionValue(JsonNode optionNode, String desired) {
        List<QaAgentOption> options = new ArrayList<>();
        collectSelectOptions(optionNode.path("options"), options);
        for (QaAgentOption option : options) {
            if (option.value().equals(desired)) {
                return option.value();
            }
        }
        for (QaAgentOption option : options) {
            if (option.value().equalsIgnoreCase(desired)
                    || option.name().equalsIgnoreCase(desired)) {
                return option.value();
            }
        }
        return null;
    }

    private static String resolveLegacyModelId(JsonNode legacyModels, String desired) {
        JsonNode available = legacyModels.path("availableModels");
        if (!available.isArray()) {
            return desired;
        }
        for (JsonNode item : available) {
            String id = item.path("modelId").asText("");
            String name = item.path("name").asText("");
            if (id.equalsIgnoreCase(desired) || name.equalsIgnoreCase(desired)) {
                return id;
            }
        }
        return desired;
    }

    private static String formatAvailableValues(JsonNode optionNode) {
        List<QaAgentOption> options = new ArrayList<>();
        collectSelectOptions(optionNode.path("options"), options);
        List<String> names = new ArrayList<>();
        for (QaAgentOption option : options) {
            names.add(option.name());
        }
        return String.join(" / ", names);
    }

    private static String extractTextContent(JsonNode content) {
        if (content == null || content.isMissingNode() || content.isNull()) {
            return "";
        }
        if (content.isTextual()) {
            return content.asText("");
        }
        if (content.isObject()) {
            if ("text".equals(content.path("type").asText("text"))) {
                return content.path("text").asText("");
            }
            return "";
        }
        if (content.isArray()) {
            StringBuilder sb = new StringBuilder();
            for (JsonNode block : content) {
                sb.append(extractTextContent(block));
            }
            return sb.toString();
        }
        return "";
    }

    private static String extractFallbackResponse(JsonNode result) {
        if (result == null || result.isMissingNode() || result.isNull()) {
            return "";
        }
        String text = extractTextContent(result.path("content"));
        if (!text.isBlank()) {
            return text;
        }
        return result.path("response").asText("");
    }

    private static String truncate(String text, int maxChars) {
        String trimmed = text == null ? "" : text.trim();
        if (trimmed.length() <= maxChars) {
            return trimmed;
        }
        return trimmed.substring(0, maxChars);
    }

    private record SessionInitResult(
            String sessionId, JsonNode configOptions, JsonNode legacyModels) {}

    private static final class TurnContext {

        private final QaAgentListener listener;
        private final AtomicBoolean cancelled;
        private final List<String> chunks = new ArrayList<>();

        private TurnContext(QaAgentListener listener, AtomicBoolean cancelled) {
            this.listener = listener;
            this.cancelled = cancelled;
        }

        private QaAgentListener listener() {
            return listener;
        }

        private AtomicBoolean cancelled() {
            return cancelled;
        }

        private synchronized void appendDelta(String delta) {
            chunks.add(delta);
            listener.onDelta(delta);
        }

        private synchronized String streamedAnswer() {
            return String.join("", chunks);
        }
    }
}
