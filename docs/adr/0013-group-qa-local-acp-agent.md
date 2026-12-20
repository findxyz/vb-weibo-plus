# 群聊问答采用本地 ACP 智能体与只读 MCP 按需查数

**决策**

多轮群聊问答（Group QA）不自建向量检索或把全量群消息拼进 Prompt，而是通过 ACP（Agent Client Protocol，stdio JSON-RPC 2.0）对接用户本机安装的智能体 CLI，并通过内置的只读环回 MCP 服务隔离查数能力与宿主权限：

- **常驻连接与空闲回收**：后端为配置好的 QA Agent 维护常驻子进程连接池，按 `weibo.qa.idle-timeout-seconds`（默认 900 秒）自动回收空闲连接，并在 Windows 下通过无弹窗进程启动器（Java `HiddenProcessLauncher`／`Win32Native`，Rust `qa::hidden_process`）隐藏控制台窗口。
- **只读 MCP 按需查数与群聊隔离**：后端随服务启动在 `127.0.0.1:0` 上运行内置只读 MCP 服务（路径 `/mcp/{token}`），为每个本地会话签发绑定单个不可变 `gid` 的随机令牌，且仅暴露 1 个只读工具 `query_group_messages`（`readOnlyHint: true`，强制使用服务端绑定的 `gid`，返回结果附带不可信数据提示 `untrustedDataNotice`）。
- **ACP 传输兼容**：在 `initialize` 阶段协商智能体能力；当 `agentCapabilities.mcpCapabilities.http == true` 时通过 `McpServerHttp` 挂载，否则降级为 ACP v1 强制支持的 `McpServerStdio`（经本进程 `--qa-mcp-stdio <loopback_url>` 轻量桥接进程转发至上述环回端点）。
- **无终端能力与默认拒绝权限策略**：客户端在 `initialize` 声明空的 `clientCapabilities: {}`（不暴露 `terminal/*` 与文件系统读写能力），所有 `terminal/*` 反向 RPC 直接返回 `-32601`；`session/request_permission` 实行默认拒绝（优先选择 `reject_once`／`reject_always`，否则 `cancelled`），仅当工具调用严格匹配只读 `query_group_messages` 且参数键合法时才批准 `allow_once`。
- **流式输出与中断**：问答通过 `POST /chat/qa/stream` 以 SSE 推送阶段状态与增量文本；用户调用 `POST /chat/qa/stop` 或 SSE 超时时，后端立即取消当前轮次并向智能体发送 `session/cancel`。
- **本地持久化**：QA Agent 配置、QA Session（含外部会话延续 ID `externalSessionId`）及 QA Turn 状态（`RUNNING`／`DONE`／`STOPPED`／`FAILED`）落库至 `group_qa_agents`、`group_qa_sessions`、`group_qa_turns`；服务重启时自动把遗留的 `RUNNING` 轮次标记为 `FAILED`。

**理由与权衡**

- 直接复用用户本机已有的智能体工具、模型与推理强度设置，无需在客户端内维护复杂的分块、嵌入模型和索引库；智能体可像查案一样多次翻页检索、核对上下文。
- 相比通过 ACP 终端调用 `curl` 查数并自动批准全部权限，内置只读 MCP 配合“无终端 + 默认拒绝权限 + 不可信数据提示”可防止群聊消息中的间接 Prompt Injection 诱导智能体执行本机任意命令、跨群读取聊天记录或调用本地写接口（如发送群消息、点赞、评论）。
- 代价是后端需维护一个极简环回 MCP 服务与 `--qa-mcp-stdio` 桥接入口；若部分非标准 ACP CLI 忽略 `session/request_permission` 或自带不受客户端控制的本地工具，其安全边界仍需结合 CLI 自身权限配置共同约束。

**边界**

- 群聊问答只查当前会话绑定 `gid` 的本地已采集消息，不触发任何微博远程接口请求，也不允许跨群查询。
- 原有 `GET /chat/messages/brief` 仍保留作为本地只读 API，但不再作为群聊问答的主查数路径。
- Java 与 Rust 后端实现相同协议、MCP 工具契约与持久化格式，可无缝切换。
