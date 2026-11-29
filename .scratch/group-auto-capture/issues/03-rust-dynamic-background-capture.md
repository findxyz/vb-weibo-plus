# 03: Rust 后端动态 Background Capture 与旧配置退场

**What to build:** 让 Rust 后端的群级 **Background Capture** 完全由 SQLite 中的开启状态动态驱动，并清理旧静态配置。启动时始终拉起后台调度与 WebSocket 协调任务，不再因启动期开启名单为空而永久跳过后台循环；定时捕获与推送接收动态过滤当前开启的群；通过切换接口开启某群时立刻唤醒协调器建连 WebSocket 并异步触发一次增量捕获，关闭最后一个开启群时立即断开 WebSocket，未登录或上游拉取失败不回滚已持久化的开关。移除 `weibo.chat.auto-sync-gids` 业务读取与硬编码默认值，显式忽略老配置文件中的该旧键并打印弃用提示而不阻塞启动，同步清理发布包配置模板与说明文档。

**Blocked by:** 01: 群自动捕获存储升级与双后端切换接口

**Status:** ready-for-agent

- [ ] Rust 后端启动时始终运行群级 **Background Capture** 后台协调器；当无开启群时保持空闲且不建立 WebSocket 连接，当存在开启群时按周期与推送动态捕获开启中的群。
- [ ] 通过 `POST /chat/groups/autoCapture` 开启某群时，立刻异步触发一次该群的增量捕获并确保 WebSocket 在线；关闭某群时立即从待拉取与推送处理中排除，关闭最后一个开启群时主动断开当前 WebSocket 连接，已落库的 **Captured Content** 保持不变。
- [ ] 当 **Credential** 失效或首次异步拉取失败时，开关仍成功持久化且不回滚，待重新登录后自动按库内开启名单继续捕获。
- [ ] 移除 `weibo.chat.auto-sync-gids`（及 `WEIBO_AUTO_SYNC_GIDS`）业务读取与硬编码默认群号；配置解析器显式忽略老 `weibo-plus.properties` 中残留的 `weibo.chat.auto-sync-gids` 并输出弃用提示日志而不报错退出；清理 Rust 发布模板与项目文档中的旧配置项。
- [ ] Rust 异步集成测试通过本地模拟 HTTP 与 WebSocket 上游覆盖启动空名单后动态开启建连与拉取、推送动态过滤、全关断开连接以及旧配置文件兼容启动，全量 Rust 测试与检查通过。
