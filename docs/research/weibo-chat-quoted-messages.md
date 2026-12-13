# 微博群聊引用消息原始结构调研（方案 A 可行性）

调研日期：2026-12-13

## 结论摘要

**在当前项目所依赖的微博网页端登录态（Credential：`SUB`、`SUBP`、`SSOLoginState`、`ALF`）与公开 WebIM 体系下，方案 A（从微博接口直接获取被引用原消息的精确 ID 或原始结构化内容）不可行。**

核心原因如下：

1. **微博网页端全线统一走 `api.weibo.com/chat/`（WebIM）**：新版主站 `weibo.com` 没有新的独立聊天接口；触屏版 `m.weibo.cn` 不提供完整群聊能力。
2. **WebIM 接口在服务端已将结构化引用降级为纯文本**：实测 `query_messages.json` 与 `query_message.json` 均不返回被引用消息 ID（如 `reply_mid`、`quote_msg`、`refer_msg` 等字段），仅返回拼接后的纯文本（如 `「微博」\n- - - - - - - - - - - - - - -\n回复正文`），且无法通过切换查询参数、客户端标识参数或 `source` 解除该降级。
3. **服务端底层确实存有真实引用关系，但仅面向移动端私有通道开放**：实测改变 `count` 参数拉取多层嵌套引用消息时，服务端返回的嵌套层数会随之变化，证明服务端内部持有被引用原消息指针；但微博官方网页版自己也不解析结构化引用。若要走手机 App 私有接口，通常涉及移动端独立鉴权（如 `gsid`、设备参数签名）或 WeSync 私有协议，需要抓包手机客户端确认，且无法直接复用现有网页扫码登录模型。
4. **仅存的一处待抓实帧观察项**：WebSocket 实时推送（`wss://web.im.weibo.com/im`）的前端处理逻辑未读取任何引用字段，且同属 WebIM 协议层，极大概率同样不含被引用 ID；即使实时帧里存在额外字段，也无法覆盖历史已入库消息与离线期间补拉的消息。

---

## 一方来源与实测范围

- 新版微博主站入口：`https://weibo.com/`，主包 `https://h5.sinaimg.cn/m/weibo-pro-next/assets/index-DflvFeEi.js`（长度 6,866,158 字符）。
- 微博网页版聊天室入口：`https://api.weibo.com/chat/`（`PCweibochat` v1.2.16），包含前端脚本：
  - `https://h5.sinaimg.cn/m/pcweibochat/js/app.15b59f04.js`（长度 796,294 字符）
  - `https://h5.sinaimg.cn/m/pcweibochat/js/async-cards.14ff8fad.js`（长度 86,670 字符）
  - `https://h5.sinaimg.cn/m/pcweibochat/js/webchat-openclaw.umd.js?v=1216`（长度 422,404 字符）
- 微博线上只读 GET 实测：全部使用本地现有 Credential，对本地数据库中已存在的群聊引用样本执行只读查询，未发送任何写入请求（下文中具体群号、消息 ID、用户 ID 与发言正文均已脱敏）：
  - 引用微博样本：`<mid_weibo>`（`「微博」\n- - - - - - - - - - - - - - -\n<回复正文>`）
  - 引用图片样本：`<mid_img_1>`、`<mid_img_2>`
  - 引用文件样本：`<mid_file>`
  - 三层嵌套引用链样本：`<mid_A>`（引用图片）→ `<mid_B>`（引用 A）→ `<mid_C>`（引用 B）

---

## 一、官方网页端源码核查

### 1. 新版主站 `weibo.com` 聊天入口

检索 `index-DflvFeEi.js` 中所有 `api.weibo.com/chat`、`webim`、`groupchat` 引用，确认新版主站全部私信与群聊入口均直接跳转或打开 `https://api.weibo.com/chat/`（如 `https://api.weibo.com/chat/#/?check_gid=${ut.gid}`），无独立 `/ajax/...` 群聊消息拉取接口。

### 2. 网页版聊天室 `PCweibochat`（`app.15b59f04.js`）

- **群聊读消息接口清单**：全包内与群消息读取相关的 `/webim/*` 端点仅以下几项：
  - `GET /webim/groupchat/query_messages.json?convert_emoji=1&query_sender=1`（请求参数仅为 `count`、`id`、`max_mid`，由 axios 拦截器自动附加 `source=209678993` 与时间戳 `t`）
  - `GET /webim/groupchat/query_message.json`（单条拉取，参数为 `id`、`mid`）
  - `GET /webim/groupchat/batch_query_messages.json`（包内定义但未见调用，实测被网关拒绝）
  - `GET /webim/groupchat/query_sys_messages.json`（群系统通知，非聊天消息流）
