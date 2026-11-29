package xyz.fz.weibo.task;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import xyz.fz.weibo.api.GroupListApi;
import xyz.fz.weibo.api.GroupMessagesApi;
import xyz.fz.weibo.api.GroupPushApi;

@SpringBootTest(
        properties = {
            "weibo.database-path=:memory:",
            "weibo.cookie-file=target/legacy-auto-sync-startup.cookie",
            "weibo.chat.auto-sync-gids=999001,not-a-number"
        })
@ExtendWith(OutputCaptureExtension.class)
class LegacyAutoSyncConfigStartupTest {

    @Autowired private SyncTask syncTask;

    @MockitoBean private GroupListApi groupListApi;

    @MockitoBean private GroupMessagesApi groupMessagesApi;

    @MockitoBean private GroupPushApi groupPushApi;

    @Test
    void starts_cleanly_warns_and_ignores_legacy_auto_sync_gids_property(CapturedOutput output) {
        syncTask.run();
        syncTask.syncGroupMessages();
        syncTask.reconcileWebSocket();

        assertThat(output.getOut()).contains("weibo.chat.auto-sync-gids").contains("弃用");
        verifyNoInteractions(groupMessagesApi);
        verify(groupPushApi, never()).open();
    }
}
