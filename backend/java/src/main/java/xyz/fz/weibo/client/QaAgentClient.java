package xyz.fz.weibo.client;

import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;

public interface QaAgentClient {

    QaAgentResult run(
            QaAgentRunConfig config,
            String externalSessionId,
            String prompt,
            QaAgentListener listener,
            Consumer<Runnable> cancelRegistrar,
            AtomicBoolean cancelled);

    QaAgentOptions discoverOptions(QaAgentRunConfig config);

    void evict(QaAgentRunConfig config);
}
