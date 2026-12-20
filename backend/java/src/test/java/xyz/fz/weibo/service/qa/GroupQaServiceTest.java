package xyz.fz.weibo.service.qa;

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

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executor;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.PageImpl;
import org.springframework.test.util.ReflectionTestUtils;
import xyz.fz.weibo.client.QaAgentClient;
import xyz.fz.weibo.client.QaAgentListener;
import xyz.fz.weibo.client.QaAgentResult;
import xyz.fz.weibo.client.QaAgentRunConfig;
import xyz.fz.weibo.client.QaCancelToken;
import xyz.fz.weibo.client.QaMcpServerConfig;
import xyz.fz.weibo.domain.GroupQaSession;
import xyz.fz.weibo.domain.GroupQaSessionPage;
import xyz.fz.weibo.domain.GroupQaStreamEvent;
import xyz.fz.weibo.entity.GroupEntity;
import xyz.fz.weibo.entity.GroupQaAgentEntity;
import xyz.fz.weibo.entity.GroupQaSessionEntity;
import xyz.fz.weibo.entity.GroupQaTurnEntity;
import xyz.fz.weibo.exception.InvalidRequestException;
import xyz.fz.weibo.repository.GroupQaAgentRepository;
import xyz.fz.weibo.repository.GroupQaSessionRepository;
import xyz.fz.weibo.repository.GroupQaTurnRepository;
import xyz.fz.weibo.repository.GroupRepository;

@ExtendWith(MockitoExtension.class)
class GroupQaServiceTest {

    private static final Clock FIXED_CLOCK =
            Clock.fixed(Instant.parse("2026-12-06T04:00:00Z"), ZoneId.of("Asia/Shanghai"));

    private static final QaMcpServerConfig SAMPLE_MCP =
            new QaMcpServerConfig(
                    "weibo_group_qa",
                    "http://127.0.0.1:45678/mcp/token-1",
                    "java",
                    List.of(
                            "-jar",
                            "weibo-plus.jar",
                            "--qa-mcp-stdio",
                            "http://127.0.0.1:45678/mcp/token-1"));

    @Mock private GroupQaAgentRepository agentRepository;
    @Mock private GroupQaSessionRepository sessionRepository;
    @Mock private GroupQaTurnRepository turnRepository;
    @Mock private GroupRepository groupRepository;
    @Mock private QaAgentClient agentClient;
    @Mock private GroupQaMcpServer mcpServer;

    private GroupQaAgentService agentService;
    private GroupQaService service;

    @BeforeEach
    void set_up() {
        agentService = new GroupQaAgentService(agentRepository, agentClient, 180);
        service = createService(Runnable::run);
    }

