package xyz.fz.weibo.client;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentMap;
import java.util.concurrent.atomic.AtomicLong;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import xyz.fz.weibo.VisibleForTesting;
import xyz.fz.weibo.client.exception.WeiboException;

final class AcpConnection {

    private static final Logger log = LoggerFactory.getLogger(AcpConnection.class);
    private static final int HANDSHAKE_TIMEOUT_SECONDS = 30;
    private static final int SESSION_TIMEOUT_SECONDS = 30;
    private static final int DEFAULT_PROMPT_TIMEOUT_SECONDS = 1800;

    private final ObjectMapper objectMapper;
    private final Path workingDirectory;
    private final JsonRpcStdioTransport transport;
    private final ConcurrentMap<String, TurnContext> activeTurns = new ConcurrentHashMap<>();
    private final Set<String> liveSessions = ConcurrentHashMap.newKeySet();
    private final Set<String> loadingSessions = ConcurrentHashMap.newKeySet();
    private final ConcurrentMap<String, JsonNode> sessionConfigCache = new ConcurrentHashMap<>();
    private final AtomicLong lastUsedMillis = new AtomicLong(System.currentTimeMillis());

    private volatile boolean loadSessionSupported;
    private volatile boolean httpMcpSupported;

    private AcpConnection(ObjectMapper objectMapper, HiddenProcess process, Path workingDirectory) {
        this.objectMapper = objectMapper;
        this.workingDirectory = workingDirectory;
        this.transport =
                new JsonRpcStdioTransport(
                        objectMapper,
                        process,
                        this::handleNotification,
                        this::handleAgentRequest,
                        this::onTransportClosed);
    }

    static AcpConnection start(
            HiddenProcessStarter processStarter,
            ObjectMapper objectMapper,
            List<String> command,
            Path workingDirectory,
            Map<String, String> env)
            throws IOException {
        Files.createDirectories(workingDirectory);
        HiddenProcess process = processStarter.start(command, workingDirectory, env);
        AcpConnection connection = new AcpConnection(objectMapper, process, workingDirectory);
        connection.transport.start();
        try {
            connection.initialize();
            return connection;
        } catch (RuntimeException e) {
            connection.close();
            throw e;
        }
    }

    boolean isAlive() {
        return transport.isAlive();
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
        SessionInitResult init = createSession(workingDirectory, null);
        return AcpProtocol.extractOptions(init.configOptions(), init.legacyModels());
    }

