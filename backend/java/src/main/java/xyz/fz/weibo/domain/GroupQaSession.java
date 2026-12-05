package xyz.fz.weibo.domain;

import java.util.List;

public record GroupQaSession(
        String id,
        long gid,
        String title,
        String agentId,
        String provider,
        String model,
        String effort,
        long createdAt,
        long updatedAt,
        List<GroupQaTurn> turns) {}
