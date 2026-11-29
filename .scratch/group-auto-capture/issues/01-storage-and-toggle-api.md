# 01: 群自动捕获存储升级与双后端切换接口

**What to build:** 为 Java 与 Rust 两个后端建立群级 **Background Capture** 开关的持久化基础与共享 HTTP 契约。老版本 SQLite 数据库在任一后端启动时自动无痛补齐 `groups.auto_capture` 字段（默认关闭）；群列表刷新时保留已设置的开启状态；`GET /chat/groups` 返回每条群的 `autoCapture` 布尔状态，新增 `POST /chat/groups/autoCapture`（表单参数 `gid` 与 `enabled`）持久化切换结果并在目标群不存在时返回 `404`；同步更新共享 OpenAPI 契约，并覆盖老库升级与 Java ↔ Rust 双向数据读写兼容测试。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Java 与 Rust 建表脚本的 `groups` 表均包含 `auto_capture INT NOT NULL DEFAULT 0` 列；两端启动初始化均通过 `PRAGMA table_info(groups)` 幂等为缺少该列的老 SQLite 数据库自动补列。
- [ ] Java 与 Rust 在执行群列表同步刷新群元数据时，新群默认 `auto_capture = 0`，已有群的 `auto_capture` 值不被覆盖。
- [ ] Java 与 Rust 的 `GET /chat/groups` 响应均包含 `autoCapture` 布尔字段。
- [ ] Java 与 Rust 均实现 `POST /chat/groups/autoCapture`（接收 `gid` 与 `enabled`），对已存在的群持久化更新并返回包含 `gid` 与 `autoCapture` 的 JSON，对本地不存在的 `gid` 返回 `404`。
- [ ] 共享 OpenAPI 契约已更新，Java 的路由命名规范测试、OpenAPI 契约测试与 Rust 的 OpenAPI 路由一致性测试全部通过。
- [ ] 自动化测试覆盖老库无 `auto_capture` 列自动升级，以及在隔离临时 SQLite 上 Java 写入 / Rust 读取与 Rust 写入 / Java 读取的双向兼容验证。
