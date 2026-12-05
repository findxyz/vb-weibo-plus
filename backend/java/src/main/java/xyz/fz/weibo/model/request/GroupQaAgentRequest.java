package xyz.fz.weibo.model.request;

public record GroupQaAgentRequest(
        String name,
        String provider,
        String commandPath,
        String proxy,
        String model,
        String effort) {}
