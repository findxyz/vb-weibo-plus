# vb-weibo-plus

本机单用户微博客户端。扫码登录后，服务会在后台将群聊消息和博主微博增量同步到本地 SQLite，并提供两个网页界面：

- **本地微博**：添加博主，按日历定位微博，滚动到底部连续加载更早日期的内容，支持按时间范围同步历史内容；支持对可见微博按需查询最新已赞状态、点赞数与评论数，原地展开热门评论与楼中楼回复，并使用当前微博账号对微博、一级评论及楼中楼进行点赞／取消点赞。
- **微博群聊**：查看群聊消息，按群开关后台自动增量同步，发送文字、图片和视频，可选接入 OpenAI 兼容模型进行 AI 分析，或接入本地 ACP 智能体进行多轮群聊问答。

两页左下角均内置轻量版本检测：构建期自动注入发布版本号，启动后只读查询 GitHub 最新 Release（断网或受限时静默降级），发现新版本时亮起提示点并按当前后端提供对应压缩包直链下载。图片和视频由本地服务代理，可直接在浏览器中查看，无需登录微博网页版。

## 页面预览

### 微博群聊

![微博群聊](raws/chat.png)

### 本地微博

![本地微博](raws/post.png)

## 系统架构

React 页面通过 HTTP／SSE 访问本地后端（默认 `:18080`）。后端负责微博 API、群聊 WebSocket、本地 SQLite、图片／视频代理、可选的 AI 分析、本地 ACP 群聊问答，以及只读的 GitHub Release 版本检测。ffmpeg 用于 HEIC 图片转换和视频发送。下图以 Java 实现为例。

React 工程位于 `frontend/`。Java 后端位于 `backend/java/`，Rust 后端位于 `backend/rust/`。两个后端提供相同的前端入口，运行时选择其中一个。

### 整体分层

```mermaid
graph TB
    subgraph Browser["浏览器前端（React 静态页面）"]
        ChatUI["chat/index.html + React<br/>群聊查看 · 发送消息 · AI 分析 · 群聊问答 · 更新提醒"]
        PostUI["post/index.html + React<br/>微博浏览 · 日历 · 博主管理 · 评论点赞 · 更新提醒"]
    end

    subgraph SpringBoot["Spring Boot :18080"]
        Controller["Controller 层<br/>9 个 REST 控制器（含 GroupQaController + SSE 适配器、WeiboReleaseController）"]
        Service["Service 层<br/>service.chat · service.post<br/>service.analysis · service.qa · service.release"]
        API["API 适配层<br/>11 个微博 HTTP 端点封装"]
        Push["GroupPushApi<br/>Bayeux WebSocket"]
        Client["Client 层<br/>WeiboHttpClient · AiClient<br/>AcpAgentClient · HiddenProcessLauncher"]
        Repo["Repository 层<br/>8 个 JPA Repository"]
        SyncTask["SyncTask<br/>CommandLineRunner + @Scheduled"]
    end

    subgraph Storage["本地存储"]
        SQLite[("SQLite weibo.db<br/>9 张表 · WAL 模式")]
        CookieFile[".weibo_cookie.txt<br/>登录态文件"]
    end

    subgraph External["外部服务与本地进程"]
        Weibo["微博 Web/API<br/>api.weibo.com · weibo.com/ajax · 图床 CDN"]
        GitHub["GitHub Releases API<br/>api.github.com · 版本检查 · 可选"]
        AiAPI["OpenAI 兼容 AI API<br/>可选"]
        AcpCli["本地 ACP 智能体 CLI<br/>stdio JSON-RPC 2.0 · 可选"]
        FFmpeg["ffmpeg / ffprobe<br/>HEIC 转码 · 视频封面 · 可选"]
        Playwright["Playwright Chromium<br/>扫码登录"]
    end

    ChatUI -->|HTTP / SSE| Controller
    PostUI -->|HTTP| Controller
    Controller --> Service
    Service --> API
    Service -->|开启 / 关闭| Push
    Service --> Client
    Service --> Repo
    Service -->|只读检查 / 静默降级| GitHub
    API --> Client
    Client -->|携带 Cookie 的 HTTP| Weibo
    Push -->|携带 Credential 的 WebSocket| Weibo
    Push -->|原始 data 的 Spring 事件| SyncTask
    Client -->|SSE / 同步| AiAPI
    Client -->|隐藏进程 / 终端托管| AcpCli
    AcpCli -.本地只读查数 /chat/messages/brief.-> Controller
    API --> Playwright
    Service --> FFmpeg
    Repo --> SQLite
    SyncTask -->|定时拉取 / 维持连接| Service
    Playwright -.->|写入 Cookie| CookieFile
    CookieFile -.->|启动恢复| Client
```

