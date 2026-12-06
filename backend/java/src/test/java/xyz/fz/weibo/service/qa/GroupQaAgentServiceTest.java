package xyz.fz.weibo.service.qa;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import xyz.fz.weibo.client.QaAgentClient;
import xyz.fz.weibo.client.QaAgentOption;
import xyz.fz.weibo.client.QaAgentOptions;
import xyz.fz.weibo.client.QaAgentRunConfig;
import xyz.fz.weibo.domain.GroupQaAgent;
import xyz.fz.weibo.domain.GroupQaAgentOptions;
import xyz.fz.weibo.entity.GroupQaAgentEntity;
import xyz.fz.weibo.exception.InvalidRequestException;
import xyz.fz.weibo.model.request.GroupQaAgentProbeRequest;
import xyz.fz.weibo.model.request.GroupQaAgentRequest;
import xyz.fz.weibo.repository.GroupQaAgentRepository;

@ExtendWith(MockitoExtension.class)
class GroupQaAgentServiceTest {

    @Mock private GroupQaAgentRepository agentRepository;
    @Mock private QaAgentClient agentClient;

    private GroupQaAgentService service;

    @BeforeEach
    void set_up() {
        service = new GroupQaAgentService(agentRepository, agentClient, 180);
    }

    @Test
    void create_update_and_delete_agent_validate_normalize_and_evict_connections() {
        GroupQaAgent created =
                service.createAgent(
                        new GroupQaAgentRequest(
                                "本地 ACP 主力",
                                "acp",
                                "C:/tools/agent.exe acp",
                                "http://localhost:7897",
                                "",
                                null));

        assertThat(created.name()).isEqualTo("本地 ACP 主力");
        assertThat(created.provider()).isEqualTo("acp");
        assertThat(created.effort()).isEmpty();
        assertThat(created.model()).isEmpty();
        verify(agentRepository)
                .insertAgent(
                        eq(created.id()),
                        eq("本地 ACP 主力"),
                        eq("acp"),
                        eq("C:/tools/agent.exe acp"),
                        eq("http://localhost:7897"),
                        eq(""),
                        eq(""),
                        anyLong(),
                        anyLong());

        GroupQaAgentEntity existing =
                new GroupQaAgentEntity(
                        "a-1", "旧名", "acp", "C:/tools/agent.exe acp", "", "", "", 10L, 10L);
        when(agentRepository.findById("a-1")).thenReturn(Optional.of(existing));

        GroupQaAgent updated =
                service.updateAgent(
                        "a-1",
                        new GroupQaAgentRequest(
                                "自定义强度",
                                "acp",
                                "C:/tools/agent.exe acp",
                                "",
                                "model-1",
                                "extended"));
        assertThat(updated.effort()).isEqualTo("extended");
        assertThat(updated.createdAt()).isEqualTo(10L);
        verify(agentClient).evict("a-1");

        service.deleteAgent("a-1");
        verify(agentRepository).deleteAgentById("a-1");

        assertThatThrownBy(() ->
                        service.createAgent(
                                new GroupQaAgentRequest("无效", "unknown", "x", "", "", "medium")))
                .isInstanceOf(InvalidRequestException.class);
    }

    @Test
    void probe_and_discover_agent_options_map_client_options() {
        when(agentClient.discoverOptions(any(QaAgentRunConfig.class)))
                .thenReturn(
                        new QaAgentOptions(
                                List.of(new QaAgentOption("m-1", "Model 1")),
                                List.of(new QaAgentOption("extended", "Extended"))));

        GroupQaAgentOptions result =
                service.probeAgentOptions(
                        new GroupQaAgentProbeRequest(
                                "C:/tools/agent.exe acp", "http://127.0.0.1:7897"));

        assertThat(result.models()).hasSize(1);
        assertThat(result.efforts()).hasSize(1);
        ArgumentCaptor<QaAgentRunConfig> configCaptor =
                ArgumentCaptor.forClass(QaAgentRunConfig.class);
        verify(agentClient).discoverOptions(configCaptor.capture());
        assertThat(configCaptor.getValue().agentId()).isEmpty();
        assertThat(configCaptor.getValue().commandPath()).isEqualTo("C:/tools/agent.exe acp");
        assertThat(configCaptor.getValue().proxy()).isEqualTo("http://127.0.0.1:7897");
    }
}
