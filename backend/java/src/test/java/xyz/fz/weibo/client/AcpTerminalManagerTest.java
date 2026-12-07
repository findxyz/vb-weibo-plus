package xyz.fz.weibo.client;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class AcpTerminalManagerTest {

    private final ObjectMapper objectMapper = new ObjectMapper();

    @Test
    void create_wait_output_injects_loopback_no_proxy_and_truncates_on_utf8_boundary(
            @TempDir Path tempDir) throws Exception {
        ObjectNode createParams = objectMapper.createObjectNode();
        createParams.put("sessionId", "s-1");
        createParams.put("command", "curl.exe");
        ArrayNode args = createParams.putArray("args");
        args.add("--version");
        createParams.put("outputByteLimit", 10);

        AtomicReference<Map<String, String>> capturedEnv = new AtomicReference<>();
        String utf8Payload = "成步堂龙一法庭调查记录";
        HiddenProcessStarter starter =
                (command, cwd, env) -> {
                    capturedEnv.set(env);
                    return new StaticHiddenProcess(utf8Payload.getBytes(StandardCharsets.UTF_8), 0);
                };
        AcpTerminalManager manager =
                new AcpTerminalManager(starter, objectMapper, tempDir, "127.0.0.1,localhost");
        String terminalId = manager.create(createParams).path("terminalId").asText();

        assertThat(capturedEnv.get().get("NO_PROXY")).isEqualTo("127.0.0.1,localhost");
        assertThat(capturedEnv.get().get("no_proxy")).isEqualTo("127.0.0.1,localhost");

        ObjectNode idParams = objectMapper.createObjectNode().put("terminalId", terminalId);
        ObjectNode waitResult = manager.waitForExit(idParams);
        assertThat(waitResult.path("exitCode").asInt()).isZero();

        ObjectNode outputResult = manager.output(idParams);
        String outputText = outputResult.path("output").asText();
        assertThat(outputResult.path("truncated").asBoolean()).isTrue();
        assertThat(outputText.getBytes(StandardCharsets.UTF_8).length).isLessThanOrEqualTo(10);
        assertThat(outputText).doesNotContain(Character.toString(0xFFFD)).endsWith("记录");
        assertThat(outputResult.path("exitStatus").path("exitCode").asInt()).isZero();

        manager.release(idParams);
        assertThatThrownBy(() -> manager.output(idParams))
                .isInstanceOf(IOException.class)
                .hasMessageContaining("终端不存在");
    }

    @Test
    void kill_and_release_session_only_destroy_matching_terminals(@TempDir Path tempDir)
            throws Exception {
        BlockingHiddenProcess procA = new BlockingHiddenProcess(101L);
        BlockingHiddenProcess procB = new BlockingHiddenProcess(102L);
        AtomicReference<BlockingHiddenProcess> next = new AtomicReference<>(procA);
        HiddenProcessStarter starter =
                (command, cwd, env) -> {
                    BlockingHiddenProcess chosen = next.get();
                    next.set(procB);
                    return chosen;
                };

        AcpTerminalManager manager =
                new AcpTerminalManager(starter, objectMapper, tempDir, "127.0.0.1,localhost");
        String termA =
                manager.create(
                                objectMapper
                                        .createObjectNode()
                                        .put("sessionId", "s-a")
                                        .put("command", "cmd"))
                        .path("terminalId")
                        .asText();
        String termB =
                manager.create(
                                objectMapper
                                        .createObjectNode()
                                        .put("sessionId", "s-b")
                                        .put("command", "cmd"))
                        .path("terminalId")
                        .asText();

        assertThat(termB).isNotBlank();
        manager.kill(objectMapper.createObjectNode().put("terminalId", termA));
        assertThat(procA.isAlive()).isFalse();
        assertThat(procB.isAlive()).isTrue();

        manager.releaseSession("s-b");
        assertThat(procB.isAlive()).isFalse();
        assertThatThrownBy(() ->
                        manager.output(objectMapper.createObjectNode().put("terminalId", termB)))
                .isInstanceOf(IOException.class);
        manager.closeAll();
    }

    @Test
    void create_uses_bound_session_cwd_by_default_and_honors_explicit_cwd(@TempDir Path tempDir)
            throws Exception {
        Path defaultDir = tempDir.resolve("default");
        Path sessionDir = tempDir.resolve("sessions").resolve("s-1");
        Path explicitDir = tempDir.resolve("explicit");
        Files.createDirectories(explicitDir);

        AtomicReference<Path> capturedCwd = new AtomicReference<>();
        HiddenProcessStarter starter =
                (command, cwd, env) -> {
                    capturedCwd.set(cwd);
                    return new StaticHiddenProcess(new byte[0], 0);
                };

        AcpTerminalManager manager =
                new AcpTerminalManager(starter, objectMapper, defaultDir, "127.0.0.1,localhost");
        manager.bindSessionWorkingDirectory("s-1", sessionDir);

        manager.create(
                objectMapper.createObjectNode().put("sessionId", "s-1").put("command", "cmd"));
        assertThat(capturedCwd.get()).isEqualTo(sessionDir);

        manager.create(
                objectMapper
                        .createObjectNode()
                        .put("sessionId", "s-1")
                        .put("command", "cmd")
                        .put("cwd", explicitDir.toString()));
        assertThat(capturedCwd.get()).isEqualTo(explicitDir);

        manager.closeAll();
    }

    private static final class StaticHiddenProcess implements HiddenProcess {

        private final InputStream stdout;
        private final InputStream stderr = InputStream.nullInputStream();
        private final OutputStream stdin = new ByteArrayOutputStream();
        private final int exitCode;

        private StaticHiddenProcess(byte[] stdoutBytes, int exitCode) {
            this.stdout = new ByteArrayInputStream(stdoutBytes);
            this.exitCode = exitCode;
        }

        @Override
        public OutputStream stdin() {
            return stdin;
        }

        @Override
        public InputStream stdout() {
            return stdout;
        }

        @Override
        public InputStream stderr() {
            return stderr;
        }

        @Override
        public boolean isAlive() {
            return false;
        }

        @Override
        public boolean waitFor(long timeout, TimeUnit unit) {
            return true;
        }

        @Override
        public int exitValue() {
            return exitCode;
        }

        @Override
        public long pid() {
            return 1L;
        }

        @Override
        public void destroyTree() {}
    }

    private static final class BlockingHiddenProcess implements HiddenProcess {

        private final long pid;
        private final AtomicBoolean alive = new AtomicBoolean(true);
        private final CountDownLatch done = new CountDownLatch(1);
        private final OutputStream stdin = new ByteArrayOutputStream();

        private BlockingHiddenProcess(long pid) {
            this.pid = pid;
        }

        @Override
        public OutputStream stdin() {
            return stdin;
        }

        @Override
        public InputStream stdout() {
            return InputStream.nullInputStream();
        }

        @Override
        public InputStream stderr() {
            return InputStream.nullInputStream();
        }

        @Override
        public boolean isAlive() {
            return alive.get();
        }

        @Override
        public boolean waitFor(long timeout, TimeUnit unit) throws InterruptedException {
            return done.await(timeout, unit);
        }

        @Override
        public int exitValue() {
            if (alive.get()) {
                throw new IllegalThreadStateException();
            }
            return -1;
        }

        @Override
        public long pid() {
            return pid;
        }

        @Override
        public void destroyTree() {
            alive.set(false);
            done.countDown();
        }
    }
}
