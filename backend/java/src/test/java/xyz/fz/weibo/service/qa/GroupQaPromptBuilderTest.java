package xyz.fz.weibo.service.qa;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneId;
import org.junit.jupiter.api.Test;

class GroupQaPromptBuilderTest {

    private static final Clock FIXED_CLOCK =
            Clock.fixed(Instant.parse("2026-12-06T04:00:00Z"), ZoneId.of("Asia/Shanghai"));

    @Test
    void build_first_turn_windows_prompt_uses_curl_exe_and_three_day_window() {
        GroupQaPromptBuilder builder = new GroupQaPromptBuilder(18080, FIXED_CLOCK, true);

        String prompt = builder.build(100L, "测试群", "最近三天聊了啥？", "");

        assertThat(prompt)
                .contains("当前群聊：测试群（gid = 100），当前时间（Asia/Shanghai）：2026-12-06 12:00:00。")
                .contains(
                        "curl.exe --noproxy localhost -sS -G \"http://localhost:18080/chat/messages/brief\"")
                .contains("gid=100&page=1&size=100")
                .contains("--data-urlencode \"start=2026-12-03 12:00:00\"")
                .contains("--data-urlencode \"end=2026-12-06 12:00:00\"")
                .contains("PowerShell")
                .contains("若当前环境只有 Bash，再使用 curl")
                .contains("UTF-8 JSON")
                .contains("用户问题：最近三天聊了啥？");
    }

    @Test
    void build_first_turn_posix_prompt_uses_plain_curl_without_windows_note() {
        GroupQaPromptBuilder builder = new GroupQaPromptBuilder(19090, FIXED_CLOCK, false);

        String prompt = builder.build(200L, "Linux群", "今天发生了什么？", null);

        assertThat(prompt)
                .contains(
                        "curl --noproxy localhost -sS -G \"http://localhost:19090/chat/messages/brief\"")
                .contains("调用 curl 时加 --noproxy localhost；接口返回 UTF-8 JSON")
                .doesNotContain("curl.exe")
                .doesNotContain("PowerShell");
    }

    @Test
    void build_follow_up_prompt_is_compact_when_external_session_exists() {
        GroupQaPromptBuilder builder = new GroupQaPromptBuilder(18080, FIXED_CLOCK, true);

        String prompt = builder.build(100L, "测试群", "展开说说第二点", "ext-session-1");

        assertThat(prompt)
                .contains("当前时间（Asia/Shanghai）：2026-12-06 12:00:00，当前群聊 gid = 100。")
                .contains("直接用中文 Markdown 回答最新问题：\n展开说说第二点")
                .doesNotContain("辩护律师成步堂龙一");
    }
}
