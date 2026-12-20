package xyz.fz.weibo.client;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class HiddenProcessLauncherTest {

    @Test
    void start_runs_process_in_hidden_desktop_with_utf8_pipes_and_env(@TempDir Path tempDir)
            throws Exception {
        boolean windows =
                System.getProperty("os.name", "").toLowerCase(Locale.ROOT).contains("win");
        HiddenProcessLauncher launcher = new HiddenProcessLauncher();
        try {
            if (!windows) {
                HiddenProcess proc =
                        launcher.start(List.of("sh", "-c", "cat"), tempDir, Map.of("QA_TAG", "ok"));
                proc.stdin().write("hello-hidden".getBytes(StandardCharsets.UTF_8));
                proc.stdin().close();
                String out = new String(proc.stdout().readAllBytes(), StandardCharsets.UTF_8);
                assertThat(HiddenProcessLauncher.waitFor(proc, 10, TimeUnit.SECONDS)).isTrue();
                assertThat(HiddenProcessLauncher.exitValue(proc)).isZero();
                assertThat(out).isEqualTo("hello-hidden");
                proc.destroyTree();
                return;
            }

            Path script = tempDir.resolve("check-hidden.ps1");
            String ps =
                    """
                    Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; using System.Text; public class DeskCheck { [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId(); [DllImport("user32.dll")] public static extern IntPtr GetThreadDesktop(uint threadId); [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool GetUserObjectInformationW(IntPtr obj, int index, StringBuilder buf, int len, out int needed); [DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow(); [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h); }'
                    $desk = [DeskCheck]::GetThreadDesktop([DeskCheck]::GetCurrentThreadId())
                    $sb = New-Object System.Text.StringBuilder 256
                    $needed = 0
                    [void][DeskCheck]::GetUserObjectInformationW($desk, 2, $sb, 512, [ref]$needed)
                    $hwnd = [DeskCheck]::GetConsoleWindow()
                    $vis = [DeskCheck]::IsWindowVisible($hwnd)
                    [Console]::InputEncoding = [System.Text.Encoding]::UTF8
                    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
                    $stdinText = [Console]::In.ReadToEnd().Trim()
                    Write-Output ("DESKTOP=" + $sb.ToString() + "|VISIBLE=" + $vis + "|ENV=" + $env:QA_CUSTOM_FLAG + "|IN=" + $stdinText)
                    """;
            Files.writeString(script, ps, StandardCharsets.UTF_8);

            HiddenProcess proc =
                    launcher.start(
                            List.of("powershell.exe", "-NoProfile", "-File", script.toString()),
                            tempDir,
                            Map.of("QA_CUSTOM_FLAG", "hidden-ok"));
            try {
                proc.stdin().write("成步堂隐藏桌面测试".getBytes(StandardCharsets.UTF_8));
                proc.stdin().close();
                String out =
                        new String(proc.stdout().readAllBytes(), StandardCharsets.UTF_8).trim();
                String err =
                        new String(proc.stderr().readAllBytes(), StandardCharsets.UTF_8).trim();
                assertThat(HiddenProcessLauncher.waitFor(proc, 15, TimeUnit.SECONDS)).isTrue();
                assertThat(HiddenProcessLauncher.exitValue(proc)).as("stderr=" + err).isZero();
                assertThat(out)
                        .contains("DESKTOP=" + HiddenProcessLauncher.HIDDEN_DESKTOP_NAME)
                        .contains("VISIBLE=False")
                        .contains("ENV=hidden-ok")
                        .contains("IN=成步堂隐藏桌面测试");
            } finally {
                proc.destroyTree();
            }
        } finally {
            launcher.close();
        }
    }

    @Test
    void build_command_line_escapes_spaces_quotes_and_backslashes() {
        String line =
                Win32Native.buildCommandLine(
                        List.of("C:\\Program Files\\agy.exe", "acp", "--arg", "hello \"world\""));
        assertThat(line)
                .isEqualTo("\"C:\\Program Files\\agy.exe\" acp --arg \"hello \\\"world\\\"\"");
    }
}
