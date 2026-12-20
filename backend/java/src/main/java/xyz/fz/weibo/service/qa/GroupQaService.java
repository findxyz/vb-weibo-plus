package xyz.fz.weibo.service.qa;

import jakarta.annotation.PostConstruct;
import jakarta.annotation.PreDestroy;
import java.time.Clock;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executor;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.Page;
import org.springframework.stereotype.Service;
import xyz.fz.weibo.client.QaAgentClient;
import xyz.fz.weibo.client.QaAgentListener;
import xyz.fz.weibo.client.QaAgentResult;
import xyz.fz.weibo.client.QaAgentRunConfig;
import xyz.fz.weibo.client.QaCancelToken;
import xyz.fz.weibo.client.QaMcpServerConfig;
import xyz.fz.weibo.domain.GroupQaSession;
import xyz.fz.weibo.domain.GroupQaSessionPage;
import xyz.fz.weibo.domain.GroupQaSessionSummary;
import xyz.fz.weibo.domain.GroupQaStreamEvent;
import xyz.fz.weibo.domain.GroupQaTurn;
import xyz.fz.weibo.domain.GroupQaTurnStatus;
import xyz.fz.weibo.entity.GroupEntity;
import xyz.fz.weibo.entity.GroupQaAgentEntity;
import xyz.fz.weibo.entity.GroupQaSessionEntity;
import xyz.fz.weibo.entity.GroupQaTurnEntity;
import xyz.fz.weibo.exception.InvalidRequestException;
import xyz.fz.weibo.repository.GroupQaSessionRepository;
import xyz.fz.weibo.repository.GroupQaTurnRepository;
import xyz.fz.weibo.repository.GroupRepository;
import xyz.fz.weibo.service.exception.ResourceNotFoundException;

@Service
public class GroupQaService {

    private static final Logger log = LoggerFactory.getLogger(GroupQaService.class);
    private static final int MAX_TITLE_LENGTH = 30;
    private static final int MAX_SESSION_PAGE_SIZE = 50;
    private static final long RECENT_WINDOW_MILLIS = TimeUnit.DAYS.toMillis(3);
    private static final long SSE_TIMEOUT_BUFFER_SECONDS = 60L;

    private final GroupQaAgentService agentService;
    private final GroupQaSessionRepository sessionRepository;
    private final GroupQaTurnRepository turnRepository;
    private final GroupRepository groupRepository;
    private final QaAgentClient agentClient;
    private final GroupQaMcpServer mcpServer;
    private final GroupQaPromptBuilder promptBuilder;
    private final Executor taskExecutor;
    private final ExecutorService ownedExecutor;
    private final Clock clock;
    private final Map<String, QaCancelToken> activeRuns = new ConcurrentHashMap<>();

    @Autowired
    public GroupQaService(
            GroupQaAgentService agentService,
            GroupQaSessionRepository sessionRepository,
            GroupQaTurnRepository turnRepository,
            GroupRepository groupRepository,
            QaAgentClient agentClient,
            GroupQaMcpServer mcpServer) {
        this(
                agentService,
                sessionRepository,
                turnRepository,
                groupRepository,
                agentClient,
                mcpServer,
                new GroupQaPromptBuilder(),
                Executors.newVirtualThreadPerTaskExecutor(),
                Clock.systemUTC());
    }

    GroupQaService(
            GroupQaAgentService agentService,
            GroupQaSessionRepository sessionRepository,
            GroupQaTurnRepository turnRepository,
            GroupRepository groupRepository,
            QaAgentClient agentClient,
            GroupQaMcpServer mcpServer,
            GroupQaPromptBuilder promptBuilder,
            Executor taskExecutor,
            Clock clock) {
        this(
                agentService,
                sessionRepository,
                turnRepository,
                groupRepository,
                agentClient,
                mcpServer,
                promptBuilder,
                taskExecutor,
                null,
                clock);
    }

    private GroupQaService(
            GroupQaAgentService agentService,
            GroupQaSessionRepository sessionRepository,
            GroupQaTurnRepository turnRepository,
            GroupRepository groupRepository,
            QaAgentClient agentClient,
            GroupQaMcpServer mcpServer,
            GroupQaPromptBuilder promptBuilder,
            ExecutorService ownedExecutor,
            Clock clock) {
        this(
                agentService,
                sessionRepository,
                turnRepository,
                groupRepository,
                agentClient,
                mcpServer,
                promptBuilder,
                ownedExecutor,
                ownedExecutor,
                clock);
    }

