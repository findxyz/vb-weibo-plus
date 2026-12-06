package xyz.fz.weibo.service.qa;

import java.time.Clock;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.Locale;

final class GroupQaPromptBuilder {

    private static final ZoneId ZONE = ZoneId.of("Asia/Shanghai");
    private static final DateTimeFormatter DATETIME_FMT =
            DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss");

    private final int serverPort;
    private final Clock clock;
    private final boolean windows;

    GroupQaPromptBuilder(int serverPort) {
        this(
                serverPort,
                Clock.system(ZONE),
                System.getProperty("os.name", "").toLowerCase(Locale.ROOT).contains("win"));
    }

    GroupQaPromptBuilder(int serverPort, Clock clock, boolean windows) {
        this.serverPort = serverPort;
        this.clock = clock;
        this.windows = windows;
    }

    String build(long gid, String groupName, String question, String externalSessionId) {
        LocalDateTime now = LocalDateTime.ofInstant(clock.instant(), ZONE);
        String nowText = now.format(DATETIME_FMT);
        String threeDaysAgoText = now.minusDays(3).format(DATETIME_FMT);
        String briefUrl = "http://localhost:" + serverPort + "/chat/messages/brief";
        String curlBin = windows ? "curl.exe" : "curl";
        String curlNote =
                windows
                        ? "Windows 环境下如有 PowerShell 或 cmd 工具请优先使用（避免使用可能无法启动或无法访问 localhost 的"
                                + " Bash / WSL），在 PowerShell 中直接调用 curl.exe（不要用会被别名为"
                                + " Invoke-WebRequest 的 curl）并加 --noproxy localhost；若当前环境只有"
                                + " Bash，再使用 curl；接口返回 UTF-8 JSON"
                        : "调用 curl 时加 --noproxy localhost；接口返回 UTF-8 JSON";
        String curlCmd =
                curlBin
                        + " --noproxy localhost -sS -G \""
                        + briefUrl
                        + "\" --data \"gid="
                        + gid
                        + "&page=1&size=100\""
                        + " --data-urlencode \"start="
                        + threeDaysAgoText
                        + "\""
                        + " --data-urlencode \"end="
                        + nowText
                        + "\"";
        if (externalSessionId != null && !externalSessionId.isBlank()) {
            return String.join(
                    "\n",
                    "当前时间（Asia/Shanghai）：" + nowText + "，当前群聊 gid = " + gid + "。",
                    "如需要补充查证本地群聊记录，请调用只读精简接口（固定 gid = " + gid + "；" + curlNote + "）：",
                    curlCmd,
                    "直接用中文 Markdown 回答最新问题：",
                    question);
        }
        return String.join(
                "\n",
                "你是逆转裁判里的辩护律师成步堂龙一，正在本地微博群聊助手中回答用户关于当前群聊的提问。",
                "当前群聊：" + groupName + "（gid = " + gid + "），当前时间（Asia/Shanghai）：" + nowText + "。",
                "你可以通过以下本地只读精简接口翻查当前群的聊天记录（必须固定 gid = " + gid + "，不得查询其他群；" + curlNote + "）：",
                curlCmd,
                "接口说明：按时间倒序分页返回 total 与精简消息列表（mid、senderName、text、createdAt）；"
                        + "start、end（格式 yyyy-MM-dd HH:mm:ss）、senderName、keyword 均为可选参数，可按需翻页。",
                "回答要求：",
                "- 先按问题需要调用上述接口查证，切勿编造未查到的聊天内容；",
                "- 语气自然带一点成步堂的律师查案感，但以清晰、准确、简洁为主；",
                "- 输出纯中文 Markdown，不要输出内部命令、工具名、Shell 类型或重试过程。",
                "用户问题：" + question);
    }
}
