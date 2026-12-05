package xyz.fz.weibo.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

@Entity
@Table(name = "group_qa_agents")
public class GroupQaAgentEntity {

    @Id
    @Column(name = "id", nullable = false)
    private String id;

    @Column(name = "name", nullable = false)
    private String name;

    @Column(name = "provider", nullable = false)
    private String provider;

    @Column(name = "command_path", nullable = false)
    private String commandPath;

    @Column(name = "proxy", nullable = false)
    private String proxy;

    @Column(name = "model", nullable = false)
    private String model;

    @Column(name = "effort", nullable = false)
    private String effort;

    @Column(name = "created_at", nullable = false)
    private long createdAt;

    @Column(name = "updated_at", nullable = false)
    private long updatedAt;

    protected GroupQaAgentEntity() {}

    public GroupQaAgentEntity(
            String id,
            String name,
            String provider,
            String commandPath,
            String proxy,
            String model,
            String effort,
            long createdAt,
            long updatedAt) {
        this.id = id;
        this.name = name;
        this.provider = provider;
        this.commandPath = commandPath;
        this.proxy = proxy;
        this.model = model;
        this.effort = effort;
        this.createdAt = createdAt;
        this.updatedAt = updatedAt;
    }

    public String getId() {
        return id;
    }

    public String getName() {
        return name;
    }

    public String getProvider() {
        return provider;
    }

    public String getCommandPath() {
        return commandPath;
    }

    public String getProxy() {
        return proxy;
    }

    public String getModel() {
        return model;
    }

    public String getEffort() {
        return effort;
    }

    public long getCreatedAt() {
        return createdAt;
    }

    public long getUpdatedAt() {
        return updatedAt;
    }
}
