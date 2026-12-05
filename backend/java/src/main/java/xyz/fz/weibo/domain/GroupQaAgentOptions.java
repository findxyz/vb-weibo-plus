package xyz.fz.weibo.domain;

import java.util.List;

public record GroupQaAgentOptions(List<GroupQaOption> models, List<GroupQaOption> efforts) {

    public GroupQaAgentOptions {
        models = models == null ? List.of() : List.copyOf(models);
        efforts = efforts == null ? List.of() : List.copyOf(efforts);
    }
}