### 本地归档与在线按需交互

```mermaid
flowchart LR
    subgraph LocalRead["本地归档读链路（离线可用）"]
        UI1["本地微博 / 微博群聊"] -->|按日浏览 · 全文搜索 · 翻页| Svc1["PostService / ChatService"]
        Svc1 --> DB[("SQLite weibo.db")]
    end

    subgraph OnlinePost["微博在线按需交互（不改写本地快照）"]
        UI2["可见微博卡片"] -->|查询点赞与评论数| LikeApi["GET /post/like"]
        UI2 -->|点击评论 / 展开楼中楼| CommentApi["GET /post/comments<br/>GET /post/commentReplies"]
        UI2 -->|点赞 / 取消点赞| WriteApi["POST /post/like<br/>POST /post/commentLike"]
        LikeApi --> WeiboAjax["微博 Ajax / 点赞接口"]
        CommentApi --> WeiboAjax
        WriteApi --> WeiboAjax
    end

    subgraph UpdateCheck["应用内版本检测（静默降级）"]
        UI3["侧边栏左下角版本按钮"] -->|启动 / 手动刷新| RelCtrl["GET /weibo/release/latest"]
        RelCtrl --> RelSvc["ReleaseService / release.rs<br/>对比构建注入版本 · 6 小时缓存"]
        RelSvc -->|5 秒超时| GhApi["GitHub Releases API"]
        RelSvc -.->|Java 匹配 java.7z · Rust 匹配 rust.7z| UI3
    end
```

## 后端

默认端口为 `18080`。从仓库启动时，两个后端都使用根目录的 `weibo.db` 和 `.weibo_cookie.txt`。Windows x64 发布包从解压目录读取数据文件。切换后端前先停止当前进程。

HEIC 预览需要 ffmpeg，视频发送还需要 ffprobe。HTTP 示例见 [raws/](raws/)。

### Java

编译目标为 Java 21。Maven 构建和 Windows 发布包启动脚本均要求 JDK 21 或更高版本，允许使用任意补丁版本。

