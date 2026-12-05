package xyz.fz.weibo.client;

public interface QaAgentListener {

    void onSession(String externalSessionId);

    void onToolCall(String toolName);

    void onDelta(String delta);
}
