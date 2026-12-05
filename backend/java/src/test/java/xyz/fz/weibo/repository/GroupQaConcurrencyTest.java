package xyz.fz.weibo.repository;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.atomic.AtomicReference;
import javax.sql.DataSource;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.orm.jpa.DataJpaTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import xyz.fz.weibo.entity.GroupQaTurnEntity;
import xyz.fz.weibo.entity.MessageEntity;

@DataJpaTest(
        properties = {
            "spring.test.database.replace=none",
            "spring.jpa.hibernate.ddl-auto=none",
            "spring.jpa.open-in-view=false",
            "spring.sql.init.mode=always"
        })
@Transactional(propagation = Propagation.NOT_SUPPORTED)
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class GroupQaConcurrencyTest {

    private static final Path DATABASE = createDatabase();

    @Autowired private MessageRepository messageRepository;

    @Autowired private GroupRepository groupRepository;

    @Autowired private GroupQaSessionRepository sessionRepository;

    @Autowired private GroupQaTurnRepository turnRepository;

    @Autowired private DataSource dataSource;

    @DynamicPropertySource
    static void databaseProperties(DynamicPropertyRegistry registry) {
        registry.add(
                "spring.datasource.url",
                () ->
                        "jdbc:sqlite:"
                                + DATABASE.toAbsolutePath()
                                + "?busy_timeout=10000&journal_mode=WAL"
                                + "&transaction_mode=IMMEDIATE");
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
    void concurrent_qa_writes_and_message_sync_do_not_hit_sqlite_busy() throws Exception {
        groupRepository.ensurePlaceholderExists(1, 1_000);
        sessionRepository.insertSession(
                "sess-1", 1L, "并发测试", "agent-1", "acp", "neon", "low", "", 1_000L, 1_000L);
        GroupQaTurnEntity savedTurn =
                turnRepository.save(
                        new GroupQaTurnEntity(
                                "sess-1", "问题", "", "neon", "low", "RUNNING", 1_000L));

        CountDownLatch start = new CountDownLatch(1);
        AtomicReference<Throwable> syncFailure = new AtomicReference<>();
        AtomicReference<Throwable> qaFailure = new AtomicReference<>();

        Thread syncThread =
                new Thread(
                        () -> {
                            try {
                                start.await();
                                for (long mid = 1_000; mid < 1_080; mid++) {
                                    messageRepository.insertIfAbsent(message(mid));
                                }
                            } catch (Throwable t) {
                                syncFailure.set(t);
                            }
                        },
                        "sync-writer");

        Thread qaThread =
                new Thread(
                        () -> {
                            try {
                                start.await();
                                for (int i = 0; i < 40; i++) {
                                    sessionRepository.updateExternalSessionAndTouch(
                                            "sess-1", "ext-" + i, 2_000L + i);
                                    turnRepository.updateOutcome(
                                            savedTurn.getId(), "回答 " + i, "DONE");
                                }
                            } catch (Throwable t) {
                                qaFailure.set(t);
                            }
                        },
                        "qa-writer");

        syncThread.start();
        qaThread.start();
        start.countDown();
        syncThread.join(30_000);
        qaThread.join(30_000);

        assertThat(syncFailure.get()).as("消息同步写不应抛出 SQLITE_BUSY").isNull();
        assertThat(qaFailure.get()).as("问答落库不应抛出 SQLITE_BUSY").isNull();
    }

    private MessageEntity message(long mid) {
        return new MessageEntity(
                mid, 1, 321, "普通消息", 0, 9, "发送者", "", "内容", "", "", "", "[]", "[]", "", "{}", "[]",
                "", mid * 10, 500);
    }

    private static Path createDatabase() {
        try {
            return Files.createTempFile("group-qa-concurrency-", ".db");
        } catch (Exception e) {
            throw new IllegalStateException("创建 SQLite 测试库失败", e);
        }
    }
}
