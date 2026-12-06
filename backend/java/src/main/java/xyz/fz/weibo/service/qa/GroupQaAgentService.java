package xyz.fz.weibo.service.qa;

import java.util.List;
import java.util.Locale;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import xyz.fz.weibo.client.QaAgentClient;
import xyz.fz.weibo.client.QaAgentOptions;
import xyz.fz.weibo.client.QaAgentRunConfig;
import xyz.fz.weibo.domain.GroupQaAgent;
import xyz.fz.weibo.domain.GroupQaAgentOptions;
import xyz.fz.weibo.domain.GroupQaOption;
import xyz.fz.weibo.entity.GroupQaAgentEntity;
import xyz.fz.weibo.exception.InvalidRequestException;
import xyz.fz.weibo.model.request.GroupQaAgentProbeRequest;
import xyz.fz.weibo.model.request.GroupQaAgentRequest;
import xyz.fz.weibo.repository.GroupQaAgentRepository;
import xyz.fz.weibo.service.exception.ResourceNotFoundException;

@Service
public class GroupQaAgentService {

    private static final String SUPPORTED_PROVIDER = "acp";

    private final GroupQaAgentRepository agentRepository;
    private final QaAgentClient agentClient;
    private final int timeoutSeconds;

    public GroupQaAgentService(
            GroupQaAgentRepository agentRepository,
            QaAgentClient agentClient,
            @Value("${weibo.qa.timeout-seconds:1800}") int timeoutSeconds) {
        this.agentRepository = agentRepository;
        this.agentClient = agentClient;
        this.timeoutSeconds = timeoutSeconds;
    }

    public List<GroupQaAgent> listAgents() {
        return agentRepository.findAllByOrderByUpdatedAtDesc().stream().map(this::toAgent).toList();
    }

    public GroupQaAgent createAgent(GroupQaAgentRequest request) {
        validateAgentRequest(request);
        long now = System.currentTimeMillis();
        String id = UUID.randomUUID().toString();
        GroupQaAgent normalized = normalizeAgent(id, request, now, now);
        agentRepository.insertAgent(
                normalized.id(),
                normalized.name(),
                normalized.provider(),
                normalized.commandPath(),
                normalized.proxy(),
                normalized.model(),
                normalized.effort(),
                normalized.createdAt(),
                normalized.updatedAt());
        return normalized;
    }

    public GroupQaAgent updateAgent(String id, GroupQaAgentRequest request) {
        validateAgentRequest(request);
        GroupQaAgentEntity entity = requireAgent(id);
        agentClient.evict(entity.getId());
        long now = System.currentTimeMillis();
        GroupQaAgent normalized =
                normalizeAgent(entity.getId(), request, entity.getCreatedAt(), now);
        agentRepository.updateAgent(
                normalized.id(),
                normalized.name(),
                normalized.provider(),
                normalized.commandPath(),
                normalized.proxy(),
                normalized.model(),
                normalized.effort(),
                normalized.updatedAt());
        return normalized;
    }

    public void deleteAgent(String id) {
        GroupQaAgentEntity entity = requireAgent(id);
        agentClient.evict(entity.getId());
        agentRepository.deleteAgentById(entity.getId());
    }

    public GroupQaAgentOptions discoverAgentOptions(String id) {
        GroupQaAgentEntity entity = requireAgent(id);
        requireSupportedProvider(entity.getProvider());
        return toAgentOptions(agentClient.discoverOptions(toRunConfig(entity)));
    }

    public GroupQaAgentOptions probeAgentOptions(GroupQaAgentProbeRequest request) {
        if (request == null || request.commandPath() == null || request.commandPath().isBlank()) {
            throw new InvalidRequestException("ACP 启动命令不能为空。");
        }
        QaAgentRunConfig config =
                QaAgentRunConfig.forProbe(
                        SUPPORTED_PROVIDER,
                        request.commandPath().trim(),
                        normalizeOptional(request.proxy()),
                        timeoutSeconds);
        return toAgentOptions(agentClient.discoverOptions(config));
    }

    GroupQaAgentEntity requireAgentForAsk(String agentId) {
        if (agentId == null || agentId.isBlank()) {
            throw new InvalidRequestException("请先配置并选择智能体后再提问。");
        }
        GroupQaAgentEntity entity =
                agentRepository
                        .findById(agentId.trim())
                        .orElseThrow(() -> new InvalidRequestException("所选智能体配置不存在，请先在设置中配置。"));
        requireSupportedProvider(entity.getProvider());
        return entity;
    }

    QaAgentRunConfig toRunConfig(GroupQaAgentEntity agent, String model, String effort) {
        return new QaAgentRunConfig(
                agent.getId(),
                agent.getProvider(),
                agent.getCommandPath(),
                agent.getProxy(),
                model,
                effort,
                timeoutSeconds);
    }

    private QaAgentRunConfig toRunConfig(GroupQaAgentEntity agent) {
        return toRunConfig(agent, agent.getModel(), agent.getEffort());
    }

    int timeoutSeconds() {
        return timeoutSeconds;
    }

    private GroupQaAgent normalizeAgent(
            String id, GroupQaAgentRequest request, long createdAt, long updatedAt) {
        return new GroupQaAgent(
                id,
                request.name().trim(),
                normalizeProvider(request.provider()),
                request.commandPath().trim(),
                normalizeOptional(request.proxy()),
                normalizeOptional(request.model()),
                normalizeOptional(request.effort()),
                createdAt,
                updatedAt);
    }

    private GroupQaAgentEntity requireAgent(String id) {
        if (id == null || id.isBlank()) {
            throw new InvalidRequestException("智能体配置 ID 不能为空。");
        }
        return agentRepository
                .findById(id.trim())
                .orElseThrow(() -> new ResourceNotFoundException("智能体配置不存在。"));
    }

    private void requireSupportedProvider(String provider) {
        if (!SUPPORTED_PROVIDER.equals(provider)) {
            throw new InvalidRequestException("暂不支持的智能体类型：" + provider + "。");
        }
    }

    private void validateAgentRequest(GroupQaAgentRequest request) {
        if (request == null) {
            throw new InvalidRequestException("配置内容不能为空。");
        }
        if (request.name() == null || request.name().isBlank()) {
            throw new InvalidRequestException("配置名称不能为空。");
        }
        requireSupportedProvider(normalizeProvider(request.provider()));
        if (request.commandPath() == null || request.commandPath().isBlank()) {
            throw new InvalidRequestException("CLI 可执行文件路径不能为空。");
        }
    }

    private String normalizeProvider(String provider) {
        if (provider == null || provider.isBlank()) {
            return SUPPORTED_PROVIDER;
        }
        return provider.trim().toLowerCase(Locale.ROOT);
    }

    private String normalizeOptional(String value) {
        return value == null ? "" : value.trim();
    }

    private GroupQaAgentOptions toAgentOptions(QaAgentOptions options) {
        List<GroupQaOption> models =
                options.models().stream()
                        .map(item -> new GroupQaOption(item.value(), item.name()))
                        .toList();
        List<GroupQaOption> efforts =
                options.efforts().stream()
                        .map(item -> new GroupQaOption(item.value(), item.name()))
                        .toList();
        return new GroupQaAgentOptions(models, efforts);
    }

    private GroupQaAgent toAgent(GroupQaAgentEntity entity) {
        return new GroupQaAgent(
                entity.getId(),
                entity.getName(),
                entity.getProvider(),
                entity.getCommandPath(),
                entity.getProxy(),
                entity.getModel(),
                entity.getEffort(),
                entity.getCreatedAt(),
                entity.getUpdatedAt());
    }
}
