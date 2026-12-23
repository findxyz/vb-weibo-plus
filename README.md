# vb-weibo-plus

本机单用户微博客户端。扫码登录后，服务在后台把群聊消息和博主微博增量同步到本地 SQLite，并提供两个网页：

- **本地微博**：添加博主；按日历定位微博，滚动到底部继续加载更早日期；按时间范围同步历史微博。对可见微博可按需查询最新的已赞状态、点赞数和评论数，原地展开热门评论与楼中楼，并用当前账号为微博、一级评论和楼中楼点赞或取消点赞。
- **微博群聊**：查看群聊消息，按群开关后台自动同步；支持纯色 Windows XP 窗格多层引用、管理员高亮、互动表态与快捷引用回复，以及微博转发图文／多视频混排原地预览；支持发送文字、图片和视频，检索历史聊天记录；可选接入 OpenAI 兼容模型做 AI 群聊分析，或接入本地 ACP 智能体做多轮群聊问答。

两页左下角都有版本检测：构建时注入版本号，启动后只读查询 GitHub 最新 Release（断网或受限时静默跳过）；有新版本时亮起提示点，并按当前后端提供对应压缩包的下载直链。

图片和视频由本地服务代理，浏览器可直接查看，无需登录微博网页版。

## 页面预览

### 微博群聊

![微博群聊主界面](raws/chat.png)

![微博群聊 AI 分析](raws/chat-analysis.png)

### 本地微博

![本地微博](raws/post.png)

## 系统架构

| 目录 | 内容 |
|------|------|
| `frontend/` | React 前端 |
| `backend/java/` | Java 后端（Spring Boot） |
| `backend/rust/` | Rust 后端 |

两个后端提供相同的前端入口，运行时任选其一。前端通过 HTTP／SSE 访问后端（默认 `:18080`）。后端负责：

- 调用微博 API，维持群聊 WebSocket；
- 读写本地 SQLite；
- 代理图片和视频；
- 可选的 AI 分析、ACP 群聊问答；
- 只读的 GitHub Release 版本检测。

ffmpeg 用于 HEIC 图片转码，以及发送视频时抽取封面；ffprobe 用于探测视频属性。

### 整体分层

下图以 Java 实现为例。

```mermaid
graph TB
    subgraph Browser["浏览器（React 静态页面）"]
        ChatUI["chat 页<br/>群聊 · 发送 · AI 分析 · 群聊问答 · 更新提醒"]
        PostUI["post 页<br/>微博 · 日历 · 博主 · 评论点赞 · 更新提醒"]
    end

    subgraph Backend["Spring Boot :18080"]
        Controller["Controller<br/>9 个 REST 控制器"]
        Service["Service<br/>chat · post · analysis · qa · release"]
        API["API 适配层<br/>11 个微博接口封装"]
        Push["GroupPushApi<br/>Bayeux WebSocket"]
        Client["Client<br/>WeiboHttpClient · WeiboCookieRefresher<br/>AiClient · AcpAgentClient"]
        Repo["Repository<br/>8 个 JPA Repository"]
        SyncTask["SyncTask<br/>启动任务 + 定时任务"]
    end

    subgraph Storage["本地存储"]
        SQLite[("weibo.db<br/>SQLite · 9 张表 · WAL")]
        CookieFile[".weibo_cookie.txt<br/>登录态"]
    end

    subgraph External["外部服务与本地进程"]
        Weibo["微博 Web / API / 图床"]
        GitHub["GitHub Releases（可选）"]
        AiAPI["OpenAI 兼容 API（可选）"]
        AcpCli["ACP 智能体 CLI（可选）<br/>stdio JSON-RPC 2.0"]
        FFmpeg["ffmpeg / ffprobe（可选）"]
        Playwright["Playwright Chromium<br/>扫码登录"]
    end

    ChatUI -->|HTTP / SSE| Controller
    PostUI -->|HTTP| Controller
    Controller --> Service
    Service --> API
    Service --> Client
    Service --> Repo
    Service --> FFmpeg
    Service -->|开启 / 关闭| Push
    Service -->|只读检查| GitHub
    SyncTask -->|定时同步 / 维持连接| Service
    SyncTask -->|定时续期| Client
    Push -->|推送事件| SyncTask
    Push -->|WebSocket + Credential| Weibo
    API --> Client
    API --> Playwright
    Client -->|HTTP + Cookie / SSO 沙箱续期| Weibo
    Client -->|SSE / 同步| AiAPI
    Client -->|隐藏进程| AcpCli
    AcpCli -.->|只读查询 /chat/messages/brief| Controller
    Repo --> SQLite
    Playwright -.->|写入| CookieFile
    Client -.->|续期原子回写| CookieFile
    CookieFile -.->|启动时恢复| Client
```

