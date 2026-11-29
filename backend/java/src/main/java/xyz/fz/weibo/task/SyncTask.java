package xyz.fz.weibo.task;

import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.CommandLineRunner;
import org.springframework.context.event.EventListener;
import org.springframework.core.env.Environment;
import org.springframework.scheduling.annotation.Async;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import xyz.fz.weibo.api.GroupPushEvent;
import xyz.fz.weibo.domain.GroupAutoCaptureChangedEvent;
import xyz.fz.weibo.service.ChatService;
import xyz.fz.weibo.service.PostService;

@Component
public class SyncTask implements CommandLineRunner {

    private static final Logger log = LoggerFactory.getLogger(SyncTask.class);
    private static final String LEGACY_AUTO_SYNC_PROPERTY = "weibo.chat.auto-sync-gids";
    private static final String LEGACY_AUTO_SYNC_ENV = "WEIBO_AUTO_SYNC_GIDS";

    private final ChatService chatService;
    private final PostService postService;
    private final Environment environment;
    private final Object webSocketLock = new Object();

    public SyncTask(ChatService chatService, PostService postService, Environment environment) {
        this.chatService = chatService;
        this.postService = postService;
        this.environment = environment;
    }

    @Override
    public void run(String... args) {
        warnIfLegacyAutoSyncConfigured();
        runSafely("启动时同步群列表", chatService::syncGroups);
    }

    @Scheduled(fixedDelayString = "${weibo.chat.sync-group-fixed-delay:1m}", initialDelay = 2_000)
    public void syncGroupMessages() {
        List<Long> enabledGids = chatService.queryAutoCaptureGroupIds();
        if (enabledGids.isEmpty()) {
            return;
        }
        runSafely(
                "群消息增量同步",
                () -> {
                    for (long gid : enabledGids) {
                        if (!chatService.queryAutoCaptureGroupIds().contains(gid)) {
                            continue;
                        }
                        chatService.saveIncremental(gid);
                    }
                });
    }

    @Scheduled(fixedDelay = 60_000, initialDelay = 2_000)
    public void reconcileWebSocket() {
        synchronized (webSocketLock) {
            if (chatService.queryAutoCaptureGroupIds().isEmpty()) {
                runSafely("关闭微博 WebSocket", chatService::closeWebSocket);
                return;
            }
            runSafely("微博 WebSocket 初始化", chatService::openWebSocket);
        }
    }

    @Async
    @EventListener
    public void onGroupPush(GroupPushEvent event) {
        if (!"groupchat".equals(event.data().path("type").asText())) {
            return;
        }
        long gid = event.data().path("info").path("gid").asLong();
        if (gid <= 0 || !chatService.queryAutoCaptureGroupIds().contains(gid)) {
            return;
        }
        runSafely("群消息推送后补拉（gid = " + gid + "）", () -> chatService.saveIncremental(gid));
    }

    @Async
    @EventListener
    public void onGroupAutoCaptureChanged(GroupAutoCaptureChangedEvent event) {
        reconcileWebSocket();
        if (!event.enabled() || !chatService.queryAutoCaptureGroupIds().contains(event.gid())) {
            return;
        }
        runSafely(
                "群消息开启自动同步后立即增量同步（gid = " + event.gid() + "）",
                () -> chatService.saveIncremental(event.gid()));
    }

    @Scheduled(fixedDelay = 600_000, initialDelay = 2_000)
    public void syncBloggerBlogs() {
        runSafely(
                "博主微博增量同步",
                () -> {
                    for (var blogger : postService.queryBloggers()) {
                        postService.saveIncremental(blogger.uid());
                    }
                });
    }

    private void warnIfLegacyAutoSyncConfigured() {
        if (environment.containsProperty(LEGACY_AUTO_SYNC_PROPERTY)) {
            log.warn("检测到已弃用的配置项 weibo.chat.auto-sync-gids，该配置已忽略，请改在群聊页面管理各群的自动同步开关。");
        }
        if (environment.containsProperty(LEGACY_AUTO_SYNC_ENV)) {
            log.warn("检测到已弃用的环境变量 WEIBO_AUTO_SYNC_GIDS，该配置已忽略，请改在群聊页面管理各群的自动同步开关。");
        }
    }

    private void runSafely(String taskName, Runnable task) {
        try {
            task.run();
        } catch (RuntimeException e) {
            log.atWarn().addArgument(taskName).addArgument(e::getMessage).log("{}失败：{}");
        }
    }
}
