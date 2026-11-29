package xyz.fz.weibo.task;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.lang.reflect.Method;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.context.event.EventListener;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.scheduling.annotation.Async;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import xyz.fz.weibo.WeiboApplication;
import xyz.fz.weibo.api.GroupPushEvent;
import xyz.fz.weibo.client.exception.WeiboCookieExpiredException;
import xyz.fz.weibo.client.exception.WeiboException;
import xyz.fz.weibo.domain.BloggerRecord;
import xyz.fz.weibo.domain.GroupAutoCaptureChangedEvent;
import xyz.fz.weibo.service.ChatService;
import xyz.fz.weibo.service.PostService;

@ExtendWith({MockitoExtension.class, OutputCaptureExtension.class})
class SyncTaskTest {

    @Mock private ChatService chatService;

    @Mock private PostService postService;

    private SyncTask syncTask;

    @BeforeEach
    void set_up() {
        syncTask = new SyncTask(chatService, postService, new MockEnvironment());
    }

    @Test
    void application_start_syncs_groups_once(CapturedOutput output) {
        syncTask.run();

        verify(chatService).syncGroups();
        assertThat(output.getOut()).doesNotContain("weibo.chat.auto-sync-gids");
        assertThat(output.getOut()).doesNotContain("WEIBO_AUTO_SYNC_GIDS");
    }

    @Test
    void application_start_continues_when_group_sync_requires_login() {
        doThrow(new WeiboCookieExpiredException("未登录。")).when(chatService).syncGroups();

        assertThatCode(syncTask::run).doesNotThrowAnyException();
    }

    @Test
    void application_start_warns_and_ignores_legacy_auto_sync_property(CapturedOutput output) {
        MockEnvironment environment =
                new MockEnvironment().withProperty("weibo.chat.auto-sync-gids", "101,invalid");
        SyncTask legacyTask = new SyncTask(chatService, postService, environment);
        when(chatService.queryAutoCaptureGroupIds()).thenReturn(List.of());

        legacyTask.run();
        legacyTask.syncGroupMessages();
        legacyTask.reconcileWebSocket();

        assertThat(output.getOut()).contains("weibo.chat.auto-sync-gids").contains("弃用");
        verify(chatService, never()).saveIncremental(anyLong());
        verify(chatService, never()).openWebSocket();
    }

    @Test
    void application_start_warns_and_ignores_legacy_auto_sync_env(CapturedOutput output) {
        MockEnvironment environment =
                new MockEnvironment().withProperty("WEIBO_AUTO_SYNC_GIDS", "101,202");
        SyncTask legacyTask = new SyncTask(chatService, postService, environment);

        legacyTask.run();

        assertThat(output.getOut()).contains("WEIBO_AUTO_SYNC_GIDS").contains("弃用");
    }

    @Test
    void group_message_check_dynamically_syncs_only_enabled_groups() {
        when(chatService.queryAutoCaptureGroupIds()).thenReturn(List.of(101L, 202L));
        syncTask.syncGroupMessages();

        when(chatService.queryAutoCaptureGroupIds()).thenReturn(List.of(202L));
        syncTask.syncGroupMessages();

        verify(chatService, times(1)).saveIncremental(101L);
        verify(chatService, times(2)).saveIncremental(202L);
        verify(chatService, never()).saveIncremental(303L);
    }

    @Test
    void group_message_check_skips_group_disabled_mid_cycle() {
        when(chatService.queryAutoCaptureGroupIds())
                .thenReturn(List.of(101L, 202L))
                .thenReturn(List.of(101L, 202L))
                .thenReturn(List.of(101L));

        syncTask.syncGroupMessages();

        verify(chatService).saveIncremental(101L);
        verify(chatService, never()).saveIncremental(202L);
    }

    @Test
    void group_message_check_stops_after_one_group_fails() {
        when(chatService.queryAutoCaptureGroupIds()).thenReturn(List.of(101L, 202L));
        doThrow(new WeiboException("上游失败。")).when(chatService).saveIncremental(101L);

        syncTask.syncGroupMessages();

        verify(chatService, never()).saveIncremental(202L);
    }

    @Test
    void group_message_check_skips_all_when_no_groups_are_enabled() {
        when(chatService.queryAutoCaptureGroupIds()).thenReturn(List.of());

        syncTask.syncGroupMessages();

        verify(chatService, never()).saveIncremental(anyLong());
    }

    @Test
    void websocket_check_opens_when_enabled_groups_exist_and_closes_when_none_remain() {
        when(chatService.queryAutoCaptureGroupIds())
                .thenReturn(List.of(101L))
                .thenReturn(List.of());

        syncTask.reconcileWebSocket();
        verify(chatService).openWebSocket();
        verify(chatService, never()).closeWebSocket();

        syncTask.reconcileWebSocket();
        verify(chatService, times(1)).openWebSocket();
        verify(chatService).closeWebSocket();
    }

    @Test
    void websocket_check_handles_weibo_failure() {
        when(chatService.queryAutoCaptureGroupIds()).thenReturn(List.of(101L));
        doThrow(new WeiboException("上游失败。")).when(chatService).openWebSocket();

        assertThatCode(syncTask::reconcileWebSocket).doesNotThrowAnyException();
    }