> **Java4Shell 安全更新（CVE-2026-114938）**
>
> 启动 Java 后端前，请使用已修复的 JDK。使用 Oracle JDK 21 时，请升级到 `21.0.13.1+4` 或更新的安全版本。其他发行版请以各自的安全公告为准。[OpenJDK 公告](https://openjdk.org/groups/vulnerability/advisories/2026-11-17) · [Oracle JDK 21 发布说明](https://www.oracle.com/java/technologies/javase/21all-relnotes.html#R21_0_13_1)
>
> 暂时无法升级 HotSpot 时，可以禁用 Base64 硬件加速路径。使用发布包时，将 `run.bat` 中的 `java -jar` 改为 `java -XX:-UseBASE64Intrinsics -jar`。从源码启动时，在 `backend/java/` 执行下面的命令。[漏洞披露方的缓解说明](https://calif.io/java4shell)
>
> ```powershell
> .\mvnw.cmd spring-boot:run "-Dspring-boot.run.jvmArguments=-XX:-UseBASE64Intrinsics"
> ```

从仓库根目录执行：

```powershell
cd backend/java
.\mvnw.cmd spring-boot:run
```

在 `backend/java/` 运行 `.\mvnw.cmd -Pquick test` 可快速检查后端。运行 `.\mvnw.cmd clean package` 生成 `target/weibo-plus-java.7z`，解压后双击 `run.bat` 启动。构建时会自动读取当前 `HEAD` 上的 `weibo-plus-*` Git tag（也可用 `-Dweibo.app.version` 或环境变量 `WEIBO_APP_VERSION` 覆盖）注入版本号；未打 tag 时记为开发版。

#### 群聊问答（Group QA）架构

Java 后端通过本地 ACP（Agent Client Protocol）智能体实现多轮群聊问答，支持持久化会话、流式 SSE 输出、智能体反向终端查数与中途取消。

**关键组件依赖关系**

```mermaid
flowchart LR
    subgraph Controller["controller"]
        Ctrl["GroupQaController"]
        Sse["GroupQaSseAdapter（SseEmitter / 超时取消）"]
    end

    subgraph ServiceQa["service.qa"]
        AgentSvc["GroupQaAgentService（Agent CRUD / 探活 / 回收）"]
        QaSvc["GroupQaService（会话 / 轮次 / 虚拟线程调度 / 停止）"]
        Prompt["GroupQaPromptBuilder（Prompt 拼装）"]
        Sink["GroupQaStreamSink（事件流接口）"]
    end

    subgraph ClientSeam["client 公开接口"]
        QaClient["QaAgentClient"]
        Token["QaCancelToken"]
    end

    subgraph ClientInternal["client 内部实现（包私有，无环）"]
        AcpClient["AcpAgentClient（常驻连接池 / 空闲回收）"]
        Conn["AcpConnection（ACP 会话与轮次状态机）"]
        Rpc["JsonRpcStdioTransport（JSON-RPC 2.0 行收发）"]
        Proto["AcpProtocol（选项 / 文本 / 鉴权纯解析）"]
        Term["AcpTerminalManager（终端命令托管）"]
        Starter["HiddenProcessStarter"]
        Launcher["HiddenProcessLauncher + Win32Native"]
    end

    subgraph Persistence["本地数据"]
        Repo["GroupQa*Repository / GroupRepository"]
        SQLite[("SQLite weibo.db")]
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
    Conn --> Rpc
    Conn --> Proto
    Conn --> Term
    Rpc --> Proto
    AcpClient --> Starter
    Term --> Starter
    Starter -.实现.-> Launcher
    Term -.受控子进程查询.-> BriefApi
```

**流式问答与取消时序**

```mermaid
sequenceDiagram
    participant UI as 浏览器前端
    participant Ctrl as GroupQaController
    participant Sse as GroupQaSseAdapter
    participant Svc as GroupQaService
    participant Prompt as GroupQaPromptBuilder
    participant Conn as AcpConnection
    participant Rpc as JsonRpcStdioTransport
    participant Term as AcpTerminalManager

    UI->>Ctrl: POST /chat/qa/stream
    Ctrl->>Sse: 创建 SseEmitter 适配器
    Ctrl->>Svc: ask(gid, sessionId, agentId, question, sink)
    Svc->>Prompt: build(gid, groupName, question, externalSessionId)
    Svc->>Svc: 登记 activeRuns + 落库 RUNNING + 提交虚拟线程
    Svc-->>Ctrl: 返回 cancelHandle
    Ctrl->>Sse: bindTimeout(cancelHandle)
    Ctrl-->>UI: 立即返回 SseEmitter

    Note over Svc,Term: 虚拟线程异步执行本轮问答
    Svc->>Sse: emit(session)
    Svc->>Conn: runTurn(config, externalSessionId, prompt, listener, cancelToken)
    Conn->>Rpc: session/load 或 session/new + 设置 model / effort
    Conn->>Rpc: sendRequest("session/prompt")

    loop 智能体思考与查数
        Rpc-->>Conn: 反向请求 session/request_permission
        Conn-->>Rpc: 自动返回 allow（若已取消则返回 cancelled）
        Rpc-->>Conn: 反向请求 terminal/create / wait_for_exit / output / release
        Conn->>Term: 静默执行 curl 查 /chat/messages/brief 并返回输出
        Rpc-->>Conn: 通知 tool_call
        Conn-->>Svc: listener.onToolCall(...)
        Svc->>Sse: emit(stage: reading)
        Rpc-->>Conn: 通知 agent_message_chunk
        Conn-->>Svc: listener.onDelta(text)
        Svc->>Sse: emit(delta)
    end

    alt 正常完成
        Rpc-->>Conn: session/prompt 响应
        Conn-->>Svc: 返回 QaAgentResult
        Svc->>Svc: 落库 DONE + 清理 activeRuns
        Svc->>Sse: emit(done) + complete()
    else 用户停止或 SSE 超时
        UI->>Ctrl: POST /chat/qa/stop
        Ctrl->>Svc: stop(gid, sessionId)
        Svc->>Conn: cancelToken.cancel()
        Conn->>Term: releaseSession(sessionId)
        Conn->>Rpc: sendNotification("session/cancel")
        Svc->>Svc: 落库 STOPPED + 清理 activeRuns
        Svc->>Sse: emit(stopped) + complete()
    end
```

### Rust

**从源码运行**（在仓库根目录执行）

```powershell
npm.cmd --prefix frontend ci
npm.cmd --prefix frontend run build
cargo run --locked --manifest-path backend/rust/Cargo.toml
```

后端测试用 `cargo test --locked --manifest-path backend/rust/Cargo.toml`。扫码登录需要 Chrome、Edge 或 Chromium，可用 `WEIBO_CHROMIUM_PATH` 指定浏览器。

**打包 Windows x64 桌面版**

将 Rust `x86_64-pc-windows-msvc` 工具链、Visual Studio C++ 构建工具、Node.js ≥ 22.12、npm ≥ 10 和支持写入 7z 的 `tar.exe` 加入 `PATH`，然后在仓库根目录运行：

```powershell
& .\backend\rust\release\build.ps1
```

完整解压 `backend/rust/target/weibo-plus-rust.7z` 到可写目录，双击 `weibo-plus.exe`。运行需要 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。编译期同样会自动读取 `HEAD` 上的 `weibo-plus-*` Git tag（或环境变量 `WEIBO_APP_VERSION`）注入当前版本号。

## 前端

前端代码位于 `frontend`，要求 Node.js 22.12.0 或更高版本、npm 10 或更高版本。先启动一个后端，再从另一个终端的仓库根目录运行：

```bash
cd frontend
npm ci
npm run dev
```

访问 `http://127.0.0.1:5173/post/index.html` 或 `http://127.0.0.1:5173/chat/index.html`。若后端使用其他端口，设置 `API_PROXY_TARGET`。

类型检查、构建与浏览器测试：

```bash
npm run typecheck
npm run build
npx playwright install chromium
npm test
```

前端独立构建输出到 `frontend/dist/`。测试默认使用 Playwright 自带的 Chromium，若已安装 Chrome，可设置 `PREVIEW_BROWSER_CHANNEL=chrome` 复用。

## 配置说明

### Rust

编辑 EXE 同目录的 `weibo-plus.properties`，去掉配置项前的 `#`，例如 `server.port=18081`。以 UTF-8 保存后重启。相对路径以配置文件所在目录为基准。优先级从高到低为命令行、环境变量、配置文件、默认值。[配置模板](backend/rust/release/weibo-plus.properties)

### Java

主要配置位于 `backend/java/src/main/resources/application.yml`，部分配置支持环境变量覆盖：

| 配置项 | 环境变量 | 默认值 |
|--------|----------|--------|
| `server.port` | - | `18080` |
| `weibo.cookie-file` | - | `.weibo_cookie.txt` |
| `weibo.qr-timeout-seconds` | - | `300` |
| `weibo.database-path` | `WEIBO_DATABASE_PATH` | `weibo.db` |
| `weibo.chat.sync-group-fixed-delay` | `WEIBO_SYNC_GROUP_FIXED_DELAY` | `1m` |
| `weibo.media.ffmpeg-path` | `WEIBO_FFMPEG_PATH` | `ffmpeg` |
| `weibo.ai.base-url` | `WEIBO_AI_BASE_URL` | 空 |
| `weibo.ai.api-key` | `WEIBO_AI_API_KEY` | 空 |
| `weibo.ai.model` | `WEIBO_AI_MODEL` | `deepseek-v4-flash` |
| `weibo.ai.timeout-seconds` | `WEIBO_AI_TIMEOUT` | `120` |
| `weibo.ai.system-prompt` | `WEIBO_AI_SYSTEM_PROMPT` | `请用中文回复分析结果。` |
| `spring.servlet.multipart.max-file-size` | - | `20MB` |
| `spring.servlet.multipart.max-request-size` | - | `21MB` |
