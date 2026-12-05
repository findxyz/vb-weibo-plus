package xyz.fz.weibo.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.PageImpl;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import xyz.fz.weibo.client.QaAgentClient;
import xyz.fz.weibo.client.QaAgentListener;
import xyz.fz.weibo.client.QaAgentOption;
import xyz.fz.weibo.client.QaAgentOptions;
import xyz.fz.weibo.client.QaAgentResult;
import xyz.fz.weibo.client.QaAgentRunConfig;
import xyz.fz.weibo.domain.GroupQaAgent;
import xyz.fz.weibo.domain.GroupQaAgentOptions;
import xyz.fz.weibo.domain.GroupQaSession;
import xyz.fz.weibo.domain.GroupQaSessionPage;
import xyz.fz.weibo.entity.GroupEntity;
import xyz.fz.weibo.entity.GroupQaAgentEntity;
import xyz.fz.weibo.entity.GroupQaSessionEntity;
import xyz.fz.weibo.entity.GroupQaTurnEntity;
import xyz.fz.weibo.exception.InvalidRequestException;
import xyz.fz.weibo.model.request.GroupQaAgentProbeRequest;
import xyz.fz.weibo.model.request.GroupQaAgentRequest;
import xyz.fz.weibo.repository.GroupQaAgentRepository;
import xyz.fz.weibo.repository.GroupQaSessionRepository;
import xyz.fz.weibo.repository.GroupQaTurnRepository;
import xyz.fz.weibo.repository.GroupRepository;

@ExtendWith(MockitoExtension.class)
class GroupQaServiceTest {

    @Mock private GroupQaAgentRepository agentRepository;
    @Mock private GroupQaSessionRepository sessionRepository;
    @Mock private GroupQaTurnRepository turnRepository;
    @Mock private GroupRepository groupRepository;
    @Mock private QaAgentClient agentClient;

    private GroupQaService service;

    @BeforeEach
    void set_up() {
        service =
                new GroupQaService(
                        agentRepository,
                        sessionRepository,
                        turnRepository,
                        groupRepository,
                        agentClient,
                        18080,
                        180);
    }

    @Test
    void create_and_update_agent_defaults_effort_accepts_custom_effort_and_validates_provider() {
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

        GroupQaAgent customEffort =
                service.createAgent(
                        new GroupQaAgentRequest(
                                "自定义强度",
                                "acp",
                                "C:/tools/agent.exe acp",
                                "",
                                "model-1",
                                "extended"));
        assertThat(customEffort.effort()).isEqualTo("extended");

        assertThatThrownBy(() ->
                        service.createAgent(
                                new GroupQaAgentRequest("无效", "unknown", "x", "", "", "medium")))
                .isInstanceOf(InvalidRequestException.class);
    }