    @Test
    void groupchat_push_dynamically_filters_by_enabled_groups() throws Exception {
        ObjectMapper mapper = new ObjectMapper();
        when(chatService.queryAutoCaptureGroupIds())
                .thenReturn(List.of(101L))
                .thenReturn(List.of(101L))
                .thenReturn(List.of());

        syncTask.onGroupPush(new GroupPushEvent(mapper.readTree("{\"type\":\"other\"}")));
        syncTask.onGroupPush(
                new GroupPushEvent(
                        mapper.readTree("{\"type\":\"groupchat\",\"info\":{\"gid\":202}}")));
        syncTask.onGroupPush(
                new GroupPushEvent(
                        mapper.readTree("{\"type\":\"groupchat\",\"info\":{\"gid\":101}}")));
        syncTask.onGroupPush(
                new GroupPushEvent(
                        mapper.readTree("{\"type\":\"groupchat\",\"info\":{\"gid\":101}}")));

        verify(chatService, times(1)).saveIncremental(101L);
        verify(chatService, never()).saveIncremental(202L);
    }

    @Test
    void enabling_auto_capture_opens_websocket_and_captures_incrementally() {
        when(chatService.queryAutoCaptureGroupIds()).thenReturn(List.of(101L));

        syncTask.onGroupAutoCaptureChanged(new GroupAutoCaptureChangedEvent(101L, true));

        verify(chatService).openWebSocket();
        verify(chatService).saveIncremental(101L);
    }

    @Test
    void enabling_auto_capture_still_attempts_capture_when_websocket_fails_and_handles_errors() {
        when(chatService.queryAutoCaptureGroupIds()).thenReturn(List.of(101L));
        doThrow(new WeiboException("连接失败。")).when(chatService).openWebSocket();
        doThrow(new WeiboCookieExpiredException("未登录。")).when(chatService).saveIncremental(101L);

        assertThatCode(() ->
                        syncTask.onGroupAutoCaptureChanged(
                                new GroupAutoCaptureChangedEvent(101L, true)))
                .doesNotThrowAnyException();

        verify(chatService).openWebSocket();
        verify(chatService).saveIncremental(101L);
    }

    @Test
    void enabling_auto_capture_skips_when_group_is_no_longer_enabled() {
        when(chatService.queryAutoCaptureGroupIds()).thenReturn(List.of());

        syncTask.onGroupAutoCaptureChanged(new GroupAutoCaptureChangedEvent(101L, true));

        verify(chatService).closeWebSocket();
        verify(chatService, never()).openWebSocket();
        verify(chatService, never()).saveIncremental(anyLong());
    }

    @Test
    void disabling_auto_capture_closes_websocket_only_when_no_enabled_groups_remain() {
        when(chatService.queryAutoCaptureGroupIds())
                .thenReturn(List.of(202L))
                .thenReturn(List.of());

        syncTask.onGroupAutoCaptureChanged(new GroupAutoCaptureChangedEvent(101L, false));
        verify(chatService, never()).closeWebSocket();

        syncTask.onGroupAutoCaptureChanged(new GroupAutoCaptureChangedEvent(202L, false));
        verify(chatService).closeWebSocket();
    }

    @Test
    void auto_capture_change_listener_is_async_event_listener() throws NoSuchMethodException {
        Method method =
                SyncTask.class.getMethod(
                        "onGroupAutoCaptureChanged", GroupAutoCaptureChangedEvent.class);

        assertThat(method.getAnnotation(Async.class)).isNotNull();
        assertThat(method.getAnnotation(EventListener.class)).isNotNull();
    }

    @Test
    void group_message_check_runs_every_minute_by_default() throws NoSuchMethodException {
        Method method = SyncTask.class.getMethod("syncGroupMessages");

        Scheduled scheduled = method.getAnnotation(Scheduled.class);

        assertThat(scheduled).isNotNull();
        assertThat(scheduled.fixedDelayString())
                .isEqualTo("${weibo.chat.sync-group-fixed-delay:1m}");
        assertThat(scheduled.initialDelay()).isEqualTo(2_000);
        assertThat(WeiboApplication.class).hasAnnotation(EnableScheduling.class);
    }

    @Test
    void websocket_check_runs_every_minute() throws NoSuchMethodException {
        Method method = SyncTask.class.getMethod("reconcileWebSocket");

        Scheduled scheduled = method.getAnnotation(Scheduled.class);

        assertThat(scheduled).isNotNull();
        assertThat(scheduled.fixedDelay()).isEqualTo(60_000);
        assertThat(scheduled.initialDelay()).isEqualTo(2_000);
    }

    @Test
    void blogger_blog_check_incrementally_saves_every_local_blogger() {
        when(postService.queryBloggers()).thenReturn(List.of(blogger(303), blogger(404)));

        syncTask.syncBloggerBlogs();

        verify(postService).saveIncremental(303);
        verify(postService).saveIncremental(404);
    }

    @Test
    void blogger_blog_check_stops_after_one_blogger_fails() {
        when(postService.queryBloggers()).thenReturn(List.of(blogger(303), blogger(404)));
        doThrow(new WeiboException("上游失败。")).when(postService).saveIncremental(303);

        syncTask.syncBloggerBlogs();

        verify(postService, never()).saveIncremental(404);
    }

    @Test
    void blogger_blog_check_runs_every_10_minutes() throws NoSuchMethodException {
        Method method = SyncTask.class.getMethod("syncBloggerBlogs");

        Scheduled scheduled = method.getAnnotation(Scheduled.class);

        assertThat(scheduled).isNotNull();
        assertThat(scheduled.fixedDelay()).isEqualTo(600_000);
        assertThat(scheduled.initialDelay()).isEqualTo(2_000);
    }

    private BloggerRecord blogger(long uid) {
        return new BloggerRecord(uid, "", "", "", false);
    }
}
