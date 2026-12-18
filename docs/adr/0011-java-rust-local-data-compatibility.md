# Java 与 Rust 后端共用兼容的本地数据格式

**决策**

项目同时维护 Java（Spring Boot）与 Rust 两个完整后端。操作者任选其一运行；停止当前进程后可直接切换到另一个后端，无缝复用现有的 SQLite 数据库（`weibo.db`）和 Credential 文件（`.weibo_cookie.txt`）。

**兼容约束**

- 两个后端共享相同的 SQLite 表结构（9 张表）、字段编码、上海时区日期规则、标识符格式与 JSON 负载结构，以及相同的 Credential 文件格式：`.weibo_cookie.txt` 新版使用多域名 Cookie JSON 数组（`name`、`value`、`domain`、`path`、`expires`，支持纯 HTTP 沙箱自动续期），同时双向兼容旧版 `SUBP=...; ALF=...; SSOLoginState=...; SUB=...` 纯文本格式，对外业务请求仍仅发送 `.weibo.com` 域 Cookie。
- 保持一致的 Captured Content 写入不变量，并对 `/post/*` 与 `/chat/*` 路由双向对齐 `backend/openapi.json`。
- 自动化测试在隔离数据库与 Credential 下双向验证“Java 写／Rust 读”和“Rust 写／Java 读”。

**发布与使用边界**

- 两个后端各自独立打包发布，但内置同一套 React 前端产物：Java 提供 `weibo-plus-java.7z`（`run.bat` 启动），Rust 提供 Windows x64 桌面包 `weibo-plus-rust.7z`（`weibo-plus.exe` 启动，依赖 WebView2 Runtime）。
- 仅支持停止当前进程后再切换后端，不支持双后端并发读写同一 SQLite 文件。