    @Test
    void probe_agent_options_supports_unsaved_command_and_proxy() {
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

    @Test
    void ask_requires_configured_agent_and_runs_with_fixed_gid_brief_endpoint() throws Exception {
        assertThatThrownBy(() -> service.ask(100L, null, "", "最近三天聊了啥？"))
                .isInstanceOf(InvalidRequestException.class)
                .hasMessageContaining("配置");

        GroupQaAgentEntity agent =
                new GroupQaAgentEntity(
                        "a-1",
                        "主力智能体",
                        "acp",
                        "C:/tools/agent.exe acp",
                        "http://localhost:7897",
                        "gemini-2.5-pro",
                        "high",
                        1L,
                        1L);
        when(agentRepository.findById("a-1")).thenReturn(Optional.of(agent));
        when(groupRepository.findById(100L)).thenReturn(Optional.of(group(100L, "测试群")));
        when(turnRepository.save(any(GroupQaTurnEntity.class)))
                .thenAnswer(invocation -> {
                    GroupQaTurnEntity entity = invocation.getArgument(0);
                    ReflectionTestUtils.setField(entity, "id", 11L);
                    return entity;
                });

        CountDownLatch finished = new CountDownLatch(1);
        AtomicReference<String> capturedPrompt = new AtomicReference<>();
        AtomicReference<QaAgentRunConfig> capturedConfig = new AtomicReference<>();
        when(agentClient.run(any(), eq(""), any(), any(), any(), any()))
                .thenAnswer(invocation -> {
                    capturedConfig.set(invocation.getArgument(0));
                    capturedPrompt.set(invocation.getArgument(2));
                    QaAgentListener listener = invocation.getArgument(3);
                    listener.onSession("acp-conv-1");
                    listener.onToolCall("run_command");
                    listener.onDelta("最近三天大家主要聊了版本发布。");
                    finished.countDown();
                    return new QaAgentResult("acp-conv-1", "最近三天大家主要聊了版本发布。");
                });

        SseEmitter emitter = service.ask(100L, null, "a-1", "最近三天群里发生了什么？");

        assertThat(finished.await(5, TimeUnit.SECONDS)).isTrue();
        awaitEmitterComplete(emitter);
        assertThat(capturedConfig.get().agentId()).isEqualTo("a-1");
        assertThat(capturedConfig.get().effort()).isEqualTo("high");
        assertThat(capturedConfig.get().model()).isEqualTo("gemini-2.5-pro");
        boolean windows =
                System.getProperty("os.name", "").toLowerCase(Locale.ROOT).contains("win");
        assertThat(capturedPrompt.get())
                .contains("http://localhost:18080/chat/messages/brief")
                .contains("gid=100")
                .contains((windows ? "curl.exe" : "curl") + " --noproxy localhost")
                .contains("UTF-8 JSON")
                .contains("最近三天群里发生了什么？");
        if (windows) {
            assertThat(capturedPrompt.get()).contains("优先使用").contains("若当前环境只有 Bash，再使用 curl");
        }

        verify(sessionRepository)
                .insertSession(
                        anyString(),
                        eq(100L),
                        anyString(),
                        eq("a-1"),
                        eq("acp"),
                        eq("gemini-2.5-pro"),
                        eq("high"),
                        eq(""),
                        anyLong(),
                        anyLong());
        verify(sessionRepository, atLeastOnce())
                .updateExternalSessionAndTouch(anyString(), eq("acp-conv-1"), anyLong());
        verify(turnRepository).updateOutcome(11L, "最近三天大家主要聊了版本发布。", "DONE");
    }

    @Test
    void ask_still_completes_sse_when_turn_persistence_fails() throws Exception {
        GroupQaAgentEntity agent =
                new GroupQaAgentEntity(
                        "a-1", "主力智能体", "acp", "C:/tools/agent.exe acp", "", "neon", "low", 1L, 1L);
        when(agentRepository.findById("a-1")).thenReturn(Optional.of(agent));
        when(groupRepository.findById(100L)).thenReturn(Optional.of(group(100L, "测试群")));
        when(turnRepository.save(any(GroupQaTurnEntity.class)))
                .thenAnswer(invocation -> {
                    GroupQaTurnEntity entity = invocation.getArgument(0);
                    ReflectionTestUtils.setField(entity, "id", 21L);
                    return entity;
                });
        doThrow(new RuntimeException("database is locked"))
                .when(turnRepository)
                .updateOutcome(eq(21L), anyString(), anyString());
        when(agentClient.run(any(), eq(""), any(), any(), any(), any()))
                .thenReturn(new QaAgentResult("ext-1", "回答内容"));

        SseEmitter emitter = service.ask(100L, null, "a-1", "测试落库失败兜底");

        awaitEmitterComplete(emitter);
        assertThat(ReflectionTestUtils.getField(emitter, "complete")).isEqualTo(Boolean.TRUE);
    }

    @Test
    void ask_still_saves_done_when_sse_emitter_already_completed() throws Exception {
        GroupQaAgentEntity agent =
                new GroupQaAgentEntity(
                        "a-1", "主力智能体", "acp", "C:/tools/agent.exe acp", "", "neon", "low", 1L, 1L);
        when(agentRepository.findById("a-1")).thenReturn(Optional.of(agent));
        when(groupRepository.findById(100L)).thenReturn(Optional.of(group(100L, "测试群")));
        when(turnRepository.save(any(GroupQaTurnEntity.class)))
                .thenAnswer(invocation -> {
                    GroupQaTurnEntity entity = invocation.getArgument(0);
                    ReflectionTestUtils.setField(entity, "id", 31L);
                    return entity;
                });
        CountDownLatch started = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        when(agentClient.run(any(), eq(""), any(), any(), any(), any()))
                .thenAnswer(invocation -> {
                    started.countDown();
                    assertThat(release.await(5, TimeUnit.SECONDS)).isTrue();
                    QaAgentListener listener = invocation.getArgument(3);
                    listener.onDelta("最终回答");
                    return new QaAgentResult("ext-1", "最终回答");
                });

        SseEmitter emitter = service.ask(100L, null, "a-1", "切群后继续落库");
        assertThat(started.await(5, TimeUnit.SECONDS)).isTrue();
        emitter.complete();
        release.countDown();

        awaitNoActiveRuns();
        verify(turnRepository).updateOutcome(31L, "最终回答", "DONE");
        verify(turnRepository, never()).updateOutcome(eq(31L), anyString(), eq("FAILED"));
    }

    @Test
    void ask_keeps_existing_session_model_and_effort_locked_and_rejects_agent_switch()
            throws Exception {
        GroupQaAgentEntity updatedAgent =
                new GroupQaAgentEntity(
                        "a-1",
                        "主力智能体",
                        "acp",
                        "C:/tools/agent.exe acp",
                        "",
                        "new-model",
                        "high",
                        1L,
                        2L);
        GroupQaAgentEntity secondAgent =
                new GroupQaAgentEntity(
                        "a-2",
                        "备用智能体",
                        "acp",
                        "C:/tools/other-agent.exe acp",
                        "",
                        "other-model",
                        "low",
                        1L,
                        1L);
        GroupQaSessionEntity existingSession =
                new GroupQaSessionEntity(
                        "s-1", 100L, "旧会话", "a-1", "acp", "old-model", "medium", "ext-old", 1L, 1L);
        when(agentRepository.findById("a-1")).thenReturn(Optional.of(updatedAgent));
        when(agentRepository.findById("a-2")).thenReturn(Optional.of(secondAgent));
        when(sessionRepository.findByIdAndGid("s-1", 100L))
                .thenReturn(Optional.of(existingSession));

        assertThatThrownBy(() -> service.ask(100L, "s-1", "a-2", "换一个智能体问问"))
                .isInstanceOf(InvalidRequestException.class)
                .hasMessageContaining("已有会话不允许切换");

        when(groupRepository.findById(100L)).thenReturn(Optional.of(group(100L, "测试群")));
        when(turnRepository.save(any(GroupQaTurnEntity.class)))
                .thenAnswer(invocation -> {
                    GroupQaTurnEntity entity = invocation.getArgument(0);
                    ReflectionTestUtils.setField(entity, "id", 31L);
                    return entity;
                });

        CountDownLatch finished = new CountDownLatch(1);
        AtomicReference<QaAgentRunConfig> capturedConfig = new AtomicReference<>();
        when(agentClient.run(any(), eq("ext-old"), any(), any(), any(), any()))
                .thenAnswer(invocation -> {
                    capturedConfig.set(invocation.getArgument(0));
                    finished.countDown();
                    return new QaAgentResult("ext-old", "保持原模型回答");
                });

        SseEmitter emitter = service.ask(100L, "s-1", "a-1", "继续追问");

        assertThat(finished.await(5, TimeUnit.SECONDS)).isTrue();
        awaitEmitterComplete(emitter);
        assertThat(capturedConfig.get().model()).isEqualTo("old-model");
        assertThat(capturedConfig.get().effort()).isEqualTo("medium");
        assertThat(existingSession.getModel()).isEqualTo("old-model");
        assertThat(existingSession.getEffort()).isEqualTo("medium");
        verify(turnRepository).updateOutcome(31L, "保持原模型回答", "DONE");
    }

    @Test
    void list_sessions_supports_recent_history_scopes_and_rejects_unknown_scope() {
        GroupQaSessionEntity recent =
                new GroupQaSessionEntity(
                        "s-1", 100L, "近三天提问", "a-1", "acp", "", "medium", "conv-1", 10L, 20L);
        GroupQaSessionEntity old =
                new GroupQaSessionEntity(
                        "s-2", 100L, "历史提问", "a-1", "acp", "", "medium", "conv-2", 1L, 2L);
        when(sessionRepository.findByGidAndUpdatedAtGreaterThanEqual(
                        eq(100L), any(Long.class), any()))
                .thenReturn(
                        new PageImpl<>(
                                List.of(recent), GroupQaSessionRepository.pageRequest(1, 50), 1L));
        when(sessionRepository.findByGidAndUpdatedAtLessThan(eq(100L), any(Long.class), any()))
                .thenReturn(
                        new PageImpl<>(
                                List.of(old), GroupQaSessionRepository.pageRequest(1, 5), 8L));

        GroupQaSessionPage recentPage = service.listSessions(100L, "recent", 1, 50);
        assertThat(recentPage.items()).hasSize(1);
        assertThat(recentPage.hasMore()).isFalse();

        GroupQaSessionPage historyPage = service.listSessions(100L, "history", 1, 5);
        assertThat(historyPage.items()).hasSize(1);
        assertThat(historyPage.total()).isEqualTo(8L);
        assertThat(historyPage.hasMore()).isTrue();

        assertThatThrownBy(() -> service.listSessions(100L, "all", 1, 5))
                .isInstanceOf(InvalidRequestException.class);
    }

    @Test
    void get_session_requires_matching_gid_and_marks_stale_running_turn_failed() {
        GroupQaSessionEntity entity =
                new GroupQaSessionEntity(
                        "s-1", 100L, "测试提问", "a-1", "acp", "m1", "high", "conv-1", 10L, 20L);
        GroupQaTurnEntity doneTurn =
                new GroupQaTurnEntity("s-1", "问", "答", "m1", "high", "DONE", 15L);
        ReflectionTestUtils.setField(doneTurn, "id", 1L);
        GroupQaTurnEntity staleTurn =
                new GroupQaTurnEntity("s-1", "中断问", "", "m1", "high", "RUNNING", 16L);
        ReflectionTestUtils.setField(staleTurn, "id", 2L);
        when(sessionRepository.findByIdAndGid("s-1", 100L)).thenReturn(Optional.of(entity));
        when(turnRepository.findBySessionIdOrderByIdAsc("s-1"))
                .thenReturn(List.of(doneTurn, staleTurn));

        GroupQaSession session = service.getSession(100L, "s-1");

        assertThat(session.id()).isEqualTo("s-1");
        assertThat(session.model()).isEqualTo("m1");
        assertThat(session.effort()).isEqualTo("high");
        assertThat(session.turns()).hasSize(2);
        assertThat(session.turns().get(0).status()).isEqualTo("DONE");
        assertThat(session.turns().get(1).status()).isEqualTo("FAILED");

        service.recoverInterruptedTurns();
        verify(turnRepository).markRunningAsFailed();
    }

    private void awaitEmitterComplete(SseEmitter emitter) throws InterruptedException {
        long deadline = System.currentTimeMillis() + 5_000L;
        while (System.currentTimeMillis() < deadline) {
            if (Boolean.TRUE.equals(ReflectionTestUtils.getField(emitter, "complete"))) {
                return;
            }
            TimeUnit.MILLISECONDS.sleep(20L);
        }
        assertThat(ReflectionTestUtils.getField(emitter, "complete")).isEqualTo(Boolean.TRUE);
    }

    private void awaitNoActiveRuns() throws InterruptedException {
        long deadline = System.currentTimeMillis() + 5_000L;
        while (System.currentTimeMillis() < deadline) {
            Map<?, ?> activeRuns = (Map<?, ?>) ReflectionTestUtils.getField(service, "activeRuns");
            if (activeRuns != null && activeRuns.isEmpty()) {
                return;
            }
            TimeUnit.MILLISECONDS.sleep(20L);
        }
        Map<?, ?> activeRuns = (Map<?, ?>) ReflectionTestUtils.getField(service, "activeRuns");
        assertThat(activeRuns).isEmpty();
    }

    private GroupEntity group(long gid, String name) {
        return new GroupEntity(gid, name, "", 10, 100, 1L, "[]", "", 0, 0L, 0L, 0L, 0L);
    }
}
