# 群消息按群开关自动采集，推送仅触发增量补拉

**决策**

群消息的后台自动采集（Background Capture）按群显式开关，而非默认全群同步；同时引入微博官方网页端 Bayeux WebSocket 推送以降低延迟，但推送载荷绝不直接写入本地消息库：

- **按群开关**：开启自动采集的群持久化在 `groups_sync` 表中，前端通过 `POST /chat/groups/autoCapture` 切换，默认不开启。
- **推送仅作触发器**：后端维持 `wss://web.im.weibo.com/im` 连接（仅在 `query_primary_info.json` 的 `websocket_gray` 为真时启用）；收到 `type == "groupchat"` 推送后，仅检查目标 `gid` 是否开启了自动采集，开启则触发一次 `saveIncremental(gid)` 从 `query_messages.json` 拉取入库。
- **定时轮询兜底**：无论 WebSocket 是否在线，后台仍按 `weibo.chat.sync-group-fixed-delay`（默认 1 分钟）定时对所有开启自动采集的群执行 `saveIncremental`。

**理由与权衡**

- **保持单一权威数据源**：WebSocket 推送帧字段不完整，且不能保证与 `query_messages.json` 结构一致；仅把推送当作“有新消息”的信号、统一经 `query_messages.json` 入库，可维持 Captured Content 字段完整与格式一致（与 ADR-0002 原则相同）。
- **控制存储与限流风险**：用户账号通常加入大量低价值群，按群开关可避免无关群占满 SQLite 或触发微博 429 限流。
- **定时兜底防漏消息**：WebSocket 可能因网络抖动、灰度开关关闭或超过 200 秒无帧重连而漏推，定时拉取保证最终一致。

**边界与注意事项**

- 关闭某个群的自动采集只停止后续后台同步，不删除本地已采集的历史消息。
- 微博 `wss://web.im.weibo.com/im` 的 TLS 握手缺失中间证书 `GeoTrust G2 TLS CN RSA4096 SHA256 2022 CA1`：Rust 后端在 Windows 下通过 `native-tls` 可由系统补全证书链；Java 后端（JDK 21）因无法默认通过 PKIX 校验，目前仅对群聊 WebSocket 的 `HttpClient` 关闭了服务端证书校验（其余 HTTP 客户端保持正常校验），该连接携带登录 Credential，存在中间人风险，后续可改为内置该中间证书做定向校验。
