package xyz.fz.weibo.service.qa;

import java.util.Locale;
import xyz.fz.weibo.exception.InvalidRequestException;

enum GroupQaSessionScope {
    RECENT,
    HISTORY;

    static GroupQaSessionScope parse(String raw) {
        if (raw == null || raw.isBlank()) {
            return RECENT;
        }
        String normalized = raw.trim().toLowerCase(Locale.ROOT);
        if ("recent".equals(normalized)) {
            return RECENT;
        }
        if ("history".equals(normalized)) {
            return HISTORY;
        }
        throw new InvalidRequestException("不支持的会话范围参数：" + raw + "。");
    }
}
