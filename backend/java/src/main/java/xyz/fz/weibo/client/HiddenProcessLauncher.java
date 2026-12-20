package xyz.fz.weibo.client;

import com.sun.jna.Memory;
import com.sun.jna.Pointer;
import com.sun.jna.WString;
import com.sun.jna.ptr.IntByReference;
import com.sun.jna.ptr.PointerByReference;
import jakarta.annotation.PreDestroy;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.springframework.stereotype.Component;
import xyz.fz.weibo.VisibleForTesting;

@Component
public class HiddenProcessLauncher implements HiddenProcessStarter {

    static final String HIDDEN_DESKTOP_NAME = "WeiboPlusQaHidden";
    private static final boolean IS_WINDOWS =
            System.getProperty("os.name", "").toLowerCase(Locale.ROOT).contains("win");

    private final Object desktopLock = new Object();
    private Pointer hiddenDesktopHandle;
    private boolean desktopAttempted;

    @Override
    public HiddenProcess start(
            List<String> command, Path workingDirectory, Map<String, String> extraEnv)
            throws IOException {
        if (command == null || command.isEmpty()) {
            throw new IOException("启动命令不能为空。");
        }
        if (IS_WINDOWS) {
            return startWindowsHidden(command, workingDirectory, extraEnv);
        }
        return startStandard(command, workingDirectory, extraEnv);
    }

    @PreDestroy
    public void close() {
        synchronized (desktopLock) {
            if (hiddenDesktopHandle != null) {
                Win32Native.User32.INSTANCE.closeDesktop(hiddenDesktopHandle);
                hiddenDesktopHandle = null;
            }
        }
    }

    @VisibleForTesting
    static boolean waitFor(HiddenProcess process, long timeout, TimeUnit unit)
            throws InterruptedException {
        if (process instanceof JdkHiddenProcess jdk) {
            return jdk.waitFor(timeout, unit);
        }
        if (process instanceof WindowsHiddenProcess win) {
            return win.waitFor(timeout, unit);
        }
        throw new IllegalArgumentException("不支持的 HiddenProcess 实现。");
    }

    @VisibleForTesting
    static int exitValue(HiddenProcess process) {
        if (process instanceof JdkHiddenProcess jdk) {
            return jdk.exitValue();
        }
        if (process instanceof WindowsHiddenProcess win) {
            return win.exitValue();
        }
        throw new IllegalArgumentException("不支持的 HiddenProcess 实现。");
    }

    private HiddenProcess startStandard(
            List<String> command, Path workingDirectory, Map<String, String> extraEnv)
            throws IOException {
        ProcessBuilder builder = new ProcessBuilder(command);
        if (workingDirectory != null) {
            builder.directory(workingDirectory.toFile());
        }
        if (extraEnv != null && !extraEnv.isEmpty()) {
            builder.environment().putAll(extraEnv);
        }
        Process process = builder.start();
        return new JdkHiddenProcess(process);
    }