- **消息字段解析**：
  - 历史拉取（`grouprecordreq`）仅读取 `content`、`from_uid`、`from_user`、`media_type`、`type`、`sub_type`、`fids`、`url_objects`、`pic_infos`、`template`、`data`、`attitude_info`、`comment`、`faith_status`、`status_tips`、`at_all` 等字段，**不包含任何引用／回复字段**。
  - WebSocket 实时推送处理（`execgroupget` → `groupcurmsgget`）读取的 `t.info` 字段集合与上述一致，同样没有任何引用／回复字段。
- **网页端自身的“回复”能力**：
  - 右键菜单仅对纯文本卡片（`card1`）提供“回复”项，点击后直接向输入框写入纯文本模板：`"「@" + 昵称 + ":" + text + "」\n- - - - - - - - - - - - - - -\n"`，并通过普通文本接口 `POST /webim/groupchat/send_message.json` 发出，本身就不具备结构化引用发送或展示能力。
- **`webchat-openclaw.umd.js`**：全包内无任何 `/webim/` 或 `groupchat` 路径调用。

---

## 二、微博线上接口实测结果

### 1. `query_messages.json` 原始字段清单

对引用微博、引用图片、引用文件与多层嵌套引用样本实测原始 JSON，整条消息仅返回以下字段（数值与正文已脱敏）：

```json
{
  "id": 1000000000000001,
  "gid": 1000000000000000,
  "type": 321,
  "media_type": 0,
  "from_uid": 1000000001,
  "from_user": { "...": "..." },
  "content": "「微博」\n- - - - - - - - - - - - - - -\n这是一条回复正文。",
  "mblogid": "1000",
  "appid": 943,
  "faith_status": 2,
  "recall_status": 0,
  "is_important": 0,
  "time": 1700000000,
  "annotations": {
    "send_from": "manual",
    "client_from": "10GB293010",
    "smart_search": { "msg_local_id": 1000000000, "topic_id": "0" },
    "push_proc_ext": { "send_time": 1700000000000, "prepare_time": 30, "msg_ext": "{}" },
    "include_video": 0
  }
}
```

核实要点：

- 没有任何 `reply_mid`、`quote_msg`、`refer_msg`、`origin_mid` 等结构化字段。
- `"mblogid": "1000"` 与 `appid: 943` 并非引用消息专属标识：扫描相邻 50 条消息后发现，普通文本、图片、动画表情、微博分享、撤回提示等所有移动端发出的消息均带有 `"mblogid": "1000"` 与 `appid: 943`。
- `annotations.smart_search.msg_local_id` 为发送端设备本地序号，与被引用消息无关。

### 2. `query_messages.json` 参数探测

对引用微博样本 `<mid_weibo>` 在合法请求头（`Referer: https://weibo.com/`）下测试了多组参数，均无法关闭文本降级或返回额外引用字段：

| 参数组合 | 实测结果 |
| --- | --- |
| `convert_emoji=0` / `is_encoded=0` / `is_encoded=1` / `is_complete=1` | 字段集合与 `content` 完全不变 |
| 客户端标识：`from=10GB293010`、`c=iphone`、`wm=3333_2001`、`v_p=90`；以及 Android 标识 `from=10GC095010`、`c=android`、`is_pc=0`、`call_from=mobile` | 字段集合与 `content` 完全不变 |
| 能力／开关类参数：`include_reply`、`support_reply`、`support_quote`、`is_include_quote`、`query_reply`、`query_quote`、`convert_reply=0`、`convert_quote=0`、`client_version`、`version=2`、`feature=1`、`ext_fields=all` 等 | 服务端忽略未知参数，字段集合与 `content` 完全不变 |
| 省略 `source` 参数 | 与 `source=209678993` 返回完全一致 |
| 替换其他客户端 `source`（`211160679`、`2849184197`） | 网关直接拒绝：`error_code = 21202`（`没有调用接口权限`） |
| 更改 `Referer` 为 `https://m.weibo.cn/` | 网关拒绝：`error_code = 10012`（`服务异常`） |

### 3. 其他同源及跨域接口实测

