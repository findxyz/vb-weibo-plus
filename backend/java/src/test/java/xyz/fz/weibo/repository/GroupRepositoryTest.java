package xyz.fz.weibo.repository;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Files;
import java.nio.file.Path;
import javax.sql.DataSource;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.orm.jpa.DataJpaTest;
import org.springframework.boot.test.autoconfigure.orm.jpa.TestEntityManager;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import xyz.fz.weibo.entity.GroupEntity;

@DataJpaTest(
        properties = {
            "spring.test.database.replace=none",
            "spring.jpa.hibernate.ddl-auto=none",
            "spring.jpa.open-in-view=false",
            "spring.sql.init.mode=always"
        })
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class GroupRepositoryTest {

    private static final Path DATABASE = createDatabase();

    @Autowired private GroupRepository groupRepository;

    @Autowired private TestEntityManager entityManager;

    @Autowired private DataSource dataSource;

    @DynamicPropertySource
    static void databaseProperties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", () -> "jdbc:sqlite:" + DATABASE.toAbsolutePath());
        registry.add("spring.datasource.driver-class-name", () -> "org.sqlite.JDBC");
        registry.add(
                "spring.jpa.database-platform",
                () -> "org.hibernate.community.dialect.SQLiteDialect");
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
    void upserts_metadata_while_preserving_creation_time_and_message_cursors() {
        groupRepository.upsertMetadata(group(1, "旧群名", 10, 20, 100, 100));

        groupRepository.upsertMetadata(
                new GroupEntity(1L, "新群名", "新头像", 20, 200, 19, "[3,4]", "新简介", 4, 0, 0, 999, 300));
        entityManager.flush();
        entityManager.clear();

        GroupEntity group = groupRepository.findById(1L).orElseThrow();
        assertThat(group.getName()).isEqualTo("新群名");
        assertThat(group.getAvatar()).isEqualTo("新头像");
        assertThat(group.getMemberCount()).isEqualTo(20);
        assertThat(group.getMaxMember()).isEqualTo(200);
        assertThat(group.getOwnerId()).isEqualTo(19);
        assertThat(group.getAdminsJson()).isEqualTo("[3,4]");
        assertThat(group.getSummary()).isEqualTo("新简介");
        assertThat(group.getGroupType()).isEqualTo(4);
        assertThat(group.getMinMid()).isEqualTo(10);
        assertThat(group.getMaxMid()).isEqualTo(20);
        assertThat(group.getCreatedAt()).isEqualTo(100);
        assertThat(group.getUpdatedAt()).isEqualTo(300);
        assertThat(group.isAutoCapture()).isFalse();
    }

    @Test
    void updates_auto_capture_and_preserves_it_across_metadata_upserts() {
        groupRepository.upsertMetadata(group(11, "开启群", 0, 0, 100, 100));
        assertThat(groupRepository.updateAutoCapture(11, 1)).isEqualTo(1);
        assertThat(groupRepository.updateAutoCapture(999, 1)).isZero();

        groupRepository.upsertMetadata(group(11, "改名群", 0, 0, 200, 300));
        groupRepository.upsertMetadata(group(12, "新群", 0, 0, 200, 300));
        entityManager.flush();
        entityManager.clear();

        GroupEntity existing = groupRepository.findById(11L).orElseThrow();
        GroupEntity added = groupRepository.findById(12L).orElseThrow();
        assertThat(existing.getName()).isEqualTo("改名群");
        assertThat(existing.isAutoCapture()).isTrue();
        assertThat(added.isAutoCapture()).isFalse();
    }

    @Test
    void finds_only_enabled_auto_capture_gids_in_stable_order() {
        groupRepository.upsertMetadata(group(21, "群 21", 0, 0, 100, 100));
        groupRepository.upsertMetadata(group(22, "群 22", 0, 0, 100, 300));
        groupRepository.upsertMetadata(group(23, "群 23", 0, 0, 100, 200));
        groupRepository.updateAutoCapture(21, 1);
        groupRepository.updateAutoCapture(22, 1);
        entityManager.flush();
        entityManager.clear();

        assertThat(groupRepository.findAutoCaptureGids()).containsExactly(22L, 21L);

        groupRepository.updateAutoCapture(22, 0);
        entityManager.flush();
        entityManager.clear();

        assertThat(groupRepository.findAutoCaptureGids()).containsExactly(21L);
    }

    @Test
    void creates_gid_only_placeholder_and_returns_stable_order() {
        groupRepository.ensurePlaceholderExists(2, 150);
        groupRepository.upsertMetadata(group(1, "第一群", 0, 0, 100, 300));
        groupRepository.upsertMetadata(group(3, "第三群", 0, 0, 100, 300));
        entityManager.flush();
        entityManager.clear();

        GroupEntity persistedPlaceholder = groupRepository.findById(2L).orElseThrow();
        assertThat(persistedPlaceholder.getGid()).isEqualTo(2);
        assertThat(persistedPlaceholder.getName()).isEmpty();
        assertThat(persistedPlaceholder.getAdminsJson()).isEqualTo("[]");
        assertThat(persistedPlaceholder.getCreatedAt()).isEqualTo(150);
        assertThat(groupRepository.findAllOrdered())
                .extracting(GroupEntity::getGid)
                .containsExactly(3L, 1L, 2L);
    }

    @Test
    void find_min_mid_returns_the_local_boundary_for_backfill_start() {
        groupRepository.upsertMetadata(group(1, "群", 30, 70, 100, 100));
        entityManager.flush();
        entityManager.clear();

        assertThat(groupRepository.findMinMid(1)).isEqualTo(30);
        assertThat(groupRepository.findMinMid(999)).isZero();
    }

    private GroupEntity group(
            long gid, String name, long minMid, long maxMid, long createdAt, long updatedAt) {
        return new GroupEntity(
                gid,
                name,
                "avatar-" + name,
                10,
                100,
                9,
                "[1,2]",
                "简介-" + name,
                3,
                minMid,
                maxMid,
                createdAt,
                updatedAt);
    }

    private static Path createDatabase() {
        try {
            return Files.createTempFile("group-repository-", ".db");
        } catch (Exception e) {
            throw new IllegalStateException("Failed to create SQLite test database", e);
        }
    }
}