    private GroupQaService(
            GroupQaAgentService agentService,
            GroupQaSessionRepository sessionRepository,
            GroupQaTurnRepository turnRepository,
            GroupRepository groupRepository,
            QaAgentClient agentClient,
            GroupQaMcpServer mcpServer,
            GroupQaPromptBuilder promptBuilder,
            Executor taskExecutor,
            ExecutorService ownedExecutor,
            Clock clock) {
        this.agentService = agentService;
        this.sessionRepository = sessionRepository;
        this.turnRepository = turnRepository;
        this.groupRepository = groupRepository;
        this.agentClient = agentClient;
        this.mcpServer = mcpServer;
        this.promptBuilder = promptBuilder;
        this.taskExecutor = taskExecutor;
        this.ownedExecutor = ownedExecutor;
        this.clock = clock;
    }

    @PostConstruct
    void recoverInterruptedTurns() {
        try {
            int recovered = turnRepository.markRunningAsFailed();
            if (recovered > 0) {
                log.atWarn().addArgument(recovered).log("启动恢复 {} 条上次异常中断的问答记录。");
            }
        } catch (RuntimeException e) {
            log.atWarn().addArgument(e::getMessage).log("启动清理异常中断问答记录失败：{}");
        }
    }

    @PreDestroy
    void shutdownExecutor() {
        if (ownedExecutor != null) {
            ownedExecutor.shutdownNow();
        }
    }

    public long streamTimeoutMillis() {
        return (agentService.timeoutSeconds() + SSE_TIMEOUT_BUFFER_SECONDS) * 1000L;
    }

    public GroupQaSessionPage listSessions(long gid, String scope, int page, int size) {
        validateGid(gid);
        int safePage = Math.max(1, page);
        int safeSize = Math.clamp(size, 1, MAX_SESSION_PAGE_SIZE);
        GroupQaSessionScope parsedScope = GroupQaSessionScope.parse(scope);
        long cutoff = clock.millis() - RECENT_WINDOW_MILLIS;
        Page<GroupQaSessionEntity> result =
                parsedScope == GroupQaSessionScope.RECENT
                        ? sessionRepository.findByGidAndUpdatedAtGreaterThanEqual(
                                gid,
                                cutoff,
                                GroupQaSessionRepository.pageRequest(safePage, safeSize))
                        : sessionRepository.findByGidAndUpdatedAtLessThan(
                                gid,
                                cutoff,
                                GroupQaSessionRepository.pageRequest(safePage, safeSize));
        List<GroupQaSessionSummary> items =
                result.getContent().stream().map(this::toSummary).toList();
        return new GroupQaSessionPage(
                items, safePage, safeSize, result.getTotalElements(), result.hasNext());
    }

    public GroupQaSession getSession(long gid, String sessionId) {
        validateGid(gid);
        GroupQaSessionEntity session = requireSession(gid, sessionId);
        boolean active = activeRuns.containsKey(runKey(gid, session.getId()));
        List<GroupQaTurn> turns =
                turnRepository.findBySessionIdOrderByIdAsc(session.getId()).stream()
                        .map(turn -> toTurn(turn, active))
                        .toList();
        return new GroupQaSession(
                session.getId(),
                session.getGid(),
                session.getTitle(),
                session.getAgentId(),
                session.getProvider(),
                session.getModel(),
                session.getEffort(),
                session.getCreatedAt(),
                session.getUpdatedAt(),
                turns);
    }

    public void stop(long gid, String sessionId) {
        validateGid(gid);
        if (sessionId == null || sessionId.isBlank()) {
            throw new InvalidRequestException("sessionId 不能为空。");
        }
        QaCancelToken token = activeRuns.get(runKey(gid, sessionId.trim()));
        if (token != null) {
            token.cancel();
        }
    }

