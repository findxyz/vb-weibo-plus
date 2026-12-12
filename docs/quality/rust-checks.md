# Rust 质量门禁

在 `backend/rust/` 运行以下命令。已用 Rust 1.100.0 验证，需安装 `rustfmt`、Clippy 和 `cargo-deny`。

```sh
cargo fmt --all -- --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
cargo deny --locked --all-features check advisories
```

## `cargo test` 包含的检查

| 检查 | 规则 |
|------|------|
| 底层模块边界 | `config`、`credential`、`db`、`shanghai`、`chat::store`、`qa::store` 禁止引用 Web 路由、HTTP 客户端和 WebSocket 客户端（允许用 `reqwest::Url` 解析 URL） |
| 功能模块分层 | `weibo`、`static_files`、`openapi`、`analysis`、`login`、`post`、`chat`、`qa` 之间按单向分层隔离 |
| 源码零注释 | `src/` 下的生产源码与 Java 后端一致，不允许保留注释 |
| OpenAPI 一致性 | `/post/*` 与 `/chat/*` 路由须与 [backend/openapi.json](../../backend/openapi.json) 双向对齐 |

边界与零注释规则见 `tests/architecture.rs`，OpenAPI 对齐见 `tests/openapi.rs`。模块可见性仍由编译器检查；依赖扫描读取 Cargo 依赖图与锁文件。

## 桌面版检查

在 Windows 本地检查桌面版时，先在 `frontend/` 执行 `npm ci` 和 `npm run build`，再给 Clippy 和测试命令加上 `--all-features`，以覆盖桌面与内嵌前端代码。

## 构建配置

- 开发和测试构建默认关闭调试符号与增量编译，以减少 `target/debug` 的磁盘占用；需要调试符号时，在当前终端设置 `CARGO_PROFILE_DEV_DEBUG=1`。
- 桌面发布使用固定的 MSVC 工具链，静态链接 WebView2Loader，并有助于复用已有构建产物。
