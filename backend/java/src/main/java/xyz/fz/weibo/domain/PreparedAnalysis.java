package xyz.fz.weibo.domain;

public record PreparedAnalysis(
        long dateMillis, String rawPrompt, String promptText, int messageCount) {}
