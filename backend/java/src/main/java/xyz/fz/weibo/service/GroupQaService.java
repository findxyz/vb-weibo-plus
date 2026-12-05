package xyz.fz.weibo.service;

import jakarta.annotation.PostConstruct;
import java.io.IOException;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.domain.Page;
import org.springframework.stereotype.Service;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import xyz.fz.weibo.client.QaAgentClient;
import xyz.fz.weibo.client.QaAgentListener;
import xyz.fz.weibo.client.QaAgentOptions;
import xyz.fz.weibo.client.QaAgentResult;
import xyz.fz.weibo.client.QaAgentRunConfig;
import xyz.fz.weibo.domain.GroupQaAgent;
import xyz.fz.weibo.domain.GroupQaAgentOptions;
import xyz.fz.weibo.domain.GroupQaOption;
import xyz.fz.weibo.domain.GroupQaSession;
import xyz.fz.weibo.domain.GroupQaSessionPage;
import xyz.fz.weibo.domain.GroupQaSessionSummary;
import xyz.fz.weibo.domain.GroupQaStreamEvent;
import xyz.fz.weibo.domain.GroupQaTurn;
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
import xyz.fz.weibo.service.exception.ResourceNotFoundException;

@Service
public class GroupQaService {

    private static final Logger log = LoggerFactory.getLogger(GroupQaService.class);
    private static final String SUPPORTED_PROVIDER = "acp";
    private static final ZoneId ZONE = ZoneId.of("Asia/Shanghai");
    private static final DateTimeFormatter DATETIME_FMT =
            DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss");
    private static final int MAX_TITLE_LENGTH = 30;
    private static final int MAX_SESSION_PAGE_SIZE = 50;
    private static final long RECENT_WINDOW_MILLIS = TimeUnit.DAYS.toMillis(3);

    private final GroupQaAgentRepository agentRepository;
    private final GroupQaSessionRepository sessionRepository;
    private final GroupQaTurnRepository turnRepository;
    private final GroupRepository groupRepository;
    private final QaAgentClient agentClient;
    private final int serverPort;
    private final int timeoutSeconds;
    private final Map<String, GroupQaActiveRun> activeRuns = new ConcurrentHashMap<>();