    private HiddenProcess startWindowsHidden(
            List<String> command, Path workingDirectory, Map<String, String> extraEnv)
            throws IOException {
        Win32Native.Kernel32 kernel32 = Win32Native.Kernel32.INSTANCE;
        Win32Native.SecurityAttributes inheritAttrs = new Win32Native.SecurityAttributes();
        inheritAttrs.inheritHandle = 1;

        Pointer stdinRead = null;
        Pointer stdinWrite = null;
        Pointer stdoutRead = null;
        Pointer stdoutWrite = null;
        Pointer stderrRead = null;
        Pointer stderrWrite = null;
        try {
            PointerByReference readRef = new PointerByReference();
            PointerByReference writeRef = new PointerByReference();
            if (!kernel32.createPipe(readRef, writeRef, inheritAttrs, 0)) {
                throw win32Error("创建标准输入管道失败", kernel32.getLastError());
            }
            stdinRead = readRef.getValue();
            stdinWrite = writeRef.getValue();
            kernel32.setHandleInformation(stdinWrite, Win32Native.HANDLE_FLAG_INHERIT, 0);

            if (!kernel32.createPipe(readRef, writeRef, inheritAttrs, 0)) {
                throw win32Error("创建标准输出管道失败", kernel32.getLastError());
            }
            stdoutRead = readRef.getValue();
            stdoutWrite = writeRef.getValue();
            kernel32.setHandleInformation(stdoutRead, Win32Native.HANDLE_FLAG_INHERIT, 0);

            if (!kernel32.createPipe(readRef, writeRef, inheritAttrs, 0)) {
                throw win32Error("创建标准错误管道失败", kernel32.getLastError());
            }
            stderrRead = readRef.getValue();
            stderrWrite = writeRef.getValue();
            kernel32.setHandleInformation(stderrRead, Win32Native.HANDLE_FLAG_INHERIT, 0);

            Win32Native.StartupInfoW startupInfo = new Win32Native.StartupInfoW();
            startupInfo.flags = Win32Native.STARTF_USESTDHANDLES | Win32Native.STARTF_USESHOWWINDOW;
            startupInfo.showWindow = Win32Native.SW_HIDE;
            startupInfo.stdInput = stdinRead;
            startupInfo.stdOutput = stdoutWrite;
            startupInfo.stdError = stderrWrite;
            String desktopName = ensureHiddenDesktop();
            if (desktopName != null) {
                startupInfo.desktop = new WString(desktopName);
            }

            List<String> resolvedCommand = resolveWindowsCommand(command);
            char[] cmdLine = toNullTerminatedChars(Win32Native.buildCommandLine(resolvedCommand));
            Memory envBlock = buildEnvironmentBlock(extraEnv);
            WString cwd =
                    workingDirectory == null ? null : new WString(workingDirectory.toString());
            Win32Native.ProcessInformation procInfo = new Win32Native.ProcessInformation();

            boolean ok =
                    kernel32.createProcessW(
                            null,
                            cmdLine,
                            null,
                            null,
                            true,
                            Win32Native.CREATE_NO_WINDOW | Win32Native.CREATE_UNICODE_ENVIRONMENT,
                            envBlock,
                            cwd,
                            startupInfo,
                            procInfo);
            if (!ok) {
                int code = kernel32.getLastError();
                throw win32Error("CreateProcessW 启动失败（" + resolvedCommand.get(0) + "）", code);
            }

            closeHandleQuietly(stdinRead);
            stdinRead = null;
            closeHandleQuietly(stdoutWrite);
            stdoutWrite = null;
            closeHandleQuietly(stderrWrite);
            stderrWrite = null;
            closeHandleQuietly(procInfo.thread);

            return new WindowsHiddenProcess(
                    procInfo.process,
                    Integer.toUnsignedLong(procInfo.processId),
                    stdinWrite,
                    stdoutRead,
                    stderrRead);
        } catch (IOException e) {
            closeHandleQuietly(stdinRead);
            closeHandleQuietly(stdinWrite);
            closeHandleQuietly(stdoutRead);
            closeHandleQuietly(stdoutWrite);
            closeHandleQuietly(stderrRead);
            closeHandleQuietly(stderrWrite);
            throw e;
        }
    }

