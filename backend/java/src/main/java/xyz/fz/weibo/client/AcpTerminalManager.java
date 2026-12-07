package xyz.fz.weibo.client;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentMap;
import java.util.concurrent.TimeUnit;

final class AcpTerminalManager {

    private static final int DEFAULT_OUTPUT_LIMIT = 1_048_576;
    private static final long READER_JOIN_TIMEOUT_MILLIS = 2000L;

    private final HiddenProcessStarter processStarter;
    private final ObjectMapper objectMapper;
    private final Path defaultWorkingDirectory;
    private final String loopbackNoProxy;
    private final ConcurrentMap<String, TerminalHandle> terminals = new ConcurrentHashMap<>();
    private final ConcurrentMap<String, Path> sessionWorkingDirectories = new ConcurrentHashMap<>();

    AcpTerminalManager(
            HiddenProcessStarter processStarter,
            ObjectMapper objectMapper,
            Path defaultWorkingDirectory,
            String loopbackNoProxy) {
        this.processStarter = processStarter;
        this.objectMapper = objectMapper;
        this.defaultWorkingDirectory = defaultWorkingDirectory;
        this.loopbackNoProxy = loopbackNoProxy;
    }

    void bindSessionWorkingDirectory(String sessionId, Path workingDirectory) {
        if (sessionId == null || sessionId.isBlank() || workingDirectory == null) {
            return;
        }
        sessionWorkingDirectories.put(sessionId, workingDirectory);
    }

    ObjectNode create(JsonNode params) throws IOException {
        String command = params.path("command").asText("").trim();
        if (command.isEmpty()) {
            throw new IOException("terminal/create 缺少 command 参数。");
        }
        List<String> argv = new ArrayList<>();
        argv.add(command);
        JsonNode argsNode = params.path("args");
        if (argsNode.isArray()) {
            for (JsonNode arg : argsNode) {
                argv.add(arg.asText(""));
            }
        }
        Map<String, String> env = new HashMap<>();
        JsonNode envNode = params.path("env");
        if (envNode.isArray()) {
            for (JsonNode item : envNode) {
                String name = item.path("name").asText("");
                if (!name.isEmpty()) {
                    env.put(name, item.path("value").asText(""));
                }
            }
        }
        env.putIfAbsent("NO_PROXY", loopbackNoProxy);
        env.putIfAbsent("no_proxy", loopbackNoProxy);

        String sessionId = params.path("sessionId").asText("");
        Path cwd = resolveWorkingDirectory(sessionId, params.path("cwd").asText(""));
        int limit = params.path("outputByteLimit").asInt(DEFAULT_OUTPUT_LIMIT);
        int effectiveLimit = limit > 0 ? limit : DEFAULT_OUTPUT_LIMIT;

        HiddenProcess process = processStarter.start(argv, cwd, env);
        try {
            process.stdin().close();
        } catch (IOException ignored) {
            process.destroyTree();
            throw ignored;
        }

        String terminalId = "term-" + UUID.randomUUID();
        TerminalHandle handle = new TerminalHandle(sessionId, process, effectiveLimit);
        terminals.put(terminalId, handle);
        handle.startReaders();

        ObjectNode result = objectMapper.createObjectNode();
        result.put("terminalId", terminalId);
        return result;
    }

    ObjectNode output(JsonNode params) throws IOException {
        TerminalHandle handle = requireTerminal(params);
        return handle.snapshot(objectMapper);
    }

    ObjectNode waitForExit(JsonNode params) throws IOException, InterruptedException {
        TerminalHandle handle = requireTerminal(params);
        handle.awaitExit();
        ObjectNode result = objectMapper.createObjectNode();
        Integer exitCode = handle.exitCode();
        if (exitCode == null) {
            result.putNull("exitCode");
        } else {
            result.put("exitCode", exitCode);
        }
        result.putNull("signal");
        return result;
    }

    ObjectNode kill(JsonNode params) throws IOException {
        TerminalHandle handle = requireTerminal(params);
        handle.kill();
        return objectMapper.createObjectNode();
    }

    ObjectNode release(JsonNode params) {
        String terminalId = params.path("terminalId").asText("");
        TerminalHandle handle = terminals.remove(terminalId);
        if (handle != null) {
            handle.kill();
        }
        return objectMapper.createObjectNode();
    }