### 后台同步

以 Java 实现为准：

| 任务 | 触发方式 | 范围 |
|------|----------|------|
| 群列表同步 | 启动时一次 | 全部群 |
| 群消息增量同步 | 每 `weibo.chat.sync-group-fixed-delay`（默认 1 分钟），以及收到对应群的 WebSocket 推送时 | 开启自动同步的群 |
| 群聊 WebSocket | 每 1 分钟检查，按需开启或维持连接 | 当前账号 |
| 博主微博增量同步 | 每 10 分钟 | 全部已添加博主 |
| Credential 自动续期 | 每 `weibo.cookie.refresh-fixed-delay`（默认 30 分钟），以及请求遇 401／302 失效时自动触发 SSO 救活 | 当前账号 |

## 后端

默认端口 `18080`。从仓库启动时，两个后端都使用仓库根目录的 `weibo.db` 和 `.weibo_cookie.txt`；Windows x64 发布包则使用解压目录中的文件。切换后端前，先停止当前进程。

HEIC 预览需要 ffmpeg，发送视频需要 ffmpeg 和 ffprobe。接口调用示例见 [raws/](raws/)。

### Java

编译目标为 Java 21。Maven 构建和发布包的启动脚本都要求 JDK 21 或更高版本（补丁版本不限）。

