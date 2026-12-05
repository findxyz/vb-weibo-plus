package xyz.fz.weibo.domain;

import java.util.List;

public record MessageBriefResult(
        long gid, long total, int page, int size, List<MessageBrief> items) {}
