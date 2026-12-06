package xyz.fz.weibo.client;

public interface QaAgentClient {

    QaAgentResult run(
            QaAgentRunConfig config,
            String externalSessionId,
            String prompt,
            QaAgentListener listener,
            QaCancelToken cancelToken);

    QaAgentOptions discoverOptions(QaAgentRunConfig config);

    void evict(String agentId);
}
