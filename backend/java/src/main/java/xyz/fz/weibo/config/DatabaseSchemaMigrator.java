package xyz.fz.weibo.config;

import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import javax.sql.DataSource;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.InitializingBean;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.jdbc.init.DataSourceScriptDatabaseInitializer;
import org.springframework.stereotype.Component;

@Component
public class DatabaseSchemaMigrator implements InitializingBean {

    private static final Logger log = LoggerFactory.getLogger(DatabaseSchemaMigrator.class);
    private static final String TABLE_INFO_GROUPS_SQL = "PRAGMA table_info(groups)";
    private static final String ADD_AUTO_CAPTURE_SQL =
            "ALTER TABLE groups ADD COLUMN auto_capture INT NOT NULL DEFAULT 0";

    private final DataSource dataSource;
    private final ObjectProvider<DataSourceScriptDatabaseInitializer> schemaInitializer;

    public DatabaseSchemaMigrator(
            DataSource dataSource,
            ObjectProvider<DataSourceScriptDatabaseInitializer> schemaInitializer) {
        this.dataSource = dataSource;
        this.schemaInitializer = schemaInitializer;
    }

    @Override
    public void afterPropertiesSet() {
        schemaInitializer.ifAvailable(initializer -> {});
        migrate();
    }

    public void migrate() {
        try (Connection connection = dataSource.getConnection();
                Statement statement = connection.createStatement()) {
            boolean tableExists = false;
            boolean hasAutoCapture = false;
            try (ResultSet resultSet = statement.executeQuery(TABLE_INFO_GROUPS_SQL)) {
                while (resultSet.next()) {
                    tableExists = true;
                    if ("auto_capture".equalsIgnoreCase(resultSet.getString("name"))) {
                        hasAutoCapture = true;
                    }
                }
            }
            if (tableExists && !hasAutoCapture) {
                statement.execute(ADD_AUTO_CAPTURE_SQL);
                log.info("已为旧版 SQLite 数据库补齐 groups.auto_capture 列。");
            }
        } catch (SQLException e) {
            throw new IllegalStateException("执行 SQLite 结构升级失败。", e);
        }
    }
}
