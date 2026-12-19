package xyz.fz.weibo.client;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.io.BufferedReader;
import java.io.BufferedWriter;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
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
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.Consumer;
import xyz.fz.weibo.client.exception.WeiboException;

final class JsonRpcStdioTransport {

    private static final int MAX_STDERR_CHARS = 4000;
    private static final int ERROR_DETAIL_LIMIT = 1200;

    private final ObjectMapper objectMapper;
    private final HiddenProcess process;
    private final Consumer<JsonNode> notificationHandler;
    private final Consumer<JsonNode> requestHandler;
    private final Runnable onClose;
    private final BufferedWriter stdinWriter;
    private final ReentrantLock writeLock = new ReentrantLock();
    private final AtomicLong nextId = new AtomicLong(1L);
    private final ConcurrentMap<Long, CompletableFuture<JsonNode>> pendingRequests =
            new ConcurrentHashMap<>();
    private final ExecutorService incomingExecutor = Executors.newVirtualThreadPerTaskExecutor();
    private final List<String> stderrLines = new ArrayList<>();
    private int stderrLength;
    private final ReentrantLock stderrLock = new ReentrantLock();
    private final AtomicBoolean closed = new AtomicBoolean(false);

    JsonRpcStdioTransport(
            ObjectMapper objectMapper,
            HiddenProcess process,
            Consumer<JsonNode> notificationHandler,
            Consumer<JsonNode> requestHandler,
            Runnable onClose) {
        this.objectMapper = objectMapper;
        this.process = process;
        this.notificationHandler = notificationHandler;
        this.requestHandler = requestHandler;
        this.onClose = onClose;
        this.stdinWriter =
                new BufferedWriter(new OutputStreamWriter(process.stdin(), StandardCharsets.UTF_8));
    }

    void start() {
        Thread.ofPlatform()
                .daemon()
                .name("acp-stdout-" + process.pid())
                .start(this::readStdoutLoop);
        Thread.ofPlatform()
                .daemon()
                .name("acp-stderr-" + process.pid())
                .start(this::readStderrLoop);
    }

    boolean isAlive() {
        return !closed.get() && process.isAlive();
    }

    JsonNode sendRequest(String method, ObjectNode params, int timeoutSeconds) {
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

        JsonNode response = awaitResponse(method, id, future, timeoutSeconds);
        if (response.has("error") && !response.get("error").isNull()) {
            String detail = AcpProtocol.formatRpcError(response.get("error"));
            if (AcpProtocol.isAuthErrorMessage(detail)) {
                throw new WeiboException(AcpProtocol.AUTH_REQUIRED_MESSAGE);
            }
            throw new WeiboException(
                    "ACP 调用失败（" + method + "）：" + AcpProtocol.truncate(detail, ERROR_DETAIL_LIMIT));
        }
        return response.path("result");
    }

    void sendNotification(String method, ObjectNode params) {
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

    void sendResultResponse(JsonNode idNode, ObjectNode result) {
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

    void sendErrorResponse(JsonNode idNode, int code, String message) {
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

    void close() {
        if (!closed.compareAndSet(false, true)) {
            return;
        }
        onClose.run();
        try {
            stdinWriter.close();
        } catch (IOException ignored) {
            process.destroyTree();
        }
        process.destroyTree();
        failPending(new WeiboException("ACP 连接已关闭。"));
        incomingExecutor.shutdownNow();
    }

    private JsonNode awaitResponse(
            String method, long id, CompletableFuture<JsonNode> future, int timeoutSeconds) {
        try {
            return future.get(timeoutSeconds, TimeUnit.SECONDS);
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
            onClose.run();
            String err = stderrSnapshot();
            String msg =
                    err.isBlank()
                            ? "ACP 进程意外退出。"
                            : "ACP 进程意外退出：" + AcpProtocol.truncate(err, ERROR_DETAIL_LIMIT);
            failPending(new WeiboException(msg));
            incomingExecutor.shutdownNow();
        }
    }

    private void readStderrLoop() {
        try (BufferedReader reader =
                new BufferedReader(
                        new InputStreamReader(process.stderr(), StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                stderrLock.lock();
                try {
                    if (stderrLength < MAX_STDERR_CHARS) {
                        stderrLines.add(line);
                        stderrLength += line.length() + 1;
                    }
                } finally {
                    stderrLock.unlock();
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
            notificationHandler.accept(message);
            return;
        }
        if (hasMethod && hasId) {
            incomingExecutor.execute(() -> requestHandler.accept(message));
        }
    }

    private void writeJsonLine(ObjectNode payload) throws IOException {
        String serialized = objectMapper.writeValueAsString(payload);
        writeLock.lock();
        try {
            if (closed.get()) {
                throw new IOException("ACP 连接已关闭。");
            }
            stdinWriter.write(serialized);
            stdinWriter.newLine();
            stdinWriter.flush();
        } finally {
            writeLock.unlock();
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
        stderrLock.lock();
        try {
            return String.join("\n", stderrLines).trim();
        } finally {
            stderrLock.unlock();
        }
    }
}