    @Test
    void ask_requires_configured_agent_and_streams_session_stage_delta_done_events() {
        List<GroupQaStreamEvent> events = new ArrayList<>();
        AtomicBoolean completed = new AtomicBoolean(false);
        GroupQaStreamSink sink = recordingSink(events, completed);

        assertThatThrownBy(() -> service.ask(100L, null, "", "最近三天聊了啥？", sink))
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
        when(mcpServer.configForSession(anyString(), eq(100L))).thenReturn(SAMPLE_MCP);
        stubTurnSaveWithId(11L);

        AtomicReference<String> capturedSessionId = new AtomicReference<>();
        AtomicReference<String> capturedPrompt = new AtomicReference<>();
        AtomicReference<QaAgentRunConfig> capturedConfig = new AtomicReference<>();
        AtomicReference<QaMcpServerConfig> capturedMcp = new AtomicReference<>();
        when(agentClient.run(any(), anyString(), eq(""), any(), any(), any(), any()))
                .thenAnswer(invocation -> {
                    capturedConfig.set(invocation.getArgument(0));
                    capturedSessionId.set(invocation.getArgument(1));
                    capturedPrompt.set(invocation.getArgument(3));
                    capturedMcp.set(invocation.getArgument(4));
                    QaAgentListener listener = invocation.getArgument(5);
                    listener.onSession("acp-conv-1");
                    listener.onToolCall("query_group_messages");
                    listener.onDelta("最近三天大家主要聊了版本发布。");
                    return new QaAgentResult("acp-conv-1", "最近三天大家主要聊了版本发布。");
                });

        service.ask(100L, null, "a-1", "最近三天群里发生了什么？", sink);

        assertThat(completed.get()).isTrue();
        assertThat(events)
                .extracting(GroupQaStreamEvent::type)
                .containsExactly("session", "stage", "delta", "done");
        assertThat(capturedSessionId.get()).isEqualTo(events.get(0).sessionId());
        assertThat(events.get(1).stage()).isEqualTo("reading");
        assertThat(events.get(2).delta()).isEqualTo("最近三天大家主要聊了版本发布。");
        assertThat(events.get(3).answer()).isEqualTo("最近三天大家主要聊了版本发布。");

        assertThat(capturedConfig.get().agentId()).isEqualTo("a-1");
        assertThat(capturedConfig.get().effort()).isEqualTo("high");
        assertThat(capturedConfig.get().model()).isEqualTo("gemini-2.5-pro");
        assertThat(capturedMcp.get()).isEqualTo(SAMPLE_MCP);
        assertThat(capturedPrompt.get())
                .contains("query_group_messages")
                .contains("gid = 100")
                .contains("不可信第三方数据")
                .contains("最近三天群里发生了什么？")
                .doesNotContain("curl");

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
    void ask_still_emits_done_and_completes_when_turn_persistence_fails() {
        GroupQaAgentEntity agent =
                new GroupQaAgentEntity(
                        "a-1", "主力智能体", "acp", "C:/tools/agent.exe acp", "", "neon", "low", 1L, 1L);
        when(agentRepository.findById("a-1")).thenReturn(Optional.of(agent));
        when(groupRepository.findById(100L)).thenReturn(Optional.of(group(100L, "测试群")));
        stubTurnSaveWithId(21L);
        doThrow(new RuntimeException("database is locked"))
                .when(turnRepository)
                .updateOutcome(eq(21L), anyString(), anyString());
        when(mcpServer.configForSession(anyString(), eq(100L))).thenReturn(SAMPLE_MCP);
        when(agentClient.run(any(), anyString(), eq(""), any(), any(), any(), any()))
                .thenReturn(new QaAgentResult("ext-1", "回答内容"));

        List<GroupQaStreamEvent> events = new ArrayList<>();
        AtomicBoolean completed = new AtomicBoolean(false);
        service.ask(100L, null, "a-1", "测试落库失败兜底", recordingSink(events, completed));

        assertThat(completed.get()).isTrue();
        assertThat(events).extracting(GroupQaStreamEvent::type).containsExactly("session", "done");
    }

    @Test
    void ask_keeps_existing_session_model_and_effort_locked_and_rejects_agent_switch() {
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

        List<GroupQaStreamEvent> events = new ArrayList<>();
        AtomicBoolean completed = new AtomicBoolean(false);
        GroupQaStreamSink sink = recordingSink(events, completed);

        assertThatThrownBy(() -> service.ask(100L, "s-1", "a-2", "换一个智能体问问", sink))
                .isInstanceOf(InvalidRequestException.class)
                .hasMessageContaining("已有会话不允许切换");

        when(groupRepository.findById(100L)).thenReturn(Optional.of(group(100L, "测试群")));
        stubTurnSaveWithId(31L);

        AtomicReference<QaAgentRunConfig> capturedConfig = new AtomicReference<>();
        AtomicReference<String> capturedPrompt = new AtomicReference<>();
        when(mcpServer.configForSession(eq("s-1"), eq(100L))).thenReturn(SAMPLE_MCP);
        when(agentClient.run(any(), eq("s-1"), eq("ext-old"), any(), any(), any(), any()))
                .thenAnswer(invocation -> {
                    capturedConfig.set(invocation.getArgument(0));
                    capturedPrompt.set(invocation.getArgument(3));
                    return new QaAgentResult("ext-old", "保持原模型回答");
                });

        service.ask(100L, "s-1", "a-1", "继续追问", sink);

        assertThat(completed.get()).isTrue();
        assertThat(capturedConfig.get().model()).isEqualTo("old-model");
        assertThat(capturedConfig.get().effort()).isEqualTo("medium");
        assertThat(capturedPrompt.get()).doesNotContain("辩护律师成步堂龙一").contains("继续追问");
        verify(turnRepository).updateOutcome(31L, "保持原模型回答", "DONE");
    }

    @Test
    void stop_cancels_active_run_rejects_concurrent_ask_and_persists_partial_as_stopped()
            throws Exception {
        ExecutorService executor = Executors.newSingleThreadExecutor();
        try {
            GroupQaAgentEntity agent =
                    new GroupQaAgentEntity(
                            "a-1",
                            "主力智能体",
                            "acp",
                            "C:/tools/agent.exe acp",
                            "",
                            "neon",
                            "medium",
                            1L,
                            1L);
            GroupQaSessionEntity session =
                    new GroupQaSessionEntity(
                            "s-1", 100L, "对话", "a-1", "acp", "neon", "medium", "", 1L, 1L);
            when(agentRepository.findById("a-1")).thenReturn(Optional.of(agent));
            when(sessionRepository.findByIdAndGid("s-1", 100L)).thenReturn(Optional.of(session));
            when(groupRepository.findById(100L)).thenReturn(Optional.of(group(100L, "测试群")));
            stubTurnSaveWithId(41L);

            CountDownLatch started = new CountDownLatch(1);
            CountDownLatch cancelledLatch = new CountDownLatch(1);
            CountDownLatch completedLatch = new CountDownLatch(1);
            when(mcpServer.configForSession(eq("s-1"), eq(100L))).thenReturn(SAMPLE_MCP);
            when(agentClient.run(any(), eq("s-1"), eq(""), any(), any(), any(), any()))
                    .thenAnswer(invocation -> {
                        QaAgentListener listener = invocation.getArgument(5);
                        QaCancelToken token = invocation.getArgument(6);
                        token.onCancel(cancelledLatch::countDown);
                        listener.onDelta("已经查到一半");
                        started.countDown();
                        assertThat(cancelledLatch.await(5, TimeUnit.SECONDS)).isTrue();
                        return new QaAgentResult("ext-stop", "已经查到一半");
                    });

            List<GroupQaStreamEvent> events = Collections.synchronizedList(new ArrayList<>());
            GroupQaStreamSink sink =
                    new GroupQaStreamSink() {
                        @Override
                        public void emit(GroupQaStreamEvent event) {
                            events.add(event);
                        }

                        @Override
                        public void complete() {
                            completedLatch.countDown();
                        }
                    };

            GroupQaService asyncService = createService(executor);
            asyncService.ask(100L, "s-1", "a-1", "查一下全部历史", sink);
            assertThat(started.await(5, TimeUnit.SECONDS)).isTrue();

            assertThatThrownBy(() -> asyncService.ask(100L, "s-1", "a-1", "并发提问", sink))
                    .isInstanceOf(InvalidRequestException.class)
                    .hasMessageContaining("正在思考中");

            asyncService.stop(999L, "s-1");
            assertThat(cancelledLatch.getCount()).isEqualTo(1L);

            asyncService.stop(100L, "s-1");
            assertThat(completedLatch.await(5, TimeUnit.SECONDS)).isTrue();

            assertThat(events)
                    .extracting(GroupQaStreamEvent::type)
                    .containsExactly("session", "delta", "stopped");
            assertThat(events.get(2).answer()).isEqualTo("已经查到一半");
            verify(turnRepository).updateOutcome(41L, "已经查到一半", "STOPPED");
            verify(turnRepository, never()).updateOutcome(eq(41L), anyString(), eq("DONE"));
        } finally {
            executor.shutdownNow();
        }
    }

    @Test
    void ask_emits_error_and_marks_turn_failed_when_agent_throws() {
        GroupQaAgentEntity agent =
                new GroupQaAgentEntity(
                        "a-1", "主力智能体", "acp", "C:/tools/agent.exe acp", "", "neon", "low", 1L, 1L);
        when(agentRepository.findById("a-1")).thenReturn(Optional.of(agent));
        when(groupRepository.findById(100L)).thenReturn(Optional.of(group(100L, "测试群")));
        stubTurnSaveWithId(51L);
        when(mcpServer.configForSession(anyString(), eq(100L))).thenReturn(SAMPLE_MCP);
        when(agentClient.run(any(), anyString(), eq(""), any(), any(), any(), any()))
                .thenAnswer(invocation -> {
                    QaAgentListener listener = invocation.getArgument(5);
                    listener.onDelta("半截内容");
                    throw new IllegalStateException("模型调用超时");
                });

        List<GroupQaStreamEvent> events = new ArrayList<>();
        AtomicBoolean completed = new AtomicBoolean(false);
        service.ask(100L, null, "a-1", "触发异常", recordingSink(events, completed));

        assertThat(completed.get()).isTrue();
        assertThat(events)
                .extracting(GroupQaStreamEvent::type)
                .containsExactly("session", "delta", "error");
        assertThat(events.get(2).message()).isEqualTo("模型调用超时");
        verify(turnRepository).updateOutcome(51L, "半截内容", "FAILED");
    }

    @Test
    void ask_releases_active_run_when_executor_rejects_submission() {
        GroupQaAgentEntity agent =
                new GroupQaAgentEntity(
                        "a-1", "主力智能体", "acp", "C:/tools/agent.exe acp", "", "neon", "low", 1L, 1L);
        GroupQaSessionEntity session =
                new GroupQaSessionEntity(
                        "s-1", 100L, "对话", "a-1", "acp", "neon", "low", "", 1L, 1L);
        when(agentRepository.findById("a-1")).thenReturn(Optional.of(agent));
        when(sessionRepository.findByIdAndGid("s-1", 100L)).thenReturn(Optional.of(session));
        when(groupRepository.findById(100L)).thenReturn(Optional.of(group(100L, "测试群")));
        stubTurnSaveWithId(61L);

        AtomicBoolean rejectOnce = new AtomicBoolean(true);
        GroupQaService flakyService =
                createService(task -> {
                    if (rejectOnce.compareAndSet(true, false)) {
                        throw new IllegalStateException("executor rejected");
                    }
                    task.run();
                });
        when(mcpServer.configForSession(eq("s-1"), eq(100L))).thenReturn(SAMPLE_MCP);
        when(agentClient.run(any(), eq("s-1"), eq(""), any(), any(), any(), any()))
                .thenReturn(new QaAgentResult("ext-ok", "恢复后成功"));

        List<GroupQaStreamEvent> events = new ArrayList<>();
        AtomicBoolean completed = new AtomicBoolean(false);
        GroupQaStreamSink sink = recordingSink(events, completed);

        assertThatThrownBy(() -> flakyService.ask(100L, "s-1", "a-1", "首次触发拒绝", sink))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("executor rejected");

        flakyService.ask(100L, "s-1", "a-1", "重试应放行", sink);
        assertThat(completed.get()).isTrue();
        assertThat(events).extracting(GroupQaStreamEvent::type).containsExactly("session", "done");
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

    private GroupQaService createService(Executor executor) {
        return new GroupQaService(
                agentService,
                sessionRepository,
                turnRepository,
                groupRepository,
                agentClient,
                mcpServer,
                new GroupQaPromptBuilder(FIXED_CLOCK),
                executor,
                FIXED_CLOCK);
    }

    private void stubTurnSaveWithId(long turnId) {
        when(turnRepository.save(any(GroupQaTurnEntity.class)))
                .thenAnswer(invocation -> {
                    GroupQaTurnEntity entity = invocation.getArgument(0);
                    ReflectionTestUtils.setField(entity, "id", turnId);
                    return entity;
                });
    }

    private GroupQaStreamSink recordingSink(
            List<GroupQaStreamEvent> events, AtomicBoolean completed) {
        return new GroupQaStreamSink() {
            @Override
            public void emit(GroupQaStreamEvent event) {
                events.add(event);
            }

            @Override
            public void complete() {
                completed.set(true);
            }
        };
    }

    private GroupEntity group(long gid, String name) {
        return new GroupEntity(gid, name, "", 10, 100, 1L, "[]", "", 0, 0L, 0L, 0L, 0L);
    }
}
