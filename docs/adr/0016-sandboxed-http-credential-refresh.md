# 采用纯 HTTP 沙箱机制自动续期 Credential

**决策**

在保留无头扫码登录（见 ADR-0007）作为首次登录与兜底手段的基础上，Java 与 Rust 两个后端均采用纯 HTTP 沙箱机制自动刷新并延续本地 Credential，不启动浏览器进程：

1. **多域名凭据持久化**：扫码登录时将 `.weibo.com`、`.sina.com.cn` 与 `login.sina.com.cn` 白名单域 Cookie（含 `domain`、`path`、`expires`，重点保留 `ALC@login.sina.com.cn` 与 `SUB`/`SUBP@.sina.com.cn`）以 JSON 数组存入 `.weibo_cookie.txt`，并向下兼容旧版 4 字段纯文本文件；对外常规业务请求仍仅拼装 `.weibo.com` 域 Cookie，避免跨域名泄漏 `ALC`。
2. **双触发策略**：
   - **定时保活**：后台按周期运行（Java 默认 `weibo.cookie.refresh-fixed-delay = 30m`，Rust 每 30 分钟）；常规窗口访问 `https://weibo.com/` 与 `https://api.weibo.com/chat` 续滑 `WBPSESS`／`XSRF-TOKEN`；当检测到 `SUBP@.sina.com.cn` 距过期不足 24 小时或 `ALF@.weibo.com` 临近 7 天会话窗口时，主动访问新浪 SSO 网关（`https://login.sina.com.cn/sso/login.php?...&gateway=1&service=miniblog&entry=miniblog&useticket=1&returntype=META`）静默重签。
   - **失效自动救活**：业务请求遇到 `302` 跳登录或 `error_code = 21301`（`relogin!`）且本地存有未过期新浪 SSO 凭证时，加锁并带 30 秒冷却自动触发一次 SSO 重签；成功后用新 Credential 无缝重放本次请求一次，失败再返回 401 提示重新扫码。
3. **沙箱事务与一次性 `ALC` 保护**：
   - 刷新全程在克隆出的临时内存 `CookieJar` 沙箱中执行，严格校验 HTTPS 与微博／新浪白名单域名，最多跟随 10 跳（支持 3xx `Location` 与 SSO HTML `location.replace`／`<meta http-equiv="refresh">`），拦截 `retcode=6102`、`captcha`、`visitor` 与 `/sso/signin`。
   - 仅当沙箱新 Cookie 通过 `contacts.json` 验真后，才将增量变更原子合并回线上并落盘；一旦失败则丢弃沙箱，绝不污染原本可用的在线会话。
   - 当 SSO 流程中检测到单次轮换令牌 `ALC` 或 `SUB` 发生变更时，立即进入验真与原子落盘，防止新 `ALC` 丢失导致旧令牌失效断链。

**理由与权衡**

- **不启动无头浏览器保活**：纯 HTTP 内存开销低、跨平台稳定，不依赖常驻 Chromium 进程。
- **不做额外模拟浏览热门微博**：保持实现克制，仅在必要时访问主站首页、聊天页与 SSO 网关，减少无关请求与风控面。
- **不引入独立刷新任务表或跨进程锁**：单用户单后端进程模型（见 ADR-0001 与 ADR-0011）下，进程内互斥锁与短冷却已足够防止并发惊群。

**回退代价**

移除自动刷新器与定时任务即可退回纯扫码模式；由于旧版纯文本与新版 JSON 数组格式相互兼容，现有 `.weibo_cookie.txt` 无需迁移即可继续使用。
