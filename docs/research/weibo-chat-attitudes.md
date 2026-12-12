# 微博群聊表态（Attitude）接口调研

调研日期：2026-12-12

## 1. 一手来源

- 微博网页版群聊入口：`https://api.weibo.com/chat/`
- 官方前端脚本：`https://h5.sinaimg.cn/m/pcweibochat/js/app.15b59f04.js`
- 实测验证范围：仅在授权测试群 `LinkNow`（`gid = 5046020575330655`）上实测「新增表态 → 查询验证 → 新增第二个表态 → 全部取消 → 查询验证恢复为空」，未触碰其他群聊。

## 2. 官方写接口契约

| 字段 | 说明 |
|------|------|
| URL | `POST https://api.weibo.com/webim/groupchat/attitude.json` |
| Content-Type | `application/x-www-form-urlencoded` |
| 请求头 | 复用现有 WebIM 发送头（`Referer: https://api.weibo.com/chat/`、`Origin: https://api.weibo.com`、`User-Agent`、`Cookie`） |
| `gid` | 群聊 ID（正整数） |
| `mid` | 消息 ID（正整数） |
| `attitude` | 表态名称，不含方括号，例如 `good`、`鼓掌`、`太开心` |
| `type` | `1` 表示添加表态，`2` 表示取消表态 |
| `source` | `209678993`（与现有 `WeiboConstants.SOURCE` 一致） |

### 实测响应

- 成功添加 / 取消：HTTP `200`，JSON 为 `{"result": true, "ts": 1797078857}`。
- 同一条消息支持添加多个不同表态，随后调用 `query_messages.json` 可在 `attitude_info.attitudes` 中读到 `[{"name": "good", "count": 1, "selected": 1}, {"name": "鼓掌", "count": 1, "selected": 1}]`。
- 取消全部表态后，`attitude_info` 恢复为空（`null`）。
- 登录失效时返回 `error_code = 21301`，由现有 HTTP 客户端统一映射为 401。

## 3. 官方支持的表态清单

`POST https://api.weibo.com/webim/query_primary_info.json`（表单 `source=209678993`）返回 `attitude_config.attitudes`，共 25 项（官方顺序）：

`太开心`、`鼓掌`、`嘻嘻`、`哈哈`、`抱一抱`、`憧憬`、`哇`、`666`、`求饶`、`打call`、`彩虹屁`、`送花花`、`爱慕`、`期待`、`点赞`、`不愧是你`、`yeah`、`比耶`、`努力`、`来抱抱`、`给你小心心`、`心`、`good`、`干杯`、`赞啊`。

以上 25 项均已存在于前端 `frontend/src/chat/emoji-map.ts`（以 `[名称]` 作为键映射到对应微博官方表情贴图）。

## 4. 本地后端接口契约（Java / Rust 共享）

- **端点**：`POST /chat/attitudes`
- **参数**（query 或 form-urlencoded）：
  - `gid`（`int64`，必填，`> 0`）
  - `mid`（`int64`，必填，`> 0`）
  - `attitude`（`string`，必填，去首尾空白后非空且长度 `<= 32`）
  - `selected`（`boolean`，必填：`true` 对应 `type=1`，`false` 对应 `type=2`）
- **响应**：成功返回 HTTP `204 No Content`；参数非法返回 `400`；未登录 / 登录失效返回 `401`；上游 `result != true` 返回 `502`。不修改本地 SQLite 消息快照。
