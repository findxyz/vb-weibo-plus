package xyz.fz.weibo.domain;

import java.util.List;

public record MessageCursorResult(
        Group group,
        List<MessageView> items,
        int size,
        boolean hasMore,
        Long nextBeforeCreatedAt,
        Long nextBeforeMid,
        Long nextAfterCreatedAt,
        Long nextAfterMid) {}