> [!WARNING]
> **Java4Shell 安全更新（CVE-2026-114938）**
>
> 启动 Java 后端前，请使用已修复的 JDK。Oracle JDK 21 请升级到 `21.0.13.1+4` 或更新版本，其他发行版以各自的安全公告为准。[OpenJDK 公告](https://openjdk.org/groups/vulnerability/advisories/2026-11-17) · [Oracle JDK 21 发布说明](https://www.oracle.com/java/technologies/javase/21all-relnotes.html#R21_0_13_1)
>
> 暂时无法升级时，可禁用 Base64 硬件加速路径（[漏洞披露方的缓解说明](https://calif.io/java4shell)）：
>
> - 发布包：把 `run.bat` 中的 `java -jar` 改为 `java -XX:-UseBASE64Intrinsics -jar`。
> - 源码启动：在 `backend/java/` 执行：
>
> ```powershell
> .\mvnw.cmd spring-boot:run "-Dspring-boot.run.jvmArguments=-XX:-UseBASE64Intrinsics"
> ```

**从源码运行**（在仓库根目录执行）

```powershell
cd backend/java
.\mvnw.cmd spring-boot:run
```

**测试与打包**（在 `backend/java/` 执行）

- `.\mvnw.cmd -Pquick test`：快速检查后端。
- `.\mvnw.cmd clean package`：生成 `target/weibo-plus-java.7z`，解压后双击 `run.bat` 启动。

版本号取自当前 `HEAD` 上的 `weibo-plus-*` Git tag，可用 `-Dweibo.app.version` 或环境变量 `WEIBO_APP_VERSION` 覆盖；没有 tag 时记为开发版。

#### 群聊问答（Group QA）

后端通过本地 ACP（Agent Client Protocol）智能体实现多轮群聊问答，支持持久化会话、SSE 流式输出、智能体通过终端反向查询本地消息，以及中途取消。下面以 Java 实现为例，Rust 后端的对应实现位于 `backend/rust/src/qa/`。

**组件依赖**

```mermaid
flowchart LR
    subgraph Controller["controller"]
        Ctrl["GroupQaController"]
        Sse["GroupQaSseAdapter<br/>SseEmitter · 超时取消"]
    end

    subgraph ServiceQa["service.qa"]
        AgentSvc["GroupQaAgentService<br/>智能体增删改 · 探活 · 回收"]
        QaSvc["GroupQaService<br/>会话 · 轮次 · 调度 · 停止"]
        Prompt["GroupQaPromptBuilder<br/>拼装 Prompt"]
        Sink["GroupQaStreamSink<br/>事件流接口"]
    end

    subgraph ClientSeam["client 公开接口"]
        QaClient["QaAgentClient"]
        Token["QaCancelToken"]
    end

    subgraph ClientInternal["client 内部实现（包私有）"]
        AcpClient["AcpAgentClient<br/>常驻连接池 · 空闲回收"]
        Conn["AcpConnection<br/>会话与轮次状态机"]
        Rpc["JsonRpcStdioTransport<br/>JSON-RPC 2.0 收发"]
        Proto["AcpProtocol<br/>协议解析"]
        Term["AcpTerminalManager<br/>终端命令托管"]
        Starter["HiddenProcessStarter"]
        Launcher["HiddenProcessLauncher<br/>+ Win32Native"]
    end

    subgraph Persistence["本地数据"]
        Repo["GroupQa*Repository<br/>GroupRepository"]
        SQLite[("weibo.db")]
        BriefApi["GET /chat/messages/brief"]
    end

    Ctrl --> AgentSvc
    Ctrl --> QaSvc
    Ctrl --> Sse
    Sse -.实现.-> Sink
    QaSvc --> AgentSvc
    QaSvc --> Prompt
    QaSvc --> Sink
    QaSvc --> QaClient
    QaSvc --> Token
    QaSvc --> Repo
    AgentSvc --> QaClient
    AgentSvc --> Repo
    Repo --> SQLite

    QaClient -.实现.-> AcpClient
    AcpClient --> Conn
    AcpClient --> Starter
    Conn --> Rpc
    Conn --> Proto
    Conn --> Term
    Rpc --> Proto
    Term --> Starter
    Starter -.实现.-> Launcher
    Term -.子进程查询.-> BriefApi
```

**流式问答与取消**

```mermaid
sequenceDiagram
    participant UI as 浏览器
    participant Ctrl as GroupQaController
    participant Sse as GroupQaSseAdapter
    participant Svc as GroupQaService
    participant Conn as AcpConnection
    participant Term as AcpTerminalManager
    participant Agent as ACP 智能体

    UI->>Ctrl: POST /chat/qa/stream
    Ctrl->>Svc: ask(...)
    Svc->>Svc: 拼装 Prompt、登记运行、落库 RUNNING、提交虚拟线程
    Svc-->>Ctrl: cancelHandle
    Ctrl->>Sse: bindTimeout(cancelHandle)
    Ctrl-->>UI: 立即返回 SSE 流

    Note over Svc,Agent: 以下在虚拟线程中异步执行
    Svc->>Sse: emit(session)
    Svc->>Conn: runTurn(...)
    Conn->>Agent: session/load 或 session/new，设置 model / effort
    Conn->>Agent: session/prompt

    loop 智能体思考与查数
        Agent->>Conn: session/request_permission
        Conn-->>Agent: 自动允许（已取消则返回 cancelled）
        Agent->>Conn: terminal/create、output、wait_for_exit、kill、release
        Conn->>Term: 隐藏执行命令（curl 查询 /chat/messages/brief）
        Conn-->>Agent: 返回命令输出
        Agent-)Conn: tool_call / agent_message_chunk 通知
        Conn-->>Svc: onToolCall / onDelta
        Svc->>Sse: emit(stage: reading) / emit(delta)
    end

    alt 正常完成
        Agent-->>Conn: session/prompt 响应
        Conn-->>Svc: QaAgentResult
        Svc->>Sse: 落库 DONE，emit(done)
    else 用户停止（POST /chat/qa/stop）或 SSE 超时（cancelHandle）
        Svc->>Conn: cancelToken.cancel()
        Conn->>Term: releaseSession
        Conn-)Agent: session/cancel
        Svc->>Sse: 落库 STOPPED，emit(stopped)
    else 执行出错
        Conn-->>Svc: 抛出异常
        Svc->>Sse: 落库 FAILED，emit(error)
    end
    Svc->>Sse: 清理运行登记，complete()
```

### Rust

**从源码运行**（在仓库根目录执行）

```powershell
npm.cmd --prefix frontend ci
npm.cmd --prefix frontend run build
cargo run --locked --manifest-path backend/rust/Cargo.toml
```

测试命令：`cargo test --locked --manifest-path backend/rust/Cargo.toml`。扫码登录需要 Chrome、Edge 或 Chromium，可用 `WEIBO_CHROMIUM_PATH` 指定浏览器路径。

**打包 Windows x64 桌面版**

先把以下工具加入 `PATH`：Rust `x86_64-pc-windows-msvc` 工具链、Visual Studio C++ 构建工具、Node.js ≥ 22.12、npm ≥ 10、支持写入 7z 的 `tar.exe`。然后在仓库根目录运行：

```powershell
& .\backend\rust\release\build.ps1
```

把 `backend/rust/target/weibo-plus-rust.7z` 完整解压到可写目录，双击 `weibo-plus.exe` 启动。运行需要 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。版本号同样取自 `HEAD` 上的 `weibo-plus-*` Git tag，或环境变量 `WEIBO_APP_VERSION`。

## 前端

要求 Node.js 22.12.0 及以上、npm 10 及以上。先启动任一后端，再在另一个终端从仓库根目录运行：

```bash
cd frontend
npm ci
npm run dev
```

访问 `http://127.0.0.1:5173/post/index.html` 或 `http://127.0.0.1:5173/chat/index.html`。后端不在默认端口时，设置 `API_PROXY_TARGET`。

类型检查、构建与浏览器测试：

```bash
npm run typecheck
npm run build
npx playwright install chromium
npm test
```

构建输出到 `frontend/dist/`。测试默认使用 Playwright 自带的 Chromium；已安装 Chrome 时，可设置 `PREVIEW_BROWSER_CHANNEL=chrome` 复用。

## 配置说明

### Rust

编辑 EXE 同目录的 `weibo-plus.properties`：去掉配置项前的 `#` 并修改取值（例如 `server.port=18081`），以 UTF-8 保存后重启。相对路径以配置文件所在目录为基准。优先级从高到低：命令行、环境变量、配置文件、默认值。可用配置项见[配置模板](backend/rust/release/weibo-plus.properties)。

### Java

主要配置位于 `backend/java/src/main/resources/application.yml`，部分配置项支持环境变量覆盖：

| 配置项 | 环境变量 | 默认值 |
|--------|----------|--------|
| `server.address` | `SERVER_ADDRESS` | `127.0.0.1` |
| `server.port` | - | `18080` |
| `weibo.cookie-file` | - | `.weibo_cookie.txt` |
| `weibo.cookie.refresh-fixed-delay` | - | `30m` |
| `weibo.qr-timeout-seconds` | - | `300` |
| `weibo.database-path` | `WEIBO_DATABASE_PATH` | `weibo.db` |
| `weibo.chat.sync-group-fixed-delay` | `WEIBO_SYNC_GROUP_FIXED_DELAY` | `1m` |
| `weibo.media.ffmpeg-path` | `WEIBO_FFMPEG_PATH` | `ffmpeg` |
| `weibo.ai.base-url` | `WEIBO_AI_BASE_URL` | 空 |
| `weibo.ai.api-key` | `WEIBO_AI_API_KEY` | 空 |
| `weibo.ai.model` | `WEIBO_AI_MODEL` | `deepseek-v4-flash` |
| `weibo.ai.timeout-seconds` | `WEIBO_AI_TIMEOUT` | `120` |
| `weibo.ai.system-prompt` | `WEIBO_AI_SYSTEM_PROMPT` | `请用中文回复分析结果。` |
| `weibo.qa.timeout-seconds` | `WEIBO_QA_TIMEOUT` | `1800` |
| `weibo.qa.idle-timeout-seconds` | `WEIBO_QA_IDLE_TIMEOUT` | `900` |
| `spring.servlet.multipart.max-file-size` | - | `20MB` |
| `spring.servlet.multipart.max-request-size` | - | `21MB` |

OpenAPI 文档与 Swagger UI 默认关闭，启用 `dev` profile 后可通过 `/swagger-ui.html` 访问。