    public Runnable ask(
            long gid, String sessionId, String agentId, String question, GroupQaStreamSink sink) {
        validateGid(gid);
        if (question == null || question.isBlank()) {
            throw new InvalidRequestException("问题不能为空。");
        }
        GroupQaAgentEntity agent = agentService.requireAgentForAsk(agentId);

        String trimmedQuestion = question.trim();
        long now = clock.millis();
        GroupQaSessionEntity session = resolveSession(gid, sessionId, agent, trimmedQuestion, now);

        String key = runKey(gid, session.getId());
        QaCancelToken cancelToken = new QaCancelToken();
        if (activeRuns.putIfAbsent(key, cancelToken) != null) {
            throw new InvalidRequestException("当前会话正在思考中，请等待完成或先停止。");
        }

        try {
            sessionRepository.touchUpdatedAt(session.getId(), now);

            QaAgentRunConfig runConfig =
                    agentService.toRunConfig(agent, session.getModel(), session.getEffort());
            String prompt =
                    promptBuilder.build(
                            gid, groupName(gid), trimmedQuestion, session.getExternalSessionId());
            GroupQaTurnEntity turn =
                    turnRepository.save(
                            new GroupQaTurnEntity(
                                    session.getId(),
                                    trimmedQuestion,
                                    "",
                                    session.getModel(),
                                    session.getEffort(),
                                    GroupQaTurnStatus.RUNNING.name(),
                                    now));

            taskExecutor.execute(
                    () -> executeTurn(key, runConfig, session, turn, cancelToken, prompt, sink));
            return cancelToken::cancel;
        } catch (RuntimeException e) {
            activeRuns.remove(key, cancelToken);
            throw e;
        }
    }

    private void executeTurn(
            String key,
            QaAgentRunConfig runConfig,
            GroupQaSessionEntity session,
            GroupQaTurnEntity turn,
            QaCancelToken cancelToken,
            String prompt,
            GroupQaStreamSink sink) {
        StringBuilder partial = new StringBuilder();
        try {
            sink.emit(GroupQaStreamEvent.session(session.getId(), turn.getId()));
            QaAgentListener listener =
                    new QaAgentListener() {
                        @Override
                        public void onSession(String externalSessionId) {
                            if (externalSessionId != null && !externalSessionId.isBlank()) {
                                tryUpdateSessionExternalId(session.getId(), externalSessionId);
                            }
                        }

                        @Override
                        public void onToolCall(String toolName) {
                            sink.emit(
                                    GroupQaStreamEvent.stage(
                                            session.getId(), turn.getId(), "reading"));
                        }

                        @Override
                        public void onDelta(String delta) {
                            synchronized (partial) {
                                partial.append(delta);
                            }
                            sink.emit(
                                    GroupQaStreamEvent.delta(session.getId(), turn.getId(), delta));
                        }
                    };

            QaMcpServerConfig mcpConfig =
                    mcpServer.configForSession(session.getId(), session.getGid());
            QaAgentResult result =
                    agentClient.run(
                            runConfig,
                            session.getId(),
                            session.getExternalSessionId(),
                            prompt,
                            mcpConfig,
                            listener,
                            cancelToken);

            long finishedAt = clock.millis();
            if (result.externalSessionId() != null && !result.externalSessionId().isBlank()) {
                tryUpdateSessionExternalId(session.getId(), result.externalSessionId());
            } else {
                tryTouchSession(session.getId(), finishedAt);
            }

            if (cancelToken.isCancelled()) {
                completeStopped(sink, session, turn, partial);
                return;
            }

            tryUpdateTurnOutcome(turn.getId(), result.answer(), GroupQaTurnStatus.DONE);
            sink.emit(GroupQaStreamEvent.done(session.getId(), turn.getId(), result.answer()));
        } catch (Exception e) {
            if (cancelToken.isCancelled()) {
                completeStopped(sink, session, turn, partial);
            } else {
                tryUpdateTurnOutcome(
                        turn.getId(), snapshotPartial(partial), GroupQaTurnStatus.FAILED);
                String message =
                        e.getMessage() == null || e.getMessage().isBlank()
                                ? "成步堂暂时无法回答，请稍后重试。"
                                : e.getMessage();
                sink.emit(GroupQaStreamEvent.error(session.getId(), turn.getId(), message));
            }
        } finally {
            activeRuns.remove(key, cancelToken);
            sink.complete();
        }
    }

    private void completeStopped(
            GroupQaStreamSink sink,
            GroupQaSessionEntity session,
            GroupQaTurnEntity turn,
            StringBuilder partial) {
        String stoppedAnswer = snapshotPartial(partial);
        tryUpdateTurnOutcome(turn.getId(), stoppedAnswer, GroupQaTurnStatus.STOPPED);
        sink.emit(
                GroupQaStreamEvent.stopped(
                        session.getId(), turn.getId(), stoppedAnswer, "已停止本次思考。"));
    }

