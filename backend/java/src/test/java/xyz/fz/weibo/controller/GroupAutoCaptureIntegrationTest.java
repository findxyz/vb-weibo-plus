package xyz.fz.weibo.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.contains;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.reset;
import static org.mockito.Mockito.timeout;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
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
import xyz.fz.weibo.api.GroupListApi;
import xyz.fz.weibo.api.GroupMessagesApi;
import xyz.fz.weibo.api.GroupPushApi;
import xyz.fz.weibo.api.GroupPushEvent;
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
    void initializes_groups_sync_table_toggles_auto_capture_and_preserves_state_on_sync()
            throws Exception {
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

        assertThat(hasGroupSyncRow(DATABASE, 101)).isTrue();
        verifyNoInteractions(groupMessagesApi, groupPushApi);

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

        assertThat(hasGroupSyncRow(DATABASE, 101)).isFalse();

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
    void reads_and_updates_groups_sync_written_with_rust_schema() throws Exception {
        Path rustSchemaPath = Path.of("../rust/src/schema.sql");
        String rustSchema = Files.readString(rustSchemaPath, StandardCharsets.UTF_8);
        assertThat(rustSchema).contains("CREATE TABLE IF NOT EXISTS groups_sync");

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
                             group_type, min_mid, max_mid, created_at, updated_at)
                        VALUES
                            (303, 'Rust 写入群', '', 3, 100, 1, '[]', '', 0, 0, 0, 1000, 2000)
                        """);
                statement.execute("INSERT INTO groups_sync (gid, created_at) VALUES (303, 2000)");
            }
            assertThat(hasGroupSyncRow(rustIsolatedDb, 303)).isTrue();

            try (Connection connection =
                            DriverManager.getConnection(
                                    "jdbc:sqlite:" + DATABASE.toAbsolutePath());
                    Statement statement = connection.createStatement()) {
                statement.execute(
                        """
                        INSERT OR REPLACE INTO groups
                            (gid, name, avatar, member_count, max_member, owner_id, admins, summary,
                             group_type, min_mid, max_mid, created_at, updated_at)
                        VALUES
                            (303, 'Rust 写入群', '', 3, 100, 1, '[]', '', 0, 0, 0, 1000, 9999999999999)
                        """);
                statement.execute(
                        "INSERT OR IGNORE INTO groups_sync (gid, created_at) VALUES (303, 2000)");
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

            assertThat(hasGroupSyncRow(DATABASE, 303)).isFalse();
        } finally {
            Files.deleteIfExists(rustIsolatedDb);
            try (Connection connection =
                            DriverManager.getConnection(
                                    "jdbc:sqlite:" + DATABASE.toAbsolutePath());
                    Statement statement = connection.createStatement()) {
                statement.execute("DELETE FROM groups_sync WHERE gid = 303");
                statement.execute("DELETE FROM groups WHERE gid = 303");
            }
        }
    }

    @Test
    void scheduled_capture_and_push_events_dynamically_follow_groups_sync() throws Exception {
        insertTestGroups();
        try {
            GroupMessagesResponse.Message capturedMessage =
                    new GroupMessagesResponse.Message(
                            401001L,
                            401L,
                            321,
                            9L,
                            new GroupMessagesResponse.Sender(9L, "群友", ""),
                            "定时或推送拉取的新消息",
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
                    .thenReturn(new GroupMessagesResponse(true, List.of(capturedMessage), 0));

            mockMvc.perform(
                            post("/chat/groups/autoCapture")
                                    .param("gid", "401")
                                    .param("enabled", "true"))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.autoCapture").value(true));

            verifyNoInteractions(groupMessagesApi);

            syncTask.syncGroupMessages();
            verify(groupMessagesApi).messages(new GroupMessagesRequest(401L, null));
            verify(groupMessagesApi, never()).messages(new GroupMessagesRequest(402L, null));
            assertThat(readMessageCount(DATABASE, 401)).isEqualTo(1);

            eventPublisher.publishEvent(
                    new GroupPushEvent(
                            objectMapper.readTree(
                                    "{\"type\":\"groupchat\",\"info\":{\"gid\":402}}")));
            eventPublisher.publishEvent(
                    new GroupPushEvent(
                            objectMapper.readTree(
                                    "{\"type\":\"groupchat\",\"info\":{\"gid\":401}}")));

            verify(groupMessagesApi, timeout(3_000).atLeast(2))
                    .messages(new GroupMessagesRequest(401L, null));
            verify(groupMessagesApi, never()).messages(new GroupMessagesRequest(402L, null));

            mockMvc.perform(
                            post("/chat/groups/autoCapture")
                                    .param("gid", "401")
                                    .param("enabled", "false"))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.autoCapture").value(false));

            assertThat(readMessageCount(DATABASE, 401)).isEqualTo(1);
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
                         group_type, min_mid, max_mid, created_at, updated_at)
                    VALUES
                        (401, '动态测试群 1', '', 10, 500, 1, '[]', '', 0, 0, 0, 1000, 5000),
                        (402, '动态测试群 2', '', 10, 500, 1, '[]', '', 0, 0, 0, 1000, 4000)
                    """);
            statement.execute("DELETE FROM groups_sync WHERE gid IN (401, 402)");
        }
    }

    private void cleanupTestGroups() throws Exception {
        try (Connection connection =
                        DriverManager.getConnection("jdbc:sqlite:" + DATABASE.toAbsolutePath());
                Statement statement = connection.createStatement()) {
            statement.execute("DELETE FROM groups_sync WHERE gid IN (401, 402)");
            statement.execute("DELETE FROM messages WHERE gid IN (401, 402)");
            statement.execute("DELETE FROM groups WHERE gid IN (401, 402)");
        }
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

    private boolean hasGroupSyncRow(Path database, long gid) throws Exception {
        try (Connection connection =
                        DriverManager.getConnection("jdbc:sqlite:" + database.toAbsolutePath());
                Statement statement = connection.createStatement();
                ResultSet rs =
                        statement.executeQuery("SELECT 1 FROM groups_sync WHERE gid = " + gid)) {
            return rs.next();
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
