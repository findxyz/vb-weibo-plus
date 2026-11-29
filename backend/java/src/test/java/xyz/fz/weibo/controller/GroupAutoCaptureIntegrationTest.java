package xyz.fz.weibo.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.contains;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.reset;
import static org.mockito.Mockito.timeout;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import javax.sql.DataSource;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.http.MediaType;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.sqlite.SQLiteDataSource;
import xyz.fz.weibo.api.GroupListApi;
import xyz.fz.weibo.api.GroupMessagesApi;
import xyz.fz.weibo.api.GroupPushApi;
import xyz.fz.weibo.api.GroupPushEvent;
import xyz.fz.weibo.client.exception.WeiboCookieExpiredException;
import xyz.fz.weibo.config.DatabaseSchemaMigrator;
import xyz.fz.weibo.model.request.GroupMessagesRequest;
import xyz.fz.weibo.model.response.GroupListResponse;
import xyz.fz.weibo.model.response.GroupMessagesResponse;
import xyz.fz.weibo.task.SyncTask;

@SpringBootTest
@AutoConfigureMockMvc
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class GroupAutoCaptureIntegrationTest {

    private static final Path DATABASE = createLegacyDatabase();

    @Autowired private MockMvc mockMvc;

    @Autowired private DataSource dataSource;

    @Autowired private DatabaseSchemaMigrator schemaMigrator;

    @Autowired private SyncTask syncTask;

    @Autowired private ApplicationEventPublisher eventPublisher;

    @Autowired private ObjectMapper objectMapper;

    @MockitoBean private GroupListApi groupListApi;

    @MockitoBean private GroupMessagesApi groupMessagesApi;

    @MockitoBean private GroupPushApi groupPushApi;

    @DynamicPropertySource
    static void databaseProperties(DynamicPropertyRegistry registry) {
        registry.add("weibo.database-path", () -> DATABASE.toAbsolutePath().toString());
        registry.add(
                "spring.datasource.url",
                () -> "jdbc:sqlite:" + DATABASE.toAbsolutePath() + "?busy_timeout=5000");
        registry.add("weibo.cookie-file", () -> "target/auto-capture-integration.cookie");
    }

    @BeforeEach
    void reset_mocks() {
        reset(groupListApi, groupMessagesApi, groupPushApi);
        when(groupMessagesApi.messages(any()))
                .thenReturn(new GroupMessagesResponse(true, List.of(), 0));
    }

    @AfterAll
    void delete_database() throws Exception {
        if (dataSource instanceof AutoCloseable closeable) {
            closeable.close();
        }
        Files.deleteIfExists(DATABASE);
        Files.deleteIfExists(Path.of(DATABASE + "-shm"));
        Files.deleteIfExists(Path.of(DATABASE + "-wal"));
    }

    @Test
    void upgrades_legacy_database_toggles_auto_capture_and_preserves_state_on_sync()
            throws Exception {
        schemaMigrator.migrate();

        mockMvc.perform(get("/chat/groups"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].gid").value(101))
                .andExpect(jsonPath("$[0].name").value("历史老群"))
                .andExpect(jsonPath("$[0].autoCapture").value(false));

        mockMvc.perform(
                        post("/chat/groups/autoCapture")
                                .contentType(MediaType.APPLICATION_FORM_URLENCODED)
                                .param("gid", "101")
                                .param("enabled", "true"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.gid").value(101))
                .andExpect(jsonPath("$.autoCapture").value(true));

        assertThat(readAutoCaptureColumn(DATABASE, 101)).isEqualTo(1);
        verify(groupPushApi, timeout(3_000).atLeastOnce()).open();
        verify(groupMessagesApi, timeout(3_000).atLeastOnce())
                .messages(new GroupMessagesRequest(101L, null));

        GroupListResponse upstream =
                new GroupListResponse(
                        2,
                        List.of(
                                new GroupListResponse.Contact(
                                        new GroupListResponse.GroupUser(
                                                101L,
                                                2,
                                                "改名后的老群",
                                                25,
                                                500,
                                                "https://example.test/101.jpg",
                                                9L,
                                                List.of(9L),
                                                "新简介",
                                                3)),
                                new GroupListResponse.Contact(
                                        new GroupListResponse.GroupUser(
                                                202L,
                                                2,
                                                "新同步群",
                                                10,
                                                200,
                                                "https://example.test/202.jpg",
                                                8L,
                                                List.of(8L),
                                                "新群简介",
                                                1))));
        when(groupListApi.list()).thenReturn(upstream);

        mockMvc.perform(post("/chat/groups/sync")).andExpect(status().isOk());

        mockMvc.perform(get("/chat/groups"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[?(@.gid == 101)].name", contains("改名后的老群")))
                .andExpect(jsonPath("$[?(@.gid == 101)].autoCapture", contains(true)))
                .andExpect(jsonPath("$[?(@.gid == 202)].name", contains("新同步群")))
                .andExpect(jsonPath("$[?(@.gid == 202)].autoCapture", contains(false)));

        mockMvc.perform(
                        post("/chat/groups/autoCapture")
                                .param("gid", "101")
                                .param("enabled", "false"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.gid").value(101))
                .andExpect(jsonPath("$.autoCapture").value(false));

        assertThat(readAutoCaptureColumn(DATABASE, 101)).isZero();
        verify(groupPushApi, timeout(3_000).atLeastOnce()).closeConnection();

        mockMvc.perform(
                        post("/chat/groups/autoCapture")
                                .param("gid", "999999")
                                .param("enabled", "true"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value(404));

        mockMvc.perform(post("/chat/groups/autoCapture").param("gid", "0").param("enabled", "true"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value(400));
    }

    @Test
    void reads_and_updates_auto_capture_written_with_rust_schema_encoding() throws Exception {
        Path rustSchemaPath = Path.of("../rust/src/schema.sql");
        String rustSchema = Files.readString(rustSchemaPath, StandardCharsets.UTF_8);
        assertThat(rustSchema).contains("auto_capture");

        Path rustIsolatedDb = Files.createTempFile("weibo-rust-schema-compat-", ".db");
        try {
            try (Connection connection =
                            DriverManager.getConnection(
                                    "jdbc:sqlite:" + rustIsolatedDb.toAbsolutePath());
                    Statement statement = connection.createStatement()) {
                for (String ddl : rustSchema.split(";")) {
                    String trimmed = ddl.trim();
                    if (!trimmed.isEmpty()) {
                        statement.execute(trimmed);
                    }
                }
                statement.execute(
                        """
                        INSERT INTO groups
                            (gid, name, avatar, member_count, max_member, owner_id, admins, summary,
                             group_type, min_mid, max_mid, auto_capture, created_at, updated_at)
                        VALUES
                            (303, 'Rust 写入群', '', 3, 100, 1, '[]', '', 0, 0, 0, 1, 1000, 2000)
                        """);
            }
            var rustDataSource = new SQLiteDataSource();
            rustDataSource.setUrl("jdbc:sqlite:" + rustIsolatedDb.toAbsolutePath());
            new DatabaseSchemaMigrator(rustDataSource, null).migrate();
            assertThat(readAutoCaptureColumn(rustIsolatedDb, 303)).isEqualTo(1);

            try (Connection connection =
                            DriverManager.getConnection(
                                    "jdbc:sqlite:" + DATABASE.toAbsolutePath());
                    Statement statement = connection.createStatement()) {
                statement.execute(
                        """
                        INSERT OR REPLACE INTO groups
                            (gid, name, avatar, member_count, max_member, owner_id, admins, summary,
                             group_type, min_mid, max_mid, auto_capture, created_at, updated_at)
                        VALUES
                            (303, 'Rust 写入群', '', 3, 100, 1, '[]', '', 0, 0, 0, 1, 1000, 9999999999999)
                        """);
            }

            mockMvc.perform(get("/chat/groups"))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$[?(@.gid == 303)].autoCapture", contains(true)));

            mockMvc.perform(
                            post("/chat/groups/autoCapture")
                                    .param("gid", "303")
                                    .param("enabled", "false"))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.gid").value(303))
                    .andExpect(jsonPath("$.autoCapture").value(false));

            assertThat(readAutoCaptureColumn(DATABASE, 303)).isZero();
        } finally {
            Files.deleteIfExists(rustIsolatedDb);
        }
    }

    @Test
    void coordinates_async_capture_push_filtering_websocket_lifecycle_and_failure_isolation()
            throws Exception {
        insertTestGroups();
        try {
            CountDownLatch upstreamStarted = new CountDownLatch(1);
            CountDownLatch releaseUpstream = new CountDownLatch(1);
            GroupMessagesResponse.Message capturedMessage =
                    new GroupMessagesResponse.Message(
                            401001L,
                            401L,
                            321,
                            9L,
                            new GroupMessagesResponse.Sender(9L, "群友", ""),
                            "开启即拉取的新消息",
                            0,
                            1_700_000_000L,
                            null,
                            null,
                            null,
                            null,
                            null,
                            null,
                            null,
                            null,
                            null,
                            null,
                            null,
                            null);
            when(groupMessagesApi.messages(new GroupMessagesRequest(401L, null)))
                    .thenAnswer(invocation -> {
                        upstreamStarted.countDown();
                        assertThat(releaseUpstream.await(5, TimeUnit.SECONDS)).isTrue();
                        return new GroupMessagesResponse(
                                true, List.of(capturedMessage), 1_700_000_001L);
                    });

            mockMvc.perform(
                            post("/chat/groups/autoCapture")
                                    .param("gid", "401")
                                    .param("enabled", "true"))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.gid").value(401))
                    .andExpect(jsonPath("$.autoCapture").value(true));

            assertThat(upstreamStarted.await(3, TimeUnit.SECONDS)).isTrue();
            releaseUpstream.countDown();
            verify(groupPushApi, timeout(3_000).atLeastOnce()).open();
            awaitCapturedMessageCount(401L, 1);

            when(groupMessagesApi.messages(new GroupMessagesRequest(402L, null)))
                    .thenThrow(new WeiboCookieExpiredException("未登录。"));

            mockMvc.perform(
                            post("/chat/groups/autoCapture")
                                    .param("gid", "402")
                                    .param("enabled", "true"))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.gid").value(402))
                    .andExpect(jsonPath("$.autoCapture").value(true));

            verify(groupMessagesApi, timeout(3_000).atLeastOnce())
                    .messages(new GroupMessagesRequest(402L, null));
            assertThat(readAutoCaptureColumn(DATABASE, 402)).isEqualTo(1);
            mockMvc.perform(get("/chat/groups"))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$[?(@.gid == 402)].autoCapture", contains(true)));

            when(groupMessagesApi.messages(any()))
                    .thenReturn(new GroupMessagesResponse(true, List.of(), 0));
            clearInvocations(groupMessagesApi, groupPushApi);

            syncTask.syncGroupMessages();

            verify(groupMessagesApi).messages(new GroupMessagesRequest(401L, null));
            verify(groupMessagesApi).messages(new GroupMessagesRequest(402L, null));
            verify(groupMessagesApi, never()).messages(new GroupMessagesRequest(403L, null));

            clearInvocations(groupMessagesApi, groupPushApi);
            eventPublisher.publishEvent(
                    new GroupPushEvent(
                            objectMapper.readTree(
                                    "{\"type\":\"groupchat\",\"info\":{\"gid\":403}}")));
            eventPublisher.publishEvent(
                    new GroupPushEvent(
                            objectMapper.readTree(
                                    "{\"type\":\"groupchat\",\"info\":{\"gid\":401}}")));

            verify(groupMessagesApi, timeout(3_000)).messages(new GroupMessagesRequest(401L, null));
            verify(groupMessagesApi, never()).messages(new GroupMessagesRequest(403L, null));

            clearInvocations(groupMessagesApi, groupPushApi);
            mockMvc.perform(
                            post("/chat/groups/autoCapture")
                                    .param("gid", "402")
                                    .param("enabled", "false"))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.autoCapture").value(false));

            eventPublisher.publishEvent(
                    new GroupPushEvent(
                            objectMapper.readTree(
                                    "{\"type\":\"groupchat\",\"info\":{\"gid\":402}}")));
            syncTask.syncGroupMessages();

            verify(groupMessagesApi).messages(new GroupMessagesRequest(401L, null));
            verify(groupMessagesApi, never()).messages(new GroupMessagesRequest(402L, null));
            verify(groupPushApi, never()).closeConnection();

            mockMvc.perform(
                            post("/chat/groups/autoCapture")
                                    .param("gid", "401")
                                    .param("enabled", "false"))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.autoCapture").value(false));

            verify(groupPushApi, timeout(3_000).atLeastOnce()).closeConnection();
            mockMvc.perform(
                            get("/chat/messages")
                                    .param("gid", "401")
                                    .param("page", "1")
                                    .param("size", "20"))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.total").value(1))
                    .andExpect(jsonPath("$.items[0].mid").value(401001))
                    .andExpect(jsonPath("$.items[0].text").value("开启即拉取的新消息"));
        } finally {
            cleanupTestGroups();
        }
    }

    private void insertTestGroups() throws Exception {
        try (Connection connection =
                        DriverManager.getConnection("jdbc:sqlite:" + DATABASE.toAbsolutePath());
                Statement statement = connection.createStatement()) {
            statement.execute(
                    """
                    INSERT OR REPLACE INTO groups
                        (gid, name, avatar, member_count, max_member, owner_id, admins, summary,
                         group_type, min_mid, max_mid, auto_capture, created_at, updated_at)
                    VALUES
                        (401, '动态测试群一', '', 5, 100, 1, '[]', '', 0, 0, 0, 0, 100, 100),
                        (402, '动态测试群二', '', 5, 100, 1, '[]', '', 0, 0, 0, 0, 100, 90),
                        (403, '未开启群三', '', 5, 100, 1, '[]', '', 0, 0, 0, 0, 100, 80)
                    """);
        }
    }

    private void cleanupTestGroups() throws Exception {
        try (Connection connection =
                        DriverManager.getConnection("jdbc:sqlite:" + DATABASE.toAbsolutePath());
                Statement statement = connection.createStatement()) {
            statement.execute("DELETE FROM messages WHERE gid IN (401, 402, 403)");
            statement.execute("DELETE FROM groups WHERE gid IN (401, 402, 403)");
        }
    }

    private void awaitCapturedMessageCount(long gid, int expectedCount) throws Exception {
        long deadline = System.currentTimeMillis() + 3_000;
        while (System.currentTimeMillis() < deadline) {
            if (readMessageCount(DATABASE, gid) >= expectedCount) {
                return;
            }
            Thread.sleep(50);
        }
        assertThat(readMessageCount(DATABASE, gid)).isGreaterThanOrEqualTo(expectedCount);
    }

    private int readMessageCount(Path database, long gid) throws Exception {
        try (Connection connection =
                        DriverManager.getConnection("jdbc:sqlite:" + database.toAbsolutePath());
                Statement statement = connection.createStatement();
                ResultSet rs =
                        statement.executeQuery(
                                "SELECT count(*) FROM messages WHERE gid = " + gid)) {
            if (!rs.next()) {
                return 0;
            }
            return rs.getInt(1);
        }
    }

    private int readAutoCaptureColumn(Path database, long gid) throws Exception {
        try (Connection connection =
                        DriverManager.getConnection("jdbc:sqlite:" + database.toAbsolutePath());
                Statement statement = connection.createStatement();
                ResultSet rs =
                        statement.executeQuery(
                                "SELECT auto_capture FROM groups WHERE gid = " + gid)) {
            if (!rs.next()) {
                throw new IllegalStateException("Expected group row for gid " + gid);
            }
            return rs.getInt(1);
        }
    }

    private static Path createLegacyDatabase() {
        try {
            Path db = Files.createTempFile("legacy-groups-", ".db");
            try (Connection connection =
                            DriverManager.getConnection("jdbc:sqlite:" + db.toAbsolutePath());
                    Statement statement = connection.createStatement()) {
                statement.execute(
                        """
                        CREATE TABLE groups (
                            gid           BIGINT PRIMARY KEY,
                            name          VARCHAR NOT NULL DEFAULT '',
                            avatar        VARCHAR DEFAULT '',
                            member_count  INT DEFAULT 0,
                            max_member    INT DEFAULT 0,
                            owner_id      BIGINT DEFAULT 0,
                            admins        TEXT DEFAULT '[]',
                            summary       VARCHAR DEFAULT '',
                            group_type    INT DEFAULT 0,
                            min_mid       BIGINT DEFAULT 0,
                            max_mid       BIGINT DEFAULT 0,
                            created_at    BIGINT DEFAULT 0,
                            updated_at    BIGINT DEFAULT 0
                        )
                        """);
                statement.execute(
                        """
                        INSERT INTO groups
                            (gid, name, avatar, member_count, max_member, owner_id, admins,
                             summary, group_type, min_mid, max_mid, created_at, updated_at)
                        VALUES
                            (101, '历史老群', '', 12, 500, 9, '[9]', '老简介', 3, 10, 20, 1000, 2000)
                        """);
            }
            return db;
        } catch (Exception e) {
            throw new IllegalStateException("Failed to create legacy SQLite database", e);
        }
    }
}
