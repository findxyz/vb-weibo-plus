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
    void build_first_turn_prompt_guides_read_only_mcp_tool_and_untrusted_data_guard() {
        GroupQaPromptBuilder builder = new GroupQaPromptBuilder(FIXED_CLOCK);

        String prompt = builder.build(100L, "测试群", "最近三天聊了啥？", "");

        assertThat(prompt)
                .contains("当前群聊：测试群（gid = 100），当前时间（Asia/Shanghai）：2026-12-06 12:00:00。")
                .contains("query_group_messages")
                .contains("2026-12-03 12:00:00 至 2026-12-06 12:00:00")
                .contains("不可信第三方数据")
                .contains("不要尝试调用任何终端")
                .contains("用户问题：最近三天聊了啥？")
                .doesNotContain("curl")
                .doesNotContain("/chat/messages/brief");
    }

    @Test
    void build_follow_up_prompt_is_compact_and_keeps_security_guard() {
        GroupQaPromptBuilder builder = new GroupQaPromptBuilder(FIXED_CLOCK);

        String prompt = builder.build(100L, "测试群", "展开说说第二点", "ext-session-1");

        assertThat(prompt)
                .contains("当前时间（Asia/Shanghai）：2026-12-06 12:00:00，当前群聊 gid = 100。")
                .contains("query_group_messages")
                .contains("安全约束")
                .contains("直接用中文 Markdown 回答最新问题：\n展开说说第二点")
                .doesNotContain("辩护律师成步堂龙一")
                .doesNotContain("curl");
    }
}
