package xyz.fz.weibo.client;

import java.util.List;

public record QaAgentOptions(List<QaAgentOption> models, List<QaAgentOption> efforts) {

    public QaAgentOptions {
        models = models == null ? List.of() : List.copyOf(models);
        efforts = efforts == null ? List.of() : List.copyOf(efforts);
    }
}
