# 扫码登录采用无头浏览器截图并内嵌页面展示

**决策**

Credential 失效后的扫码登录不弹出桌面浏览器窗口，而是由后端启动无头 Chromium 打开 `https://api.weibo.com/chat`，截取二维码 `<img>` 元素，前端在登录提示区直接内嵌展示并定时刷新：

1. 前端发起 `POST /weibo/login/qr`（后端同步阻塞等待扫码，默认最长 300 秒，可通过 `weibo.qr-timeout-seconds` 配置）。
2. 发起扫码 3 秒后，前端首次请求 `GET /weibo/login/qr/image` 获取 PNG 二维码图片（`image/png`；尚未渲染出二维码时返回 `204`），此后每 10 秒刷新一次。
3. 扫码完成后，后端校验 `.weibo.com` 域的 4 个核心 Credential 字段（`SUB`、`SUBP`、`SSOLoginState`、`ALF`）；若尚未获取到新浪 SSO 凭证（`ALC@login.sina.com.cn` 或 `SUB@.sina.com.cn`），顺手在无头浏览器中访问一次 `https://weibo.com/` 补采，随后将微博与新浪白名单域的完整 Cookie（含 `domain`、`path`、`expires`）以 JSON 数组落盘到 `.weibo_cookie.txt`，并返回核心字段及同步群列表。

**理由与权衡**

- **后端元素截图而非透传图片 URL**：直接把微博二维码 `src` 传给前端依赖微博不对本地 Referer 做防盗链，稳定性不可控；后端截图形成闭环，消除防盗链风险。
- **沿用同步阻塞模型**：扫码请求与取图端点共享当前登录页状态，不引入异步会话表或服务端推送；作为单用户本地工具（见 ADR-0001），这是合理的简化。
- **不提供主动取消**：放弃扫码时等待超时即可。

**回退代价**

改回弹出有头浏览器窗口需要恢复窗口展示、移除 `/weibo/login/qr/image` 端点及前端轮询逻辑。
