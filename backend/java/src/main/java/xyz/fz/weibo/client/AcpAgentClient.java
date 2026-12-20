package xyz.fz.weibo.client;

import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.annotation.PreDestroy;
import java.io.IOException;
import java.net.InetAddress;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.ReentrantLock;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import xyz.fz.weibo.VisibleForTesting;
import xyz.fz.weibo.client.exception.WeiboException;

@Component
public class AcpAgentClient implements QaAgentClient {

    private static final String LOOPBACK_ADDRESS =
            InetAddress.getLoopbackAddress().getHostAddress();
    private static final String LOOPBACK_NO_PROXY = LOOPBACK_ADDRESS + ",localhost";

    private final HiddenProcessStarter processStarter;
    private final ObjectMapper objectMapper;
    private final Path workingDirectory;
    private final long idleTimeoutMillis;
    private final ConcurrentMap<String, AcpConnection> connections = new ConcurrentHashMap<>();
    private final ConcurrentMap<String, ReentrantLock> connectionLocks = new ConcurrentHashMap<>();
    private final ScheduledExecutorService reaper;

    @Autowired
    public AcpAgentClient(
            HiddenProcessStarter processStarter,
            ObjectMapper objectMapper,
            @Value("${weibo.qa.idle-timeout-seconds:900}") long idleTimeoutSeconds) {
        this(
                processStarter,
                objectMapper,
                Path.of(System.getProperty("java.io.tmpdir"), "weibo-plus-qa-workspace"),
                idleTimeoutSeconds);
    }

    AcpAgentClient(
            HiddenProcessStarter processStarter,
            ObjectMapper objectMapper,
            Path workingDirectory,
            long idleTimeoutSeconds) {
        this.processStarter = processStarter;
        this.objectMapper = objectMapper;
        this.workingDirectory = workingDirectory;
        this.idleTimeoutMillis = Math.max(30L, idleTimeoutSeconds) * 1000L;
        this.reaper =
                Executors.newSingleThreadScheduledExecutor(runnable -> {
                    Thread thread = new Thread(runnable, "acp-idle-reaper");
                    thread.setDaemon(true);
                    return thread;
                });
        this.reaper.scheduleAtFixedRate(this::evictIdleConnections, 60L, 60L, TimeUnit.SECONDS);
    }

    @Override
    public QaAgentResult run(
            QaAgentRunConfig config,
            String sessionId,
            String externalSessionId,
            String prompt,
            QaMcpServerConfig mcpServer,
            QaAgentListener listener,
            QaCancelToken cancelToken) {
        validateConfig(config);
        QaCancelToken effectiveToken = cancelToken != null ? cancelToken : new QaCancelToken();
        if (effectiveToken.isCancelled()) {
            return new QaAgentResult(externalSessionId == null ? "" : externalSessionId, "");
        }
        AcpConnection connection = acquireConnection(config);
        try {
            return connection.runTurn(
                    config,
                    sessionId,
                    externalSessionId,
                    prompt,
                    mcpServer,
                    listener,
                    effectiveToken);
        } catch (WeiboException e) {
            if (!connection.isAlive()) {
                connections.remove(connectionKey(config), connection);
            }
            throw e;
        }
    }

    @Override
    public QaAgentOptions discoverOptions(QaAgentRunConfig config) {
        validateConfig(config);
        if (config.agentId() == null || config.agentId().isBlank()) {
            AcpConnection temporary = startConnection(config);
            try {
                return temporary.discoverOptions();
            } finally {
                temporary.close();
            }
        }
        AcpConnection connection = acquireConnection(config);
        try {
            return connection.discoverOptions();
        } catch (WeiboException e) {
            if (!connection.isAlive()) {
                connections.remove(connectionKey(config), connection);
            }
            throw e;
        }
    }

    @Override
    public void evict(String agentId) {
        if (agentId == null || agentId.isBlank()) {
            return;
        }
        AcpConnection existing = connections.remove(agentKey(agentId));
        if (existing != null) {
            existing.close();
        }
    }

    @PreDestroy
    public void shutdown() {
        reaper.shutdownNow();
        List<AcpConnection> active = new ArrayList<>(connections.values());
        connections.clear();
        for (AcpConnection connection : active) {
            connection.close();
        }
    }

    @VisibleForTesting
    int activeConnectionCount() {
        return connections.size();
    }

    void evictIdleConnections() {
        evictIdleConnectionsAt(System.currentTimeMillis());
    }

    void evictIdleConnectionsAt(long nowMillis) {
        connections.forEach((key, connection) -> {
            if (!connection.isAlive()
                    || (!connection.hasActiveTurns()
                            && nowMillis - connection.lastUsedMillis() >= idleTimeoutMillis)) {
                if (connections.remove(key, connection)) {
                    connection.close();
                }
            }
        });
    }

