# 发送群消息不直接写入本地消息库

**决策**

发送群消息（文本、图片或视频）时，不把刚发出的消息直接插入本地 SQLite，而是先调用微博 `send_message.json`；只有在微博返回成功后，才触发一次 `saveIncremental(gid)`，让新消息通过 `query_messages.json` 的标准拉取路径进入本地消息库。不做乐观落库，也不直接把发送响应写入表。

**理由与权衡**

- **保持单一写入来源**：本地 Captured Content 只能来自 `query_messages.json`，避免不同入口拼出格式不一致的数据。
- **发送响应字段不全**：`send_message.json` 只返回 `mid`、`time`、`gid` 等基础字段，缺少渲染所需的完整展示字段，直接写入会产生半残消息。
- **一次增量拉取即可覆盖**：`saveIncremental` 首轮拉取不带 `max_mid`，会取回最新一批消息，自然包含刚发出的那条。
- **省略 `clientid`**：发送文本时本来就不带 `annotations`；图片和视频发送在 `annotations` 中仅传 `{"webchat":1}`（视频附带 `video_pic_fid`），不强行伪造网页端动态 `clientid`。

**异常与回退**

- 若微博发送成功，但随后的增量拉取失败，接口返回 HTTP 409（`MessageSentButSyncFailedException`）：消息已发到微博，本地库会在下次定时同步或手动刷新时补齐，前端保留输入内容以便操作者判断。
- 改为直接写库需要用发送响应或额外查询去拼凑展示字段，会破坏“仅拉取写入”的不变量。
