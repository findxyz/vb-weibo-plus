# 群聊问答采用本地 ACP 智能体与终端按需查数

**决策**

多轮群聊问答（Group QA）不自建向量检索或把全量群消息拼进 Prompt，而是通过 ACP（Agent Client Protocol，stdio JSON-RPC 2.0）对接用户本机安装的智能体 CLI：

- **常驻连接与空闲回收**：后端为配置好的 QA Agent 维护常驻子进程连接池，按 `weibo.qa.idle-timeout-seconds`（默认 900 秒）自动回收空闲连接，并在 Windows 下通过无弹窗进程启动器（Java `HiddenProcessLauncher`／`Win32Native`，Rust `qa::hidden_process`）隐藏控制台窗口。
- **终端按需查数**：Prompt 向智能体提供本地只读精简接口 `GET /chat/messages/brief`（固定当前 `gid`，支持时间范围、发送者、关键词与分页），由智能体经 ACP `terminal/*` 反向调用 `curl` 按需翻查本地 SQLite 消息。
- **流式输出与中断**：问答通过 `POST /chat/qa/stream` 以 SSE 推送阶段状态与增量文本；用户调用 `POST /chat/qa/stop` 或 SSE 超时时，后端立即取消当前轮次、释放该会话派生出的子终端进程并向智能体发送 `session/cancel`。
- **本地持久化**：QA Agent 配置、QA Session（含外部会话延续 ID `externalSessionId`）及 QA Turn 状态（`RUNNING`／`DONE`／`STOPPED`／`FAILED`）落库至 `group_qa_agents`、`group_qa_sessions`、`group_qa_turns`；服务重启时自动把遗留的 `RUNNING` 轮次标记为 `FAILED`。

**理由与权衡**

- 直接复用用户本机已有的智能体工具、模型与推理强度设置，无需在客户端内维护复杂的分块、嵌入模型和索引库；智能体可像查案一样多次翻页检索、核对上下文。
- 相比单日 Analysis（直接把某日全部消息发给 OpenAI 兼容 API），按需查数不受单次上下文窗口限制，更适合跨日期、多轮追问。
- 代价是依赖本机安装兼容 ACP 的 CLI，且后端在问答执行期间会自动批准智能体的终端权限请求（轮次已取消时返回 `cancelled`）；安全边界依赖单用户本地运行前提（见 ADR-0001）以及查数接口的只读性质。

**边界**

- 群聊问答只查本地已采集消息，不触发任何微博远程接口请求。
- Java 与 Rust 后端实现相同协议与持久化格式，可无缝切换。