    public GroupQaService(
            GroupQaAgentRepository agentRepository,
            GroupQaSessionRepository sessionRepository,
            GroupQaTurnRepository turnRepository,
            GroupRepository groupRepository,
            QaAgentClient agentClient,
            @Value("${server.port:18080}") int serverPort,
            @Value("${weibo.qa.timeout-seconds:1800}") int timeoutSeconds) {
        this.agentRepository = agentRepository;
        this.sessionRepository = sessionRepository;
        this.turnRepository = turnRepository;
        this.groupRepository = groupRepository;
        this.agentClient = agentClient;
        this.serverPort = serverPort;
        this.timeoutSeconds = timeoutSeconds;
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

    public List<GroupQaAgent> listAgents() {
        return agentRepository.findAllByOrderByUpdatedAtDesc().stream().map(this::toAgent).toList();
    }

    public GroupQaAgent createAgent(GroupQaAgentRequest request) {
        validateAgentRequest(request);
        long now = System.currentTimeMillis();
        String id = UUID.randomUUID().toString();
        String name = request.name().trim();
        String provider = normalizeProvider(request.provider());
        String commandPath = request.commandPath().trim();
        String proxy = normalizeOptional(request.proxy());
        String model = normalizeOptional(request.model());
        String effort = normalizeEffort(request.effort());
        agentRepository.insertAgent(
                id, name, provider, commandPath, proxy, model, effort, now, now);
        return new GroupQaAgent(id, name, provider, commandPath, proxy, model, effort, now, now);
    }

    public GroupQaAgent updateAgent(String id, GroupQaAgentRequest request) {
        validateAgentRequest(request);
        GroupQaAgentEntity entity = requireAgent(id);
        agentClient.evict(toRunConfig(entity));
        long now = System.currentTimeMillis();
        String name = request.name().trim();
        String provider = normalizeProvider(request.provider());
        String commandPath = request.commandPath().trim();
        String proxy = normalizeOptional(request.proxy());
        String model = normalizeOptional(request.model());
        String effort = normalizeEffort(request.effort());
        agentRepository.updateAgent(
                entity.getId(), name, provider, commandPath, proxy, model, effort, now);
        return new GroupQaAgent(
                entity.getId(),
                name,
                provider,
                commandPath,
                proxy,
                model,
                effort,
                entity.getCreatedAt(),
                now);
    }

    public void deleteAgent(String id) {
        GroupQaAgentEntity entity = requireAgent(id);
        agentClient.evict(toRunConfig(entity));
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
                new QaAgentRunConfig(
                        "",
                        SUPPORTED_PROVIDER,
                        request.commandPath().trim(),
                        normalizeOptional(request.proxy()),
                        "",
                        "",
                        timeoutSeconds);
        return toAgentOptions(agentClient.discoverOptions(config));
    }

    public GroupQaSessionPage listSessions(long gid, String scope, int page, int size) {
        validateGid(gid);
        int safePage = Math.max(1, page);
        int safeSize = Math.min(Math.max(1, size), MAX_SESSION_PAGE_SIZE);
        GroupQaSessionScope parsedScope = GroupQaSessionScope.parse(scope);
        long cutoff = System.currentTimeMillis() - RECENT_WINDOW_MILLIS;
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
        boolean active = activeRuns.containsKey(session.getId());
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
        stopActiveRun(gid, sessionId.trim());
    }

    public SseEmitter ask(long gid, String sessionId, String agentId, String question) {
        validateGid(gid);
        if (question == null || question.isBlank()) {
            throw new InvalidRequestException("问题不能为空。");
        }
        GroupQaAgentEntity agent = resolveAgentForAsk(agentId);
        requireSupportedProvider(agent.getProvider());

        String trimmedQuestion = question.trim();
        long now = System.currentTimeMillis();
        GroupQaSessionEntity session = resolveSession(gid, sessionId, agent, trimmedQuestion, now);

        GroupQaActiveRun activeRun = new GroupQaActiveRun(gid);
        if (activeRuns.putIfAbsent(session.getId(), activeRun) != null) {
            throw new InvalidRequestException("当前会话正在思考中，请等待完成或先停止。");
        }

        sessionRepository.touchUpdatedAt(session.getId(), now);

        QaAgentRunConfig runConfig = toRunConfig(agent, session.getModel(), session.getEffort());
        String prompt =
                buildPrompt(gid, groupName(gid), trimmedQuestion, session.getExternalSessionId());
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

        SseEmitter emitter = new SseEmitter((timeoutSeconds + 60L) * 1000L);
        emitter.onTimeout(activeRun::cancel);

        CompletableFuture.runAsync(
                () -> executeTurn(runConfig, session, turn, activeRun, prompt, emitter));
        return emitter;
    }

    private void executeTurn(
            QaAgentRunConfig runConfig,
            GroupQaSessionEntity session,
            GroupQaTurnEntity turn,
            GroupQaActiveRun activeRun,
            String prompt,
            SseEmitter emitter) {
        StringBuilder partial = new StringBuilder();
        try {
            sendEvent(
                    emitter, "session", GroupQaStreamEvent.session(session.getId(), turn.getId()));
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
                            sendEvent(
                                    emitter,
                                    "stage",
                                    GroupQaStreamEvent.stage(
                                            session.getId(), turn.getId(), "reading"));
                        }

                        @Override
                        public void onDelta(String delta) {
                            partial.append(delta);
                            sendEvent(
                                    emitter,
                                    "delta",
                                    GroupQaStreamEvent.delta(session.getId(), turn.getId(), delta));
                        }
                    };

            QaAgentResult result =
                    agentClient.run(
                            runConfig,
                            session.getExternalSessionId(),
                            prompt,
                            listener,
                            activeRun::bindCancelAction,
                            activeRun.cancelled());

            long finishedAt = System.currentTimeMillis();
            if (result.externalSessionId() != null && !result.externalSessionId().isBlank()) {
                tryUpdateSessionExternalId(session.getId(), result.externalSessionId());
            } else {
                tryTouchSession(session.getId(), finishedAt);
            }

            if (activeRun.cancelled().get()) {
                completeStopped(emitter, session, turn, partial);
                return;
            }

            tryUpdateTurnOutcome(turn.getId(), result.answer(), GroupQaTurnStatus.DONE);
            sendEvent(
                    emitter,
                    "done",
                    GroupQaStreamEvent.done(session.getId(), turn.getId(), result.answer()));
        } catch (Exception e) {
            if (activeRun.cancelled().get()) {
                completeStopped(emitter, session, turn, partial);
            } else {
                tryUpdateTurnOutcome(
                        turn.getId(), partial.toString().trim(), GroupQaTurnStatus.FAILED);
                String message =
                        e.getMessage() == null || e.getMessage().isBlank()
                                ? "成步堂暂时无法回答，请稍后重试。"
                                : e.getMessage();
                sendEvent(
                        emitter,
                        "error",
                        GroupQaStreamEvent.error(session.getId(), turn.getId(), message));
            }
        } finally {
            activeRuns.remove(session.getId(), activeRun);
            completeEmitter(emitter);
        }
    }

    private void completeStopped(
            SseEmitter emitter,
            GroupQaSessionEntity session,
            GroupQaTurnEntity turn,
            StringBuilder partial) {
        String stoppedAnswer = partial.toString().trim();
        tryUpdateTurnOutcome(turn.getId(), stoppedAnswer, GroupQaTurnStatus.STOPPED);
        sendEvent(
                emitter,
                "stopped",
                GroupQaStreamEvent.stopped(
                        session.getId(), turn.getId(), stoppedAnswer, "已停止本次思考。"));
    }

    private void tryUpdateSessionExternalId(String sessionId, String externalSessionId) {
        try {
            sessionRepository.updateExternalSessionAndTouch(
                    sessionId, externalSessionId, System.currentTimeMillis());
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

    private void completeEmitter(SseEmitter emitter) {
        try {
            emitter.complete();
        } catch (RuntimeException ignored) {
            return;
        }
    }

    String buildPrompt(long gid, String groupName, String question, String externalSessionId) {
        LocalDateTime now = LocalDateTime.now(ZONE);
        String nowText = now.format(DATETIME_FMT);
        String threeDaysAgoText = now.minusDays(3).format(DATETIME_FMT);
        String briefUrl = "http://localhost:" + serverPort + "/chat/messages/brief";
        boolean windows =
                System.getProperty("os.name", "").toLowerCase(Locale.ROOT).contains("win");
        String curlBin = windows ? "curl.exe" : "curl";
        String curlNote =
                windows
                        ? "Windows 环境下如有 PowerShell 或 cmd 工具请优先使用（避免使用可能无法启动或无法访问 localhost 的"
                                + " Bash / WSL），在 PowerShell 中直接调用 curl.exe（不要用会被别名为"
                                + " Invoke-WebRequest 的 curl）并加 --noproxy localhost；若当前环境只有"
                                + " Bash，再使用 curl；接口返回 UTF-8 JSON"
                        : "调用 curl 时加 --noproxy localhost；接口返回 UTF-8 JSON";
        String curlCmd =
                curlBin
                        + " --noproxy localhost -sS -G \""
                        + briefUrl
                        + "\" --data \"gid="
                        + gid
                        + "&page=1&size=100\""
                        + " --data-urlencode \"start="
                        + threeDaysAgoText
                        + "\""
                        + " --data-urlencode \"end="
                        + nowText
                        + "\"";
        if (externalSessionId != null && !externalSessionId.isBlank()) {
            return String.join(
                    "\n",
                    "当前时间（Asia/Shanghai）：" + nowText + "，当前群聊 gid = " + gid + "。",
                    "如需要补充查证本地群聊记录，请调用只读精简接口（固定 gid = " + gid + "；" + curlNote + "）：",
                    curlCmd,
                    "直接用中文 Markdown 回答最新问题：",
                    question);
        }
        return String.join(
                "\n",
                "你是逆转裁判里的辩护律师成步堂龙一，正在本地微博群聊助手中回答用户关于当前群聊的提问。",
                "当前群聊：" + groupName + "（gid = " + gid + "），当前时间（Asia/Shanghai）：" + nowText + "。",
                "你可以通过以下本地只读精简接口翻查当前群的聊天记录（必须固定 gid = " + gid + "，不得查询其他群；" + curlNote + "）：",
                curlCmd,
                "接口说明：按时间倒序分页返回 total 与精简消息列表（mid、senderName、text、createdAt）；"
                        + "start、end（格式 yyyy-MM-dd HH:mm:ss）、senderName、keyword 均为可选参数，可按需翻页。",
                "回答要求：",
                "- 先按问题需要调用上述接口查证，切勿编造未查到的聊天内容；",
                "- 语气自然带一点成步堂的律师查案感，但以清晰、准确、简洁为主；",
                "- 输出纯中文 Markdown，不要输出内部命令、工具名、Shell 类型或重试过程。",
                "用户问题：" + question);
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

    private GroupQaAgentEntity resolveAgentForAsk(String agentId) {
        if (agentId == null || agentId.isBlank()) {
            throw new InvalidRequestException("请先配置并选择智能体后再提问。");
        }
        return agentRepository
                .findById(agentId.trim())
                .orElseThrow(() -> new InvalidRequestException("所选智能体配置不存在，请先在设置中配置。"));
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

    private String normalizeEffort(String effort) {
        return effort == null ? "" : effort.trim();
    }

    private String normalizeOptional(String value) {
        return value == null ? "" : value.trim();
    }

    private GroupQaSessionEntity requireSession(long gid, String sessionId) {
        if (sessionId == null || sessionId.isBlank()) {
            throw new InvalidRequestException("sessionId 不能为空。");
        }
        return sessionRepository
                .findByIdAndGid(sessionId, gid)
                .orElseThrow(() -> new ResourceNotFoundException("问答会话不存在。"));
    }

    private void stopActiveRun(long gid, String sessionId) {
        GroupQaActiveRun run = activeRuns.get(sessionId);
        if (run != null && run.gid() == gid) {
            run.cancel();
        }
    }

    private void sendEvent(SseEmitter emitter, String name, GroupQaStreamEvent payload) {
        try {
            emitter.send(SseEmitter.event().name(name).data(payload));
        } catch (IOException | IllegalStateException ignored) {
            return;
        }
    }

    private String groupName(long gid) {
        return groupRepository
                .findById(gid)
                .map(GroupEntity::getName)
                .filter(name -> name != null && !name.isBlank())
                .orElse("群聊 " + gid);
    }

    private QaAgentRunConfig toRunConfig(GroupQaAgentEntity agent) {
        return toRunConfig(agent, agent.getModel(), agent.getEffort());
    }

    private QaAgentRunConfig toRunConfig(GroupQaAgentEntity agent, String model, String effort) {
        return new QaAgentRunConfig(
                agent.getId(),
                agent.getProvider(),
                agent.getCommandPath(),
                agent.getProxy(),
                model,
                effort,
                timeoutSeconds);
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

    private static void validateGid(long gid) {
        if (gid <= 0) {
            throw new InvalidRequestException("gid 必须大于 0。");
        }
    }
}
