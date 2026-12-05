package xyz.fz.weibo.model.request;

public record GroupQaAskRequest(long gid, String sessionId, String agentId, String question) {}
