package xyz.fz.weibo.domain;

import java.util.List;

public record GroupQaSessionPage(
        List<GroupQaSessionSummary> items, int page, int size, long total, boolean hasMore) {}