| 端点 | 实测结果 |
| --- | --- |
| `GET https://api.weibo.com/webim/groupchat/query_message.json?id=<gid>&mid=<mid_weibo>` | HTTP 200；`annotations` 多返回 `spr`、`gdid`、`aid` 三个发送端标识，但 `content` 仍为纯文本占位，无被引用 `mid` |
| `GET https://api.weibo.com/webim/groupchat/batch_query_messages.json` | `error_code = 20099`（`is not allow to access!`） |
| `GET https://api.weibo.com/webim/2/direct_messages/show_batch.json?is_complete=1&is_encoded=0&dmids=<mid_weibo>` | HTTP 200，返回空数组 `[]`（仅支持单聊私信） |
| `GET https://api.weibo.com/webim/2/direct_messages/recent_messages.json` | `error_code = 20099`（`is not allow to access!`） |
| `GET https://api.weibo.com/webim/2/direct_messages/messageboxsearch.json?types=group&key=<关键词>` | HTTP 200，返回 `{"groups":{"total_num":0}}`（只搜群名／联系人，不返回群消息体） |
| `GET https://api.weibo.com/2/groupchat/query_messages.json` | HTTP 502 Bad Gateway |
| `GET https://api.weibo.cn/2/groupchat/query_messages` 及 `.json` | HTTP 404 |
| `GET https://web.im.weibo.com/webim/groupchat/query_messages.json` | HTTP 404（Jetty 路由不存在） |
| `GET https://weibo.com/ajax/im/groupchat/query_messages` | 微博 404 页面 |
| `https://m.weibo.cn/message` / `https://m.weibo.cn/msg/chat` / `https://m.weibo.cn/api/chat/list` | 跳转 SSO / 移动端登录页；触屏版不提供完整群聊功能 |

---

## 三、服务端降级机制的实证证据

针对连续三层引用链（`A` 引用图片，`B` 引用 `A`，`C` 引用 `B`），固定 `max_mid = <mid_C> + 1` 仅改变 `count` 参数拉取 `query_messages.json`，同一条消息 `C` 返回的 `content` 出现变化（以下昵称与正文已脱敏）：

| `count` | 本页包含的链节点 | 服务端返回的 `C.content` |
| --- | --- | --- |
| `1` / `5` | 仅 C | `「@成员B 回复B的正文」\n- - - - - - - - - - - - - - -\n@成员A 回复C的正文` |
| `10` | B、C | `「「@成员A 回复A的正文」\n- - - - - - - - - - - - - - -\n@成员B 回复B的正文」\n- - - - - - - - - - - - - - -\n@成员A 回复C的正文` |
| `50` | A、B、C | `「「「图片」\n- - - - - - - - - - - - - - -\n@成员A 回复A的正文」\n- - - - - - - - - - - - - - -\n@成员B 回复B的正文」\n- - - - - - - - - - - - - - -\n@成员A 回复C的正文` |

说明：

- 微博服务端底层数据库**确实保存着真实的被引用消息 ID**，且在持久化时每条消息原始 `content` 仅为回复正文本身；
- 面向 WebIM（`source = 209678993`）返回前，服务端按本页从旧到新顺序将引用关系原地拼进 `content`（非文本直接写死为 `「微博」`、`「图片」`、`「视频」`、`「文件」` 等占位词），且不向 WebIM 下发被引用消息 ID；
- 对于单层引用非文本消息（例如 `<mid_weibo>`），无论 `count` 设为 1 还是 50，被引用项都会被直接替换成 `「微博」`，不存在可反推出原消息 ID 的侧信道。

---

## 四、后续可行性边界判断

1. **停留在现有网页扫码 Credential（WebIM HTTP）体系内**：无法精确获取被引用原消息 ID，**方案 A 不可行**。
2. **WebSocket 实时推送（`wss://web.im.weibo.com/im`）**：官方前端 `groupcurmsgget` 未读取任何引用字段，且同属 WebIM 网关，大概率同样已降级；且无法解决历史消息和断线补拉场景。如需 100% 死证，只需在测试群通过手机 App 发送一条引用非文本消息，后端临时记录一次原始推送帧即可确认。
3. **接入微博手机 App 私有接口**：理论上手机端协议能拿到真实被引用 `mid`（手机 App 界面本身支持展示和跳转），但涉及移动端抓包逆向、独立移动端登录态（如 `gsid`）及请求签名／WeSync 私有协议，脱离现有网页扫码架构，开发与风控维护成本显著高于本项目定位（见 [0001-single-user-local-tool.md](../adr/0001-single-user-local-tool.md) 与 [0007-headless-qr-login-inline-display.md](../adr/0007-headless-qr-login-inline-display.md)）。
