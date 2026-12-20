package xyz.fz.weibo.client;

public interface QaAgentClient {

    QaAgentResult run(
            QaAgentRunConfig config,
            String sessionId,
            String externalSessionId,
            String prompt,
            QaMcpServerConfig mcpServer,
            QaAgentListener listener,
            QaCancelToken cancelToken);

    QaAgentOptions discoverOptions(QaAgentRunConfig config);

    void evict(String agentId);
}