    void releaseSession(String sessionId) {
        if (sessionId == null || sessionId.isBlank()) {
            return;
        }
        terminals.forEach((id, handle) -> {
            if (sessionId.equals(handle.sessionId)) {
                TerminalHandle removed = terminals.remove(id);
                if (removed != null) {
                    removed.kill();
                }
            }
        });
    }

    void closeAll() {
        sessionWorkingDirectories.clear();
        List<TerminalHandle> remaining = new ArrayList<>(terminals.values());
        terminals.clear();
        for (TerminalHandle handle : remaining) {
            handle.kill();
        }
    }

    private TerminalHandle requireTerminal(JsonNode params) throws IOException {
        String terminalId = params.path("terminalId").asText("");
        TerminalHandle handle = terminals.get(terminalId);
        if (handle == null) {
            throw new IOException("终端不存在或已释放：" + terminalId);
        }
        return handle;
    }

    private Path resolveWorkingDirectory(String sessionId, String rawCwd) throws IOException {
        if (rawCwd != null && !rawCwd.isBlank()) {
            Path candidate = Path.of(rawCwd.trim());
            if (Files.isDirectory(candidate)) {
                return candidate;
            }
        }
        Path fallback =
                sessionId != null && !sessionId.isBlank()
                        ? sessionWorkingDirectories.getOrDefault(sessionId, defaultWorkingDirectory)
                        : defaultWorkingDirectory;
        Files.createDirectories(fallback);
        return fallback;
    }

    private static final class TerminalHandle {

        private final String sessionId;
        private final HiddenProcess process;
        private final int outputByteLimit;
        private final ByteArrayOutputStream outputBuffer = new ByteArrayOutputStream();
        private final Object bufferLock = new Object();
        private boolean truncated;
        private Thread stdoutThread;
        private Thread stderrThread;

        private TerminalHandle(String sessionId, HiddenProcess process, int outputByteLimit) {
            this.sessionId = sessionId;
            this.process = process;
            this.outputByteLimit = outputByteLimit;
        }

        private void startReaders() {
            stdoutThread =
                    Thread.ofPlatform()
                            .daemon()
                            .name("acp-terminal-stdout-" + process.pid())
                            .start(() -> drain(process.stdout()));
            stderrThread =
                    Thread.ofPlatform()
                            .daemon()
                            .name("acp-terminal-stderr-" + process.pid())
                            .start(() -> drain(process.stderr()));
        }

        private void drain(InputStream stream) {
            byte[] buf = new byte[4096];
            try (InputStream in = stream) {
                int read;
                while ((read = in.read(buf)) != -1) {
                    appendBytes(buf, read);
                }
            } catch (IOException ignored) {
                return;
            }
        }

        private void appendBytes(byte[] data, int length) {
            synchronized (bufferLock) {
                outputBuffer.write(data, 0, length);
                if (outputBuffer.size() > outputByteLimit) {
                    byte[] current = outputBuffer.toByteArray();
                    int start = current.length - outputByteLimit;
                    while (start < current.length && (current[start] & 0xC0) == 0x80) {
                        start++;
                    }
                    outputBuffer.reset();
                    outputBuffer.write(current, start, current.length - start);
                    truncated = true;
                }
            }
        }

        private void awaitExit() throws InterruptedException {
            process.waitFor(120, TimeUnit.SECONDS);
            joinReader(stdoutThread);
            joinReader(stderrThread);
        }

        private Integer exitCode() {
            if (process.isAlive()) {
                return null;
            }
            try {
                return process.exitValue();
            } catch (IllegalThreadStateException ignored) {
                return null;
            }
        }

        private ObjectNode snapshot(ObjectMapper mapper) {
            String text;
            boolean wasTruncated;
            synchronized (bufferLock) {
                text = outputBuffer.toString(StandardCharsets.UTF_8);
                wasTruncated = truncated;
            }
            ObjectNode result = mapper.createObjectNode();
            result.put("output", text);
            result.put("truncated", wasTruncated);
            Integer code = exitCode();
            if (code != null) {
                ObjectNode exitStatus = mapper.createObjectNode();
                exitStatus.put("exitCode", code);
                exitStatus.putNull("signal");
                result.set("exitStatus", exitStatus);
            }
            return result;
        }

        private void kill() {
            process.destroyTree();
        }

        private static void joinReader(Thread thread) throws InterruptedException {
            if (thread != null) {
                thread.join(READER_JOIN_TIMEOUT_MILLIS);
            }
        }
    }
}
