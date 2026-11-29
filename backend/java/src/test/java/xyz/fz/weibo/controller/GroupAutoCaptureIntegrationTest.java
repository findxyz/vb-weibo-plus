package xyz.fz.weibo.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.contains;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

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
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import xyz.fz.weibo.api.GroupListApi;
import xyz.fz.weibo.config.DatabaseSchemaMigrator;
import xyz.fz.weibo.model.response.GroupListResponse;

@SpringBootTest
@AutoConfigureMockMvc
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class GroupAutoCaptureIntegrationTest {

    private static final Path DATABASE = createLegacyDatabase();

    @Autowired private MockMvc mockMvc;

    @Autowired private DataSource dataSource;

    @Autowired private DatabaseSchemaMigrator schemaMigrator;

    @MockitoBean private GroupListApi groupListApi;

    @DynamicPropertySource
    static void databaseProperties(DynamicPropertyRegistry registry) {
        registry.add("weibo.database-path", () -> DATABASE.toAbsolutePath().toString());
        registry.add(
                "spring.datasource.url",
                () -> "jdbc:sqlite:" + DATABASE.toAbsolutePath() + "?busy_timeout=5000");
        registry.add("weibo.cookie-file", () -> "target/auto-capture-integration.cookie");
        registry.add("weibo.chat.auto-sync-gids", () -> "");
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

        try (Connection connection =
                        DriverManager.getConnection("jdbc:sqlite:" + DATABASE.toAbsolutePath());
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
