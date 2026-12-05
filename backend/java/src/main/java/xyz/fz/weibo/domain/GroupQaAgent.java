package xyz.fz.weibo.domain;

public record GroupQaAgent(
        String id,
        String name,
        String provider,
        String commandPath,
        String proxy,
        String model,
        String effort,
        long createdAt,
        long updatedAt) {}