    private List<String> resolveWindowsCommand(List<String> command) {
        String exe = command.get(0);
        String lower = exe.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".cmd") || lower.endsWith(".bat")) {
            List<String> wrapped = new ArrayList<>(command.size() + 2);
            wrapped.add("cmd.exe");
            wrapped.add("/c");
            wrapped.addAll(command);
            return wrapped;
        }
        return command;
    }

    private String ensureHiddenDesktop() {
        synchronized (desktopLock) {
            if (!desktopAttempted) {
                desktopAttempted = true;
                hiddenDesktopHandle =
                        Win32Native.User32.INSTANCE.createDesktopW(
                                new WString(HIDDEN_DESKTOP_NAME),
                                null,
                                null,
                                0,
                                Win32Native.DESKTOP_ACCESS,
                                null);
            }
            return hiddenDesktopHandle != null ? HIDDEN_DESKTOP_NAME : null;
        }
    }

    private Memory buildEnvironmentBlock(Map<String, String> extraEnv) {
        Map<String, String> merged = new HashMap<>(System.getenv());
        if (extraEnv != null) {
            for (Map.Entry<String, String> entry : extraEnv.entrySet()) {
                putCaseInsensitive(merged, entry.getKey(), entry.getValue());
            }
        }
        List<Map.Entry<String, String>> entries = new ArrayList<>(merged.entrySet());
        entries.sort(Comparator.comparing(Map.Entry::getKey, String.CASE_INSENSITIVE_ORDER));
        StringBuilder block = new StringBuilder();
        for (Map.Entry<String, String> entry : entries) {
            if (entry.getKey() == null || entry.getKey().isEmpty() || entry.getValue() == null) {
                continue;
            }
            block.append(entry.getKey()).append('=').append(entry.getValue()).append('\0');
        }
        block.append('\0');
        byte[] bytes = block.toString().getBytes(StandardCharsets.UTF_16LE);
        Memory memory = new Memory(bytes.length);
        memory.write(0, bytes, 0, bytes.length);
        return memory;
    }

    private void putCaseInsensitive(Map<String, String> map, String key, String value) {
        if (key == null || key.isEmpty()) {
            return;
        }
        String existingKey = null;
        for (String candidate : map.keySet()) {
            if (candidate.equalsIgnoreCase(key)) {
                existingKey = candidate;
                break;
            }
        }
        if (existingKey != null) {
            map.remove(existingKey);
        }
        if (value != null) {
            map.put(key, value);
        }
    }

    private static char[] toNullTerminatedChars(String value) {
        char[] chars = new char[value.length() + 1];
        value.getChars(0, value.length(), chars, 0);
        chars[value.length()] = '\0';
        return chars;
    }

    private static IOException win32Error(String message, int errorCode) {
        return new IOException(message + "，Win32 错误码 = " + errorCode);
    }

    private static void closeHandleQuietly(Pointer handle) {
        if (handle != null) {
            Win32Native.Kernel32.INSTANCE.closeHandle(handle);
        }
    }

    private static final class JdkHiddenProcess implements HiddenProcess {

        private final Process delegate;

        private JdkHiddenProcess(Process delegate) {
            this.delegate = delegate;
        }

        @Override
        public long pid() {
            return delegate.pid();
        }

        @Override
        public OutputStream stdin() {
            return delegate.getOutputStream();
        }

        @Override
        public InputStream stdout() {
            return delegate.getInputStream();
        }

        @Override
        public InputStream stderr() {
            return delegate.getErrorStream();
        }

        @Override
        public boolean isAlive() {
            return delegate.isAlive();
        }

        private boolean waitFor(long timeout, TimeUnit unit) throws InterruptedException {
            return delegate.waitFor(timeout, unit);
        }

        private int exitValue() {
            return delegate.exitValue();
        }

        @Override
        public void destroyTree() {
            try {
                delegate.descendants().forEach(ProcessHandle::destroyForcibly);
            } catch (Exception ignored) {
                delegate.destroyForcibly();
                return;
            }
            delegate.destroyForcibly();
        }
    }

    private static final class WindowsHiddenProcess implements HiddenProcess {

        private final Pointer processHandle;
        private final long pid;
        private final WinPipeOutputStream stdin;
        private final WinPipeInputStream stdout;
        private final WinPipeInputStream stderr;
        private final AtomicBoolean closed = new AtomicBoolean(false);

        private WindowsHiddenProcess(
                Pointer processHandle,
                long pid,
                Pointer stdinWrite,
                Pointer stdoutRead,
                Pointer stderrRead) {
            this.processHandle = processHandle;
            this.pid = pid;
            this.stdin = new WinPipeOutputStream(stdinWrite);
            this.stdout = new WinPipeInputStream(stdoutRead);
            this.stderr = new WinPipeInputStream(stderrRead);
        }

        @Override
        public long pid() {
            return pid;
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
            if (closed.get()) {
                return false;
            }
            return Win32Native.Kernel32.INSTANCE.waitForSingleObject(processHandle, 0)
                    == Win32Native.WAIT_TIMEOUT;
        }

        private boolean waitFor(long timeout, TimeUnit unit) throws InterruptedException {
            long remainingMs = Math.max(0L, unit.toMillis(timeout));
            long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(remainingMs);
            while (true) {
                if (Thread.interrupted()) {
                    throw new InterruptedException("等待子进程结束被中断。");
                }
                if (closed.get()) {
                    return true;
                }
                long leftMs =
                        Math.max(0L, TimeUnit.NANOSECONDS.toMillis(deadline - System.nanoTime()));
                int sliceMs = (int) Math.min(200L, leftMs);
                int wait =
                        Win32Native.Kernel32.INSTANCE.waitForSingleObject(processHandle, sliceMs);
                if (wait == Win32Native.WAIT_OBJECT_0) {
                    return true;
                }
                if (leftMs <= 0L) {
                    return false;
                }
            }
        }

        private int exitValue() {
            IntByReference code = new IntByReference();
            if (!Win32Native.Kernel32.INSTANCE.getExitCodeProcess(processHandle, code)) {
                return -1;
            }
            if (code.getValue() == Win32Native.STILL_ACTIVE) {
                throw new IllegalThreadStateException("子进程尚未退出。");
            }
            return code.getValue();
        }

        @Override
        public void destroyTree() {
            ProcessHandle.of(pid)
                    .ifPresent(handle -> {
                        try {
                            handle.descendants().forEach(ProcessHandle::destroyForcibly);
                        } catch (Exception ignored) {
                            return;
                        }
                    });
            if (closed.compareAndSet(false, true)) {
                Win32Native.Kernel32.INSTANCE.terminateProcess(processHandle, 1);
                closeQuietly(stdin);
                closeQuietly(stdout);
                closeQuietly(stderr);
                Win32Native.Kernel32.INSTANCE.closeHandle(processHandle);
            }
        }

        private static void closeQuietly(AutoCloseable closeable) {
            try {
                closeable.close();
            } catch (Exception ignored) {
                return;
            }
        }
    }

    private static final class WinPipeInputStream extends InputStream {

        private final Pointer handle;
        private final AtomicBoolean closed = new AtomicBoolean(false);

        private WinPipeInputStream(Pointer handle) {
            this.handle = handle;
        }

        @Override
        public int read() throws IOException {
            byte[] one = new byte[1];
            int count = read(one, 0, 1);
            return count < 0 ? -1 : one[0] & 0xFF;
        }

        @Override
        public int read(byte[] buffer, int offset, int length) throws IOException {
            if (closed.get()) {
                return -1;
            }
            if (length == 0) {
                return 0;
            }
            byte[] chunk = offset == 0 ? buffer : new byte[length];
            IntByReference bytesRead = new IntByReference();
            boolean ok =
                    Win32Native.Kernel32.INSTANCE.readFile(handle, chunk, length, bytesRead, null);
            if (!ok) {
                int err = Win32Native.Kernel32.INSTANCE.getLastError();
                if (err == Win32Native.ERROR_BROKEN_PIPE || closed.get()) {
                    return -1;
                }
                throw win32Error("读取子进程管道失败", err);
            }
            int read = bytesRead.getValue();
            if (read == 0) {
                return -1;
            }
            if (offset != 0) {
                System.arraycopy(chunk, 0, buffer, offset, read);
            }
            return read;
        }

        @Override
        public void close() {
            if (closed.compareAndSet(false, true)) {
                Win32Native.Kernel32.INSTANCE.closeHandle(handle);
            }
        }
    }

    private static final class WinPipeOutputStream extends OutputStream {

        private final Pointer handle;
        private final AtomicBoolean closed = new AtomicBoolean(false);

        private WinPipeOutputStream(Pointer handle) {
            this.handle = handle;
        }

        @Override
        public void write(int b) throws IOException {
            write(new byte[] {(byte) b}, 0, 1);
        }

        @Override
        public void write(byte[] buffer, int offset, int length) throws IOException {
            if (closed.get()) {
                throw new IOException("子进程输入管道已关闭。");
            }
            int remaining = length;
            int cursor = offset;
            while (remaining > 0) {
                byte[] chunk;
                if (cursor == 0 && remaining == buffer.length) {
                    chunk = buffer;
                } else {
                    chunk = new byte[remaining];
                    System.arraycopy(buffer, cursor, chunk, 0, remaining);
                }
                IntByReference written = new IntByReference();
                boolean ok =
                        Win32Native.Kernel32.INSTANCE.writeFile(
                                handle, chunk, remaining, written, null);
                if (!ok) {
                    throw win32Error("写入子进程管道失败", Win32Native.Kernel32.INSTANCE.getLastError());
                }
                int count = written.getValue();
                if (count <= 0) {
                    throw new IOException("写入子进程管道返回 0 字节。");
                }
                cursor += count;
                remaining -= count;
            }
        }

        @Override
        public void close() {
            if (closed.compareAndSet(false, true)) {
                Win32Native.Kernel32.INSTANCE.closeHandle(handle);
            }
        }
    }
}