    private String snapshotPartial(StringBuilder partial) {
        synchronized (partial) {
            return partial.toString().trim();
        }
    }

    private void tryUpdateSessionExternalId(String sessionId, String externalSessionId) {
        try {
            sessionRepository.updateExternalSessionAndTouch(
                    sessionId, externalSessionId, clock.millis());
        } catch (RuntimeException e) {
            log.atWarn()
                    .addArgument(sessionId)
                    .addArgument(e::getMessage)
                    .log("更新问答会话外部标识失败：sessionId = {}，原因 = {}");
        }
    }

    private void tryTouchSession(String sessionId, long updatedAt) {
        try {
            sessionRepository.touchUpdatedAt(sessionId, updatedAt);
        } catch (RuntimeException e) {
            log.atWarn()
                    .addArgument(sessionId)
                    .addArgument(e::getMessage)
                    .log("更新问答会话时间失败：sessionId = {}，原因 = {}");
        }
    }

    private void tryUpdateTurnOutcome(Long turnId, String answer, GroupQaTurnStatus status) {
        if (turnId == null) {
            return;
        }
        try {
            turnRepository.updateOutcome(turnId, answer, status.name());
        } catch (RuntimeException e) {
            log.atWarn()
                    .addArgument(turnId)
                    .addArgument(status)
                    .addArgument(e::getMessage)
                    .log("落库问答轮次状态失败：turnId = {}，status = {}，原因 = {}");
        }
    }

    private GroupQaSessionEntity resolveSession(
            long gid, String sessionId, GroupQaAgentEntity agent, String question, long now) {
        if (sessionId == null || sessionId.isBlank()) {
            return createSession(gid, agent, question, now);
        }
        GroupQaSessionEntity existing = requireSession(gid, sessionId.trim());
        if (!existing.getAgentId().equals(agent.getId())) {
            throw new InvalidRequestException("已有会话不允许切换智能体、模型或思考强度，请新建对话。");
        }
        return existing;
    }

    private GroupQaSessionEntity createSession(
            long gid, GroupQaAgentEntity agent, String question, long now) {
        String id = UUID.randomUUID().toString();
        String title =
                question.length() <= MAX_TITLE_LENGTH
                        ? question
                        : question.substring(0, MAX_TITLE_LENGTH) + "…";
        sessionRepository.insertSession(
                id,
                gid,
                title,
                agent.getId(),
                agent.getProvider(),
                agent.getModel(),
                agent.getEffort(),
                "",
                now,
                now);
        return new GroupQaSessionEntity(
                id,
                gid,
                title,
                agent.getId(),
                agent.getProvider(),
                agent.getModel(),
                agent.getEffort(),
                "",
                now,
                now);
    }

    private GroupQaSessionEntity requireSession(long gid, String sessionId) {
        if (sessionId == null || sessionId.isBlank()) {
            throw new InvalidRequestException("sessionId 不能为空。");
        }
        return sessionRepository
                .findByIdAndGid(sessionId, gid)
                .orElseThrow(() -> new ResourceNotFoundException("问答会话不存在。"));
    }

    private String groupName(long gid) {
        return groupRepository
                .findById(gid)
                .map(GroupEntity::getName)
                .filter(name -> name != null && !name.isBlank())
                .orElse("群聊 " + gid);
    }

    private GroupQaSessionSummary toSummary(GroupQaSessionEntity entity) {
        return new GroupQaSessionSummary(
                entity.getId(),
                entity.getGid(),
                entity.getTitle(),
                entity.getAgentId(),
                entity.getProvider(),
                entity.getModel(),
                entity.getEffort(),
                entity.getCreatedAt(),
                entity.getUpdatedAt());
    }

    private GroupQaTurn toTurn(GroupQaTurnEntity entity, boolean sessionActive) {
        String status = entity.getStatus();
        if (!sessionActive && GroupQaTurnStatus.RUNNING.name().equals(status)) {
            status = GroupQaTurnStatus.FAILED.name();
        }
        return new GroupQaTurn(
                entity.getId() != null ? entity.getId() : 0L,
                entity.getQuestion(),
                entity.getAnswer(),
                entity.getModel(),
                entity.getEffort(),
                status,
                entity.getCreatedAt());
    }

    private static String runKey(long gid, String sessionId) {
        return gid + ":" + sessionId;
    }

    private static void validateGid(long gid) {
        if (gid <= 0) {
            throw new InvalidRequestException("gid 必须大于 0。");
        }
    }
}
