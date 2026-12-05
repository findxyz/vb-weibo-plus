package xyz.fz.weibo.domain;

public record GroupQaTurn(
        long id,
        String question,
        String answer,
        String model,
        String effort,
        String status,
        long createdAt) {}
