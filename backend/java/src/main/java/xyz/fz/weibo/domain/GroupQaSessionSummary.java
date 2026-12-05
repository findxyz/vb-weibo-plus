package xyz.fz.weibo.domain;

public record GroupQaSessionSummary(
        String id,
        long gid,
        String title,
        String agentId,
        String provider,
        String model,
        String effort,
        long createdAt,
        long updatedAt) {}
