package xyz.fz.weibo.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

@Entity
@Table(name = "group_qa_sessions")
public class GroupQaSessionEntity {

    @Id
    @Column(name = "id", nullable = false)
    private String id;

    @Column(name = "gid", nullable = false)
    private long gid;

    @Column(name = "title", nullable = false)
    private String title;

    @Column(name = "agent_id", nullable = false)
    private String agentId;

    @Column(name = "provider", nullable = false)
    private String provider;

    @Column(name = "model", nullable = false)
    private String model;

    @Column(name = "effort", nullable = false)
    private String effort;

    @Column(name = "external_session_id", nullable = false)
    private String externalSessionId;

    @Column(name = "created_at", nullable = false)
    private long createdAt;

    @Column(name = "updated_at", nullable = false)
    private long updatedAt;

    protected GroupQaSessionEntity() {}

    public GroupQaSessionEntity(
            String id,
            long gid,
            String title,
            String agentId,
            String provider,
            String model,
            String effort,
            String externalSessionId,
            long createdAt,
            long updatedAt) {
        this.id = id;
        this.gid = gid;
        this.title = title;
        this.agentId = agentId;
        this.provider = provider;
        this.model = model;
        this.effort = effort;
        this.externalSessionId = externalSessionId;
        this.createdAt = createdAt;
        this.updatedAt = updatedAt;
    }

    public String getId() {
        return id;
    }

    public long getGid() {
        return gid;
    }

    public String getTitle() {
        return title;
    }

    public String getAgentId() {
        return agentId;
    }

    public String getProvider() {
        return provider;
    }

    public String getModel() {
        return model;
    }

    public String getEffort() {
        return effort;
    }

    public String getExternalSessionId() {
        return externalSessionId;
    }

    public long getCreatedAt() {
        return createdAt;
    }

    public long getUpdatedAt() {
        return updatedAt;
    }
}