    private AcpConnection acquireConnection(QaAgentRunConfig config) {
        String key = connectionKey(config);
        AcpConnection existing = connections.get(key);
        if (existing != null && existing.isAlive()) {
            existing.touch();
            return existing;
        }
        ReentrantLock lock = connectionLocks.computeIfAbsent(key, ignored -> new ReentrantLock());
        lock.lock();
        try {
            AcpConnection current = connections.get(key);
            if (current != null && current.isAlive()) {
                current.touch();
                return current;
            }
            if (current != null) {
                current.close();
                connections.remove(key, current);
            }
            AcpConnection started = startConnection(config);
            connections.put(key, started);
            return started;
        } finally {
            lock.unlock();
        }
    }

    private AcpConnection startConnection(QaAgentRunConfig config) {
        try {
            return AcpConnection.start(
                    processStarter,
                    objectMapper,
                    buildCommand(config),
                    workingDirectory,
                    buildProxyEnvironment(config.proxy()));
        } catch (IOException e) {
            throw new WeiboException("启动 ACP 智能体失败：" + e.getMessage(), e);
        }
    }

    List<String> buildCommand(QaAgentRunConfig config) {
        return parseCommandLine(config.commandPath());
    }

    Map<String, String> buildProxyEnvironment(String proxyValue) {
        Map<String, String> env = new HashMap<>();
        if (proxyValue == null || proxyValue.isBlank()) {
            return env;
        }
        String proxy = proxyValue.trim();
        env.put("HTTP_PROXY", proxy);
        env.put("HTTPS_PROXY", proxy);
        env.put("ALL_PROXY", proxy);
        env.put("http_proxy", proxy);
        env.put("https_proxy", proxy);
        env.put("all_proxy", proxy);
        String mergedNoProxy = mergeNoProxy(System.getenv("NO_PROXY"), System.getenv("no_proxy"));
        env.put("NO_PROXY", mergedNoProxy);
        env.put("no_proxy", mergedNoProxy);
        return env;
    }

    static List<String> parseCommandLine(String rawCommand) {
        String trimmed = rawCommand == null ? "" : rawCommand.trim();
        if (trimmed.isEmpty()) {
            return new ArrayList<>();
        }
        if (!trimmed.contains("\"") && !trimmed.contains("'")) {
            try {
                if (Files.exists(Path.of(trimmed))) {
                    List<String> single = new ArrayList<>();
                    single.add(trimmed);
                    return single;
                }
            } catch (Exception ignored) {
                return splitTokens(trimmed);
            }
        }
        return splitTokens(trimmed);
    }

    private static List<String> splitTokens(String text) {
        List<String> tokens = new ArrayList<>();
        StringBuilder current = new StringBuilder();
        char quote = 0;
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (quote != 0) {
                if (c == quote) {
                    quote = 0;
                } else {
                    current.append(c);
                }
            } else if (c == '"' || c == '\'') {
                quote = c;
            } else if (Character.isWhitespace(c)) {
                if (!current.isEmpty()) {
                    tokens.add(current.toString());
                    current.setLength(0);
                }
            } else {
                current.append(c);
            }
        }
        if (!current.isEmpty()) {
            tokens.add(current.toString());
        }
        return tokens;
    }

    private static String mergeNoProxy(String upper, String lower) {
        String existing = upper != null && !upper.isBlank() ? upper : lower;
        if (existing == null || existing.isBlank()) {
            return LOOPBACK_NO_PROXY;
        }
        StringBuilder merged = new StringBuilder(existing.trim());
        if (!existing.contains(LOOPBACK_ADDRESS)) {
            merged.append(',').append(LOOPBACK_ADDRESS);
        }
        if (!existing.contains("localhost")) {
            merged.append(",localhost");
        }
        return merged.toString();
    }

    private static String agentKey(String agentId) {
        return "agent:" + agentId.trim();
    }

    private static String connectionKey(QaAgentRunConfig config) {
        if (config.agentId() != null && !config.agentId().isBlank()) {
            return agentKey(config.agentId());
        }
        String provider =
                config.provider() == null ? "" : config.provider().trim().toLowerCase(Locale.ROOT);
        String cmd = config.commandPath() == null ? "" : config.commandPath().trim();
        String proxy = config.proxy() == null ? "" : config.proxy().trim();
        return "adhoc:" + provider + '\0' + cmd + '\0' + proxy;
    }

    private static void validateConfig(QaAgentRunConfig config) {
        if (config == null || config.commandPath() == null || config.commandPath().isBlank()) {
            throw new WeiboException("智能体可执行文件路径未配置。");
        }
    }
}