    QaAgentResult runTurn(
            QaAgentRunConfig config,
            String localSessionId,
            String externalSessionId,
            String prompt,
            QaMcpServerConfig mcpServer,
            QaAgentListener listener,
            QaCancelToken cancelToken) {
        touch();
        if (cancelToken.isCancelled()) {
            return new QaAgentResult(externalSessionId == null ? "" : externalSessionId, "");
        }

        Path sessionWorkingDirectory = prepareSessionDirectory(localSessionId);
        SessionInitResult sessionInit =
                openOrResumeSession(
                        externalSessionId, sessionWorkingDirectory, mcpServer, cancelToken);
        if (sessionInit == null) {
            return new QaAgentResult(externalSessionId == null ? "" : externalSessionId, "");
        }
        String sessionId = sessionInit.sessionId();
        listener.onSession(sessionId);
        if (cancelToken.isCancelled()) {
            return new QaAgentResult(sessionId, "");
        }

        applyConfiguredOptions(
                sessionId, sessionInit, config.model(), config.effort(), cancelToken);
        if (cancelToken.isCancelled()) {
            return new QaAgentResult(sessionId, "");
        }

        TurnContext turn = new TurnContext(listener, cancelToken);
        activeTurns.put(sessionId, turn);
        cancelToken.onCancel(() -> cancelTurn(sessionId, turn));
        if (cancelToken.isCancelled()) {
            cancelToken.clearCancelAction();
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

            int effectiveTimeout =
                    config.timeoutSeconds() > 0
                            ? config.timeoutSeconds()
                            : DEFAULT_PROMPT_TIMEOUT_SECONDS;
            JsonNode result = transport.sendRequest("session/prompt", params, effectiveTimeout);
            touch();
            String answer = turn.streamedAnswer().trim();
            if (cancelToken.isCancelled()) {
                return new QaAgentResult(sessionId, answer);
            }
            if (answer.isEmpty()) {
                String fallback = AcpProtocol.extractFallbackResponse(result);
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
            cancelToken.clearCancelAction();
            activeTurns.remove(sessionId, turn);
            touch();
        }
    }

    void close() {
        transport.close();
    }

    private void onTransportClosed() {
        liveSessions.clear();
    }

    private void initialize() {
        ObjectNode params = objectMapper.createObjectNode();
        params.put("protocolVersion", 1);
        params.putObject("clientCapabilities");
        ObjectNode clientInfo = params.putObject("clientInfo");
        clientInfo.put("name", "vb-weibo-plus");
        clientInfo.put("version", "1.0");

        JsonNode result = transport.sendRequest("initialize", params, HANDSHAKE_TIMEOUT_SECONDS);
        this.loadSessionSupported = AcpProtocol.isLoadSessionSupported(result);
        this.httpMcpSupported = AcpProtocol.isHttpMcpSupported(result);
    }

    private ArrayNode buildMcpServers(QaMcpServerConfig mcpServer) {
        ArrayNode servers = objectMapper.createArrayNode();
        if (mcpServer == null) {
            return servers;
        }
        if (httpMcpSupported && mcpServer.httpUrl() != null && !mcpServer.httpUrl().isBlank()) {
            ObjectNode http = servers.addObject();
            http.put("type", "http");
            http.put("name", mcpServer.name());
            http.put("url", mcpServer.httpUrl());
            http.putArray("headers");
            return servers;
        }
        if (mcpServer.stdioCommand() != null && !mcpServer.stdioCommand().isBlank()) {
            ObjectNode stdio = servers.addObject();
            stdio.put("name", mcpServer.name());
            stdio.put("command", mcpServer.stdioCommand());
            ArrayNode args = stdio.putArray("args");
            for (String arg : mcpServer.stdioArgs()) {
                args.add(arg);
            }
            stdio.putArray("env");
        }
        return servers;
    }

    private Path prepareSessionDirectory(String localSessionId) {
        Path target = resolveSessionDirectory(workingDirectory, localSessionId);
        try {
            Files.createDirectories(target);
            return target;
        } catch (IOException e) {
            throw new WeiboException("创建 ACP 会话工作目录失败：" + e.getMessage(), e);
        }
    }

    static Path resolveSessionDirectory(Path baseWorkingDirectory, String localSessionId) {
        if (localSessionId == null || localSessionId.isBlank()) {
            return baseWorkingDirectory;
        }
        String trimmed = localSessionId.trim();
        StringBuilder sanitized = new StringBuilder(trimmed.length());
        for (int i = 0; i < trimmed.length(); i++) {
            char c = trimmed.charAt(i);
            boolean safe =
                    (c >= 'a' && c <= 'z')
                            || (c >= 'A' && c <= 'Z')
                            || (c >= '0' && c <= '9')
                            || c == '-'
                            || c == '_';
            sanitized.append(safe ? c : '_');
        }
        return baseWorkingDirectory.resolve("sessions").resolve(sanitized.toString());
    }

    private SessionInitResult openOrResumeSession(
            String externalSessionId,
            Path sessionWorkingDirectory,
            QaMcpServerConfig mcpServer,
            QaCancelToken cancelToken) {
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
                    params.put("cwd", sessionWorkingDirectory.toAbsolutePath().toString());
                    params.set("mcpServers", buildMcpServers(mcpServer));
                    JsonNode result =
                            transport.sendRequest("session/load", params, SESSION_TIMEOUT_SECONDS);
                    JsonNode configOptions = result.path("configOptions");
                    if (configOptions.isArray()) {
                        sessionConfigCache.put(candidateId, configOptions);
                    }
                    liveSessions.add(candidateId);
                    return new SessionInitResult(candidateId, configOptions, result.path("models"));
                } catch (WeiboException e) {
                    if (AcpProtocol.isAuthErrorMessage(e.getMessage())) {
                        throw e;
                    }
                } finally {
                    loadingSessions.remove(candidateId);
                }
            }
        }
        if (cancelToken.isCancelled()) {
            return null;
        }
        return createSession(sessionWorkingDirectory, mcpServer);
    }

    private SessionInitResult createSession(
            Path sessionWorkingDirectory, QaMcpServerConfig mcpServer) {
        ObjectNode params = objectMapper.createObjectNode();
        params.put("cwd", sessionWorkingDirectory.toAbsolutePath().toString());
        params.set("mcpServers", buildMcpServers(mcpServer));
        JsonNode result = transport.sendRequest("session/new", params, SESSION_TIMEOUT_SECONDS);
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
            String sessionId,
            SessionInitResult init,
            String model,
            String effort,
            QaCancelToken cancelToken) {
        JsonNode configOptions =
                init.configOptions() != null && init.configOptions().isArray()
                        ? init.configOptions()
                        : sessionConfigCache.get(sessionId);

        if (model != null && !model.isBlank() && !cancelToken.isCancelled()) {
            applySingleOption(sessionId, configOptions, init.legacyModels(), "model", model.trim());
            configOptions = sessionConfigCache.getOrDefault(sessionId, configOptions);
        }
        if (effort != null && !effort.isBlank() && !cancelToken.isCancelled()) {
            applySingleOption(sessionId, configOptions, null, "thought_level", effort.trim());
        }
    }

    private void applySingleOption(
            String sessionId,
            JsonNode configOptions,
            JsonNode legacyModels,
            String category,
            String desiredValue) {
        JsonNode optionNode = AcpProtocol.findConfigOption(configOptions, category);
        if (optionNode != null) {
            String currentValue = optionNode.path("currentValue").asText("");
            String matchedValue = AcpProtocol.resolveOptionValue(optionNode, desiredValue);
            if (matchedValue == null) {
                if ("thought_level".equals(category)) {
                    return;
                }
                String available = AcpProtocol.formatAvailableValues(optionNode);
                throw new WeiboException(
                        available.isBlank()
                                ? "模型未在当前智能体可用列表中：" + desiredValue
                                : "模型未在当前智能体可用列表中：" + desiredValue + "。可用模型：" + available);
            }
            if (matchedValue.equals(currentValue)) {
                return;
            }
            ObjectNode params = objectMapper.createObjectNode();
            params.put("sessionId", sessionId);
            params.put("configId", optionNode.path("id").asText(""));
            params.put("value", matchedValue);
            JsonNode updated =
                    transport.sendRequest(
                            "session/set_config_option", params, SESSION_TIMEOUT_SECONDS);
            if (updated.path("configOptions").isArray()) {
                sessionConfigCache.put(sessionId, updated.path("configOptions"));
            }
            return;
        }
        if ("model".equals(category) && legacyModels != null && legacyModels.isObject()) {
            String matched = AcpProtocol.resolveLegacyModelId(legacyModels, desiredValue);
            if (matched != null
                    && !matched.equals(legacyModels.path("currentModelId").asText(""))) {
                ObjectNode params = objectMapper.createObjectNode();
                params.put("sessionId", sessionId);
                params.put("modelId", matched);
                try {
                    transport.sendRequest("session/set_model", params, SESSION_TIMEOUT_SECONDS);
                } catch (WeiboException ignored) {
                    return;
                }
            }
        }
    }

    private void cancelTurn(String sessionId, TurnContext turn) {
        if (activeTurns.get(sessionId) != turn) {
            return;
        }
        ObjectNode params = objectMapper.createObjectNode();
        params.put("sessionId", sessionId);
        transport.sendNotification("session/cancel", params);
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
        if (turn == null || turn.isCancelled()) {
            return;
        }
        touch();
        if ("agent_message_chunk".equals(kind)) {
            String delta = AcpProtocol.extractTextContent(update.path("content"));
            if (!delta.isEmpty()) {
                turn.appendDelta(delta);
            }
        } else if ("tool_call".equals(kind) || "tool_call_update".equals(kind)) {
            turn.recordToolCall(update.path("title").asText(""));
        }
    }

    private void handleAgentRequest(JsonNode message) {
        JsonNode idNode = message.get("id");
        String method = message.path("method").asText("");
        JsonNode params = message.path("params");
        try {
            ObjectNode result =
                    "session/request_permission".equals(method)
                            ? handlePermissionRequest(params)
                            : null;
            if (result == null) {
                transport.sendErrorResponse(idNode, -32601, "Method not found: " + method);
                return;
            }
            transport.sendResultResponse(idNode, result);
        } catch (Exception e) {
            transport.sendErrorResponse(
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
        if (turn != null && turn.isCancelled()) {
            outcome.put("outcome", "cancelled");
            return result;
        }
        JsonNode options = params.path("options");
        JsonNode toolCall = params.path("toolCall");
        boolean allowed = AcpProtocol.isAllowedReadOnlyMcpToolCall(toolCall);
        if (!allowed && log.isWarnEnabled()) {
            log.warn("拒绝非白名单 ACP 工具权限请求：{}", AcpProtocol.summarizeToolCallForLog(toolCall));
        }
        String selectedOptionId =
                allowed
                        ? AcpProtocol.pickAllowOptionId(options)
                        : AcpProtocol.pickRejectOptionId(options);
        if (selectedOptionId == null) {
            outcome.put("outcome", "cancelled");
        } else {
            outcome.put("outcome", "selected");
            outcome.put("optionId", selectedOptionId);
        }
        return result;
    }

    @VisibleForTesting
    static String paragraphBreakSeparator(String existing, String next) {
        return paragraphBreakSeparator(updateTrailingNewlines(0, existing), next);
    }

    private static String paragraphBreakSeparator(int existingBreaks, String next) {
        int total = existingBreaks + leadingNewlineCount(next);
        if (total == 0) {
            return "\n\n";
        }
        if (total == 1) {
            return "\n";
        }
        return "";
    }

    private static int updateTrailingNewlines(int current, String chunk) {
        int count = 0;
        for (int i = chunk.length() - 1; i >= 0; i--) {
            char c = chunk.charAt(i);
            if (c == '\n') {
                count++;
                if (count >= 2) {
                    return 2;
                }
            } else if (c != '\r') {
                return count;
            }
        }
        return Math.min(2, current + count);
    }

    private static int leadingNewlineCount(String text) {
        int count = 0;
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (c == '\n') {
                count++;
                if (count >= 2) {
                    break;
                }
            } else if (c != '\r') {
                break;
            }
        }
        return count;
    }

    private static boolean hasNonWhitespace(String text) {
        for (int i = 0; i < text.length(); i++) {
            if (!Character.isWhitespace(text.charAt(i))) {
                return true;
            }
        }
        return false;
    }

    private record SessionInitResult(
            String sessionId, JsonNode configOptions, JsonNode legacyModels) {}

    private static final class TurnContext {

        private final QaAgentListener listener;
        private final QaCancelToken cancelToken;
        private final List<String> chunks = new ArrayList<>();
        private boolean hasVisibleText;
        private int trailingNewlines;
        private boolean pendingParagraphBreak;

        private TurnContext(QaAgentListener listener, QaCancelToken cancelToken) {
            this.listener = listener;
            this.cancelToken = cancelToken;
        }

        private boolean isCancelled() {
            return cancelToken.isCancelled();
        }

        private void recordToolCall(String title) {
            synchronized (this) {
                if (hasVisibleText) {
                    pendingParagraphBreak = true;
                }
            }
            listener.onToolCall(title);
        }

        private void appendDelta(String delta) {
            String emitted;
            synchronized (this) {
                String separator = "";
                if (pendingParagraphBreak) {
                    pendingParagraphBreak = false;
                    separator = paragraphBreakSeparator(trailingNewlines, delta);
                }
                emitted = separator.isEmpty() ? delta : separator + delta;
                chunks.add(emitted);
                trailingNewlines = updateTrailingNewlines(trailingNewlines, emitted);
                if (!hasVisibleText && hasNonWhitespace(delta)) {
                    hasVisibleText = true;
                }
            }
            listener.onDelta(emitted);
        }

        private synchronized String streamedAnswer() {
            return String.join("", chunks);
        }
    }
}
