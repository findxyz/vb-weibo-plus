# 公共

## 接口总览

| 分类 | 微博接口 | 用途 |
|------|----------|------|
| 登录 | `https://api.weibo.com/chat`（无头浏览器打开） | 扫码获取多域名 Credential |
| 续期 | `https://login.sina.com.cn/sso/login.php`、`https://passport.weibo.com/sso/crossdomain`、`https://weibo.com/` | 纯 HTTP 沙箱自动刷新与静默 SSO 重签 |
| 微博 | `weibo.com/ajax/statuses/mymblog` | 博主微博增量翻页 |
| 微博 | `weibo.com/ajax/statuses/longtext` | 长文补全 |
| 微博 | `weibo.com/ajax/statuses/searchProfile` | 博主微博按时间范围拉取 |
| 微博 | `wx*.sinaimg.cn`／`f.video.weibocdn.com` | 图片、视频直链 |
| 微博 | `weibo.com/ajax/statuses/show`、`setLike`、`cancelLike` | 点赞状态查询、点赞、取消点赞 |
| 微博 | `weibo.com/ajax/statuses/buildComments`、`updateLike`、`destroyLike` | 评论、楼中楼、评论点赞 |
| 群聊 | `api.weibo.com/webim/2/direct_messages/contacts.json` | 群聊列表 |
| 群聊 | `wss://web.im.weibo.com/im` | 群聊推送（官方网页端） |
| 群聊 | `api.weibo.com/webim/groupchat/query_messages.json` | 群聊消息翻页 |
| 群聊 | `upload.api.weibo.com/2/mss/msget` | 群聊媒体下载 |
| 群聊 | `fileplatform/init.json`、`uploadx.json`、`multimedia/init.json`、`up.video.weibocdn.com`、`groupchat/send_message.json` | 发送图片、视频 |
| 群聊 | `query_primary_info.json`、`groupchat/attitude.json` | 消息表态 |

## 公共请求头

下文各接口的请求表**省略以下两项**；不携带 Cookie 的接口会在表中单独注明。

| 请求头 | 值 | 说明 |
|--------|-----|------|
| User-Agent | `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36` | 桌面 UA，规避自动化检测 |
| Cookie | `SUBP=...; ALF=...; SSOLoginState=...; SUB=...`（及主站 `WBPSESS`） | 扫码或自动续期获得的 `.weibo.com` 域字段，不向主站发送 `login.sina.com.cn` 的 `ALC` |

## 错误处理

| 情况 | 判定 | 应对 |
|------|------|------|
| 限流 | HTTP 429 | 指数退避重试：等待 4^n 秒（n 为重试次数），最多 3 次，仍失败则放弃 |
| Cookie 失效 | 响应 JSON 中 `error_code` 为 `21301`、`error` 为 `relogin!`；或 HTTP 302 跳转到 `login.sina.com.cn`／`passport.weibo.com`／`weibo.com/login` | 若本地存有未过期新浪 SSO 凭证（`ALC`／`sina.com.cn SUB`），先执行一次纯 HTTP 沙箱 SSO 续期并重试；续期失败再重新扫码登录 |
| URI 过长 | GET 参数过多时返回 HTTP 414 | - |

# 登录

扫码获取多域名凭证，后台定时保活并在临近过期或失效时优先通过纯 HTTP 沙箱静默续期，续期失败再重新扫码：

```mermaid
flowchart TD
    QR["无头 Chromium 打开 api.weibo.com/chat<br/>二维码截图内嵌到本地页面"] --> Scan["用户用微博 App 扫码确认"]
    Scan --> SSO["微博网页完成 SSO 登录<br/>（缺新浪 SSO 凭证时补访 weibo.com）"]
    SSO --> Ready[["保存多域名 Cookie 到 .weibo_cookie.txt<br/>.weibo.com · .sina.com.cn · login.sina.com.cn"]]
    Ready -. 定时 30m / 临近过期 .-> KeepAlive["纯 HTTP 沙箱保活<br/>常规访 weibo.com + chat；临近过期走 Sina SSO 网关"]
    KeepAlive -->|contacts.json 验真通过| Ready
    Ready -. 业务请求 .-> Check{"Cookie 失效？"}
    Check -->|有效| Ready
    Check -->|"error_code=21301 / relogin!<br/>或 302 跳转登录页"| HasSSO{"本地有未过期<br/>ALC / sina.com.cn SUB？"}
    HasSSO -->|否| QR
    HasSSO -->|是| Recover["纯 HTTP 沙箱 SSO 重签<br/>login.sina.com.cn -> passport.weibo.com -> contacts.json 验真"]
    Recover -->|成功并原子落盘| Ready
    Recover -->|失败 / 风控| QR
```

## 扫码登录

**请求**

| 参数 | 值 | 说明 |
|------|-----|------|
| URL | https://api.weibo.com/chat | 扫码登录页 |
| 方式 | 浏览器打开 | Java：Playwright headless Chromium；Rust：CDP headless Chromium |

**核心字段**

| 字段 | 域 | 说明 | 示例值 |
|------|-----|------|--------|
| SUB | `.weibo.com` | 微博主域登录凭证 | _2A25HVz7MDeRhGedJ4lcS8CbOyjiIHXVk... |
| SUBP | `.weibo.com` | 微博主域登录凭证 | 0033WrSXqPxfM725Ws9jqgMF55529P... |
| SSOLoginState | `.weibo.com` | 登录时间戳（秒级） | 1783846688 |
| ALF | `.weibo.com` | 有效期截止时间（秒级） | 1786438688 |
| WBPSESS | `.weibo.com` | 主站短周期滑动会话 | ... |
| ALC | `login.sina.com.cn` | 新浪 SSO 长期自动登录令牌（单次使用后轮换） | ... |
| SUB / SUBP | `.sina.com.cn` | 新浪域 SSO 凭证 | ... |

**持久化格式**

新版 `.weibo_cookie.txt` 以 JSON 数组保存白名单域（`weibo.com`、`sina.com.cn`、`weibo.cn` 及其子域）的 `name`、`value`、`domain`、`path`、`expires` 字段，同时向下兼容旧版 4 字段纯文本格式：

```
SUB=_2A25HVz7MDeRhGedJ4lcS8CbOyjiIHXVkLT4ErDV8PUNbmtAbLVrmkW9NUYY1E2drJMYiuMg6Vmao4__m9l6mmwRj; SUBP=0033WrSXqPxfM725Ws9jqgMF55529P9D9WhoV6gS9zS-oP7pQWJkquhW5JpX5KzhUgL.Fo2N1K-0ehnEeKB2dJLoI7DeIg4uKJvNeKMp; SSOLoginState=1783846688; ALF=1786438688
```

## 纯 HTTP 沙箱自动续期

1. **定时保活**：每 30 分钟克隆当前 CookieJar 到内存沙箱执行刷新。未临近过期时访问 `https://weibo.com/` 与 `https://api.weibo.com/chat` 续滑 `WBPSESS`／`XSRF-TOKEN`；当 `SUBP@.sina.com.cn` 剩余不足 24 小时或 `ALF@.weibo.com` 距过期不足 24 天时，主动触发新浪 SSO 网关静默续签。
2. **SSO 静默重签链**：
   - 请求 `GET https://login.sina.com.cn/sso/login.php?url=https%3A%2F%2Fweibo.com%2F&_rand=<秒.毫秒>&gateway=1&service=miniblog&entry=miniblog&useticket=1&returntype=META&sudaref=&_client_version=0.6.33`（携带 `login.sina.com.cn` 与 `.sina.com.cn` Cookie）；
   - 自动跟随 HTTP 3xx `Location` 以及 SSO 域名 200 HTML 内的 `location.replace(...)` 与 `<meta http-equiv="refresh" content="...;url=...">`，经 `passport.weibo.com/sso/crossdomain?ticket=...` 获取新的 `.weibo.com` `SUB`／`SUBP` 与轮换后的 `ALC`；
   - 限制最多 10 跳且仅允许 HTTPS 微博／新浪白名单域，遇到 `retcode=6102`、`captcha`、`visitor` 或 `/sso/signin` 立即终止。
3. **验真与原子落盘**：使用沙箱内的新 Cookie 请求 `GET https://api.weibo.com/webim/2/direct_messages/contacts.json?source=209678993&count=1` 校验有效（HTTP 200 且无 `21301`／`relogin!`）后，才把增量变更原子合并回线上并写入 `.weibo_cookie.txt`；若检测到 `ALC`／`SUB` 发生轮换则立即验真落盘。失败时丢弃沙箱，不破坏现有登录态。

# 微博

## 博主微博增量翻页

**请求**

| 参数 | 值 | 说明 |
|------|-----|------|
| Method | GET | |
| URL | https://weibo.com/ajax/statuses/mymblog | |
| uid | 1795308214 | 博主 uid |
| page | 1、2、… | 页码，从 1 开始递增 |
| feature | 0 | 固定 |
| since_id | 第 1 页不传；第 2 页为 5312356647437845 | 上一页响应的 data.since_id |
| Referer | https://weibo.com/u/1795308214 | |
| X-Requested-With | XMLHttpRequest | |

**响应**

| 字段 | 说明 | 示例值（第 1 页） |
|------|------|--------|
| data.since_id | 下一页翻页用 | 5312356647437845 |
| data.list | 微博列表，按时间从新到旧 | [...] |
| data.list[].id | 微博数字 id | 5319196504230218 |
| data.list[].mblogid | 微博字符串 id | R83o6hKtk |
| data.list[].created_at | 创建时间 | Fri Jul 10 18:18:55 +0800 2026 |
| data.list[].text | 微博正文（长文为摘要） | "转发微博" |
| data.list[].source | 发布来源 | 荣耀Magic7 Pro |
| data.list[].isLongText | 是否长文，true 需调 longtext 补全 | false |
| data.list[].pic_num | 图片数量 | 0 |
| data.total | 总微博数 | 5246 |
| ok | 1 表示成功 | 1 |

**原始响应：第 1 页**

```json
{
  "data": {
    "since_id": 5312356647437845,
    "list": [
      {
        "id": 5319196504230218,
        "created_at": "Fri Jul 10 18:18:55 +0800 2026",
        "text": "转发微博",
        "source": "荣耀Magic7 Pro",
        "isLongText": false,
        "pic_num": 0,
        "mblogid": "R83o6hKtk"
      }
    ],
    "total": 5246
  },
  "ok": 1
}
```

**原始响应：第 2 页**（since_id=5312356647437845，page=2）

```json
{
  "data": {
    "since_id": 5305126049022064,
    "list": [
      {
        "id": 5312356647437845,
        "created_at": "Sun Jun 21 21:19:45 +0800 2026",
        "text": "我很早就知道 tombkeeper.io 这个网站，最近又看到群友在群内分享的微博 agent，我也很想做一个，做一个能获取这些数据的工具。不得不说现在 ai 真的很强大，我只是找了一下接口，然后化身产品和测试就把想要的工具实现了。 <a target=\"_blank\" data-pid=6b023ab6ly1ied8thmzq7j21yt11k1dr  href=\"https://wx4.sinaimg.cn/large/6b023ab6ly1ied8thmzq7j21yt11k1dr.jpg\"><img class=\"icon-link\" title=\"http://t.cn/AXSAWfoK\" src=\"https://h5.sinaimg.cn/upload/2015/01/21/20/timeline_card_small_photo_default.png\"/>查看图片</a> //<a href=/n/tombkeeper usercard=\"name=@tombkeeper\">@tombkeeper</a>:有些人不太明白"利用自己的欲望"是什 ...<span class=\"expand\">展开</span>",
        "source": "微博网页版",
        "isLongText": true,
        "pic_num": 0,
        "mblogid": "R5bs4vcVf"
      }
    ],
    "total": 5246
  },
  "ok": 1
}
```

（两页原始均为 20 条，此处各保留第 1 条，且只保留部分字段）

**说明**

- 第 1 页不传 since_id；之后每页带上一页的 data.since_id，page 递增。
- data.list 按时间从新到旧排列，list 为空表示翻到底。
- isLongText=true 的微博需调“长文补全”接口取全文（如第 2 页示例）。
- 图片 URL 在 pic_infos 字段，视频 URL 在 page_info 字段，详见“微博图片直链”和“微博视频直链”。

## 长文补全

**请求**

| 参数 | 值 | 说明 |
|------|-----|------|
| Method | GET | |
| URL | https://weibo.com/ajax/statuses/longtext | |
| id | 5316949752945053 | mymblog 响应中 isLongText=true 的微博 id（数字型） |
| Referer | https://weibo.com/u/1795308214 | |
| X-Requested-With | XMLHttpRequest | |

**响应**

| 字段 | 说明 | 示例值 |
|------|------|--------|
| data.longTextContent | 长文全文 | "昨天群里发了一篇 TK 的文章..." |
| data.longTextContent_raw | 长文全文（原始） | "昨天群里发了一篇 TK 的文章..." |
| data.isMarkdown | 是否 Markdown | false |
| data.url_struct | URL 结构 | [] |
| ok | 1 表示成功 | 1 |

**原始响应**

```json
{"ok":1,"data":{"longTextContent":"昨天群里发了一篇 TK 的文章，我在没有仔细阅读的情况下，就自以为是发现了文章中的一个时间错误，并且还把这个"发现"发到了群里。\n过了一会儿，我越想越觉得不对劲，这篇文章是 TK 写的，以 TK 的严谨风格又是一篇面向公众的文章，不可能会出现这种问题。\n于是我问了一下 GPT 发现果然是自己理解错了。\n如果仔细阅读一下文章，这个错误是可以被发现的，但是我却没有发现，因为没有仔细阅读。\n换位思考一下，如果我自己花费时间精力写了一篇文章却被一个不经思考的言论随意指摘，我也会感到气愤。\n想到这我真是很难受，要知道这个群可是个千人群，在这样一个群里发表了这么低级错误的言论，太尴尬了。\n虽然在求助管理员后，管理员帮我撤回了错误的言论，但是这个难受劲一直到现在还有。\n这时候我想起了 TK 的一篇关于记忆力的微博 -- 记忆好是有代价的，之前说错的话，丢人的事，都会一直记住，时不时冒出来，让人感到惭愧和懊恼。\n为了以后不再这样草率，我觉得我有必要把这个难受劲保存下来用于今后的改进。","url_struct":[],"isMarkdown":false,"longTextContent_raw":"昨天群里发了一篇 TK 的文章，我在没有仔细阅读的情况下，就自以为是发现了文章中的一个时间错误，并且还把这个"发现"发到了群里。\n过了一会儿，我越想越觉得不对劲，这篇文章是 TK 写的，以 TK 的严谨风格又是一篇面向公众的文章，不可能会出现这种问题。\n于是我问了一下 GPT 发现果然是自己理解错了。\n如果仔细阅读一下文章，这个错误是可以被发现的，但是我却没有发现，因为没有仔细阅读。\n换位思考一下，如果我自己花费时间精力写了一篇文章却被一个不经思考的言论随意指摘，我也会感到气愤。\n想到这我真是很难受，要知道这个群可是个千人群，在这样一个群里发表了这么低级错误的言论，太尴尬了。\n虽然在求助管理员后，管理员帮我撤回了错误的言论，但是这个难受劲一直到现在还有。\n这时候我想起了 TK 的一篇关于记忆力的微博 -- 记忆好是有代价的，之前说错的话，丢人的事，都会一直记住，时不时冒出来，让人感到惭愧和懊恼。\n为了以后不再这样草率，我觉得我有必要把这个难受劲保存下来用于今后的改进。"}}
```

**说明**

返回的 data.longTextContent 即长文全文。无翻页。

## 博主微博时间范围拉取

**请求**

| 参数 | 值 | 说明 |
|------|-----|------|
| Method | GET | |
| URL | https://weibo.com/ajax/statuses/searchProfile | |
| uid | 1795308214 | 博主 uid |
| page | 1、2、… | 页码，从 1 开始递增 |
| starttime | 1783622400 | 起始秒级时间戳（+0800，当天 00:00:00），翻页时不变 |
| endtime | 1783708799 | 结束秒级时间戳（+0800，当天 23:59:59），翻页时不变 |
| hasori／hasret／hastext／haspic／hasvideo／hasmusic | 1 | 依次为含原创、转发、文字、图片、视频、音乐，固定 |
| Referer | https://weibo.com/u/1795308214 | |
| X-Requested-With | XMLHttpRequest | |

**响应**

| 字段 | 说明 | 示例值（第 1 页） |
|------|------|--------|
| data.list | 微博列表，按时间从新到旧；空列表表示已翻完 | [...] |
| data.list[].id | 微博数字 id | 5319196504230218 |
| data.list[].mblogid | 微博字符串 id | R83o6hKtk |
| data.list[].created_at | 创建时间 | Fri Jul 10 18:18:55 +0800 2026 |
| data.list[].text | 微博正文（长文为摘要） | "转发微博" |
| data.list[].source | 发布来源 | 荣耀Magic7 Pro |
| data.list[].isLongText | 是否长文，true 需调 longtext 补全 | false |
| data.list[].pic_num | 图片数量 | 0 |
| data.total | 该时间段总微博数；0 表示无更多 | "2" |
| data.absstr | 摘要字符串 | "" |
| ok | 1 表示成功 | 1 |

**原始响应：第 1 页**

```json
{
  "data": {
    "list": [
      {
        "id": 5319196504230218,
        "created_at": "Fri Jul 10 18:18:55 +0800 2026",
        "text": "转发微博",
        "source": "荣耀Magic7 Pro",
        "isLongText": false,
        "pic_num": 0,
        "mblogid": "R83o6hKtk"
      }
    ],
    "total": "2",
    "absstr": ""
  },
  "ok": 1
}
```

（原始 2 条，此处只保留第 1 条，且只保留部分字段）

**原始响应：第 2 页**

```json
{"data":{"list":[],"total":0},"ok":1}
```

**说明**

- 只按 page 翻页，没有 since_id；starttime／endtime 保持不变。
- list 为空且 total=0 表示该时间段已翻完。本例第 1 页只有 2 条，第 2 页即为空。
- list 中的微博结构与 mymblog 相同，pic_infos 和 page_info 同样含图床直链。

## 微博图片直链

**请求**

| 参数 | 值 | 说明 |
|------|-----|------|
| Method | GET | |
| URL | https://wx2.sinaimg.cn/orj960/6b023ab6ly1ieoebpuuwfj20u01tmdjw.jpg | 图床直链 |
| Referer | https://weibo.com/ | 绕过防盗链 |
| Cookie | 不携带 | |

**响应**

| 字段 | 说明 | 示例值 |
|------|------|--------|
| Content-Type | 图片 MIME 类型 | image/jpeg |
| 响应体 | 二进制图片数据 | （省略） |

**说明**

图片 URL 来自 mymblog／searchProfile 响应的 mblog.pic_infos。pic_infos 是字典，key 为 pid，value 含多种尺寸的直链；同一张图的 URL 只有尺寸标识不同：

| 尺寸标识 | 含义 |
|----------|------|
| wap180 | 缩略图，约 180px |
| wap360 | 中图，约 360px |
| orj960 | 大图，约 960px |
| orj1080 | 原图，约 1080px |
| large | 最大尺寸 |
| mw2000 | 2000px 宽 |

请求时带 `Referer: https://weibo.com/` 绕过防盗链。pic_infos 单项结构示例：

```json
{
  "thumbnail": {"url": "https://wx2.sinaimg.cn/wap180/6b023ab6ly1ieoebpuuwfj20u01tmdjw.jpg", "width": 82, "height": 180},
  "bmiddle": {"url": "https://wx2.sinaimg.cn/wap360/6b023ab6ly1ieoebpuuwfj20u01tmdjw.jpg", "width": 164, "height": 360},
  "large": {"url": "https://wx2.sinaimg.cn/orj960/6b023ab6ly1ieoebpuuwfj20u01tmdjw.jpg", "width": 960, "height": 2099},
  "original": {"url": "https://wx2.sinaimg.cn/orj1080/6b023ab6ly1ieoebpuuwfj20u01tmdjw.jpg", "width": 1080, "height": 2362},
  "largest": {"url": "https://wx2.sinaimg.cn/large/6b023ab6ly1ieoebpuuwfj20u01tmdjw.jpg", "width": 1080, "height": 2362},
  "mw2000": {"url": "https://wx2.sinaimg.cn/mw2000/6b023ab6ly1ieoebpuuwfj20u01tmdjw.jpg", "width": 1080, "height": 2362},
  "pic_id": "6b023ab6ly1ieoebpuuwfj20u01tmdjw"
}
```

## 微博视频直链

**请求**

| 参数 | 值 | 说明 |
|------|-----|------|
| Method | GET | |
| URL | http://f.video.weibocdn.com/o0/9du3qRaklx08z5gOX4Fi01041208eFvz0E030.mp4?... | 视频流直链 |
| Referer | https://weibo.com/ | 绕过防盗链 |
| Cookie | 不携带 | |

**响应**

| 字段 | 说明 | 示例值 |
|------|------|--------|
| Content-Type | 视频 MIME 类型 | video/mp4 |
| 响应体 | 二进制视频数据 | （省略） |

**说明**

视频 URL 来自 mymblog／searchProfile 响应的 mblog.page_info：

- page_pic：封面图直链（图床格式，请求方式同“微博图片直链”）。
- media_info.stream_url／stream_url_hd：标清（852x480）视频流，f.video.weibocdn.com 域名。
- media_info.mp4_720p_mp4：720p 视频流。
- media_info.duration：视频时长（秒）。

视频流 URL 带 Expires 和 ssig 签名，有时效性。page_info 结构示例：

```json
{
  "type": 5,
  "object_type": "video",
  "page_pic": "https://wx4.sinaimg.cn/orj480/66fd066bly1ieyh61pqoxj21hc0u078l.jpg",
  "media_info": {
    "stream_url": "http://f.video.weibocdn.com/o0/p5XvBOYllx08z5gOmEXK010412046ZIU0E020.mp4?label=mp4_hd&template=852x480.25.0&ori=0&ps=1CwnkDw1GXwCQx&Expires=1783848130&ssig=VoDQBpiAvE&KID=unistore,video",
    "stream_url_hd": "http://f.video.weibocdn.com/o0/p5XvBOYllx08z5gOmEXK010412046ZIU0E020.mp4?label=mp4_hd&template=852x480.25.0&ori=0&ps=1CwnkDw1GXwCQx&Expires=1783848130&ssig=VoDQBpiAvE&KID=unistore,video",
    "mp4_720p_mp4": "http://f.video.weibocdn.com/o0/9du3qRaklx08z5gOX4Fi01041208eFvz0E030.mp4?label=mp4_720p&template=1280x720.25.0&ori=0&ps=1CwnkDw1GXwCQx&Expires=1783848130&ssig=odUUCcEIyZ&KID=unistore,video",
    "duration": 2107,
    "format": "mp4"
  }
}
```

## 微博点赞、取消点赞与状态查询

2026-10-31 核对微博官方网页脚本，并用现有 Credential 实测了只读详情接口。写接口契约来自官方脚本，当日未改动真实账号的点赞状态；2026-11-01 经用户授权，对指定样本补做了真实取消与恢复点赞验证。一方来源、风控分支与写入实测见 `docs/research/weibo-post-likes.md`。

| 操作 | 方法 | 微博接口 | 参数 |
| --- | --- | --- | --- |
| 查询当前账号已赞状态 | GET | `https://weibo.com/ajax/statuses/show` | `id=<微博数字 ID>&locale=zh-CN` |
| 点赞 | POST | `https://weibo.com/ajax/statuses/setLike` | 表单 `id=<微博数字 ID>` |
| 取消点赞 | POST | `https://weibo.com/ajax/statuses/cancelLike` | 表单 `id=<微博数字 ID>` |

**详情响应**：业务 JSON 根对象包含 `ok`、`idstr`、`attitudes_status`（0／1）与 `attitudes_count`。缺失的本人状态不能当作未点赞，采集快照中的计数也不能当作当前计数。

**写请求**：

1. 先携带当前 Credential 访问 `https://weibo.com/`，从响应中取得 `XSRF-TOKEN` 与 `WBPSESS`。
2. 把这两项连同 Credential 作为 Cookie 发送，并把百分号解码后的 `XSRF-TOKEN` 放入 `X-XSRF-TOKEN` 请求头。
3. 同时携带 `Origin: https://weibo.com`、`Referer: https://weibo.com/`、`X-Requested-With: XMLHttpRequest`；表单编码为 `application/x-www-form-urlencoded`，微博数字 ID 一律按十进制字符串发送。

**写响应**：必须同时满足 HTTP 200 与根对象 `ok > 0` 才算成功。

- 页面点击后立即切换显示状态并本地增减计数；不根据写响应回写状态，不自动回滚。
- 写操作后不追加详情查询，也不自动重发；实际状态由下一次独立查询获取。
- 明确的请求错误仍会提示。官方网页可能附加设备参数 `fp` 或要求安全验证；本地遇到错误码 20062／20067 时提示前往微博网页版验证。

**本地接口**：

- `GET /post/like?mblogId=<本地短码>` 查询状态；`POST /post/like`（参数 `mblogId`、`liked` 指定目标状态）成功返回 HTTP 204。
- 数字 ID 由 `PostService` 从本地记录解析，只操作外层微博，不修改采集快照。
- `/weibo/blog/like?id=<数字 ID>` 的 GET／POST 仅作接口测试入口，与页面接口复用同一个微博 API 类。

## 微博评论、楼中楼与评论点赞

2026-12-12 核对微博官方网页主包脚本（`weibo-pro-next`），并用现有 Credential 实测了只读的评论列表与楼中楼分页接口；完整调研记录见 `docs/research/weibo-post-comments.md`。

| 操作 | 方法 | 微博接口 | 参数 |
| --- | --- | --- | --- |
| 查询一级热门评论 | GET | `https://weibo.com/ajax/statuses/buildComments` | `flow=0&is_reload=1&id=<微博数字 ID>&is_show_bulletin=2&is_mix=0&count=20&uid=<博主 UID>&fetch_level=0&locale=zh-CN`（翻页追加 `max_id`） |
| 查询二级楼中楼回复 | GET | `https://weibo.com/ajax/statuses/buildComments` | `flow=0&is_reload=1&id=<一级评论 ID>&is_show_bulletin=2&is_mix=1&fetch_level=1&count=20&uid=<博主 UID>&locale=zh-CN`（翻页追加 `max_id`） |
| 评论点赞（一级／楼中楼） | POST | `https://weibo.com/ajax/statuses/updateLike` | 表单 `object_id=<评论数字 ID>&object_type=comment` |
| 取消评论点赞（一级／楼中楼） | POST | `https://weibo.com/ajax/statuses/destroyLike` | 表单 `object_id=<评论数字 ID>&object_type=comment` |

- 写请求复用微博点赞的 `XSRF-TOKEN`／`WBPSESS` Cookie 与 `X-XSRF-TOKEN` 请求头链路，成功条件同样是 HTTP 200 且 `ok > 0`。
- 页面通过 `GET /post/comments`、`GET /post/commentReplies` 与 `POST /post/commentLike`（成功返回 HTTP 204）在线按需拉取和点赞，不写入也不改写本地 SQLite 归档快照。
- `/weibo/blog/comments`、`/weibo/blog/commentReplies` 与 `/weibo/blog/commentLike` 仅作底层接口测试入口。

# 群聊

## 群聊列表

**请求**

| 参数 | 值 | 说明 |
|------|-----|------|
| Method | GET | |
| URL | https://api.weibo.com/webim/2/direct_messages/contacts.json | |
| source | 209678993 | 固定 |
| t | 1783844551087 | 当前毫秒时间戳 |
| count | 50 | 固定 |
| special_source | 3 | 固定 |
| add_virtual_user | 3,4 | 固定 |
| is_include_group | 0 | 固定 |
| need_back | 0,0 | 固定 |
| is_include_folder | 1 | 固定 |
| Referer | https://weibo.com/ | |

**响应**

| 字段 | 说明 | 示例值 |
|------|------|--------|
| totalNumber | 联系人总数 | 152 |
| contacts | 联系人数组，包含群聊与单聊 | [...] |
| contacts[].user.id | 群 gid（即 query_messages 的 id 参数） | 4761715839862414 |
| contacts[].user.type | 2 为群聊，其他忽略 | 2 |
| contacts[].user.name | 群名 | 茧房建筑师协会 |
| contacts[].user.member_count | 群成员数 | 0 |
| contacts[].user.max_member_count | 群最大成员数 | 1000 |
| contacts[].user.avatar_large | 群头像 URL | https://wx1.sinaimg.cn/thumbnail/53899d01... |
| contacts[].user.creator | 群主 uid | 1401527553 |
| contacts[].user.group_type | 群类型 | 3 |

**原始响应**

```json
{
  "totalNumber": 152,
  "contacts": [
    {
      "user": {
        "id": 4761715839862414,
        "type": 2,
        "name": "茧房建筑师协会",
        "member_count": 0,
        "max_member_count": 1000,
        "avatar_large": "https://wx1.sinaimg.cn/thumbnail/53899d01ly8i4bm03nt0bj2050050q3y.jpg?hash=010e9579ff3422604d3765705dfb960f",
        "creator": 1401527553,
        "group_type": 3
      }
    }
  ]
}
```

（原始 51 个，此处只保留第 1 个，且只保留部分字段）

**说明**

count=50 通常一次返回全部群，无翻页机制。

## 群聊 WebSocket 推送（官方网页端）

2026-09-27 用 Playwright 在已登录状态下打开 `https://api.weibo.com/chat`，观察网页端的连接与收发帧。这里记录的是微博官方网页端协议，本项目没有对应的本地 WebSocket 接口。

**连接前**：网页端请求 `GET https://api.weibo.com/webim/query_primary_info.json?source=209678993&t=<当前毫秒时间戳>`。响应的 `profile.id` 是当前账号 UID；`websocket_gray` 决定官方网页端是否启用 WebSocket，未启用时不能假定会建立下述连接。

| 项目 | 实测值 | 说明 |
|------|--------|------|
| URL | `wss://web.im.weibo.com/im` | 浏览器 WebSocket 连接，无查询参数 |
| 协议 | Bayeux 1.0（CometD） | 每个收发帧是 JSON 数组 |
| 订阅频道 | `/im/<当前账号 UID>` | UID 来自 `profile.id`，不是群 gid |
| HTTP 升级响应 | 101 | Playwright 观察到连接成功 |

**证书**：该站点的 TLS 握手未附带中间证书 `GeoTrust G2 TLS CN RSA4096 SHA256 2022 CA1`。

- Windows 浏览器可以完成验证；JDK 21 独立连接会报 `PKIX path building failed`。
- 探测时，允许 JDK 从证书 AIA 指定的 `http://cacerts.digicert.cn/GeoTrustG2TLSCNRSA4096SHA2562022CA1.crt` 补全证书链后，Java WebSocket 握手成功。
- 本项目仅对群聊 WebSocket 的 `HttpClient` 关闭服务端证书校验，以免证书过期或证书链缺失导致连接失败；其他 HTTP 请求仍正常校验证书。

> [!CAUTION]
> 该连接携带登录 Credential，关闭证书校验后，伪造的服务器可以获取它。

**首次连接的收发顺序**（`id`、`clientId` 为本次连接的动态值，以占位符表示；帧内容为脱敏节选，并非完整帧）：

| 步骤 | 方向 | 帧内容（脱敏节选） |
|------|------|--------------------|
| 握手 | 发送 | `[{"id":"<请求 ID>","version":"1.0","minimumVersion":"1.0","channel":"/meta/handshake","supportedConnectionTypes":["websocket","long-polling","callback-polling"],"advice":{"timeout":60000,"interval":0}}]` |
| 握手成功 | 接收 | `[{"channel":"/meta/handshake","successful":true,"clientId":"<动态 clientId>","version":"1.0","minimumVersion":"1.0","id":"<请求 ID>"}]` |
| 订阅 | 发送 | `[{"id":"<请求 ID>","channel":"/meta/subscribe","subscription":"/im/<当前账号 UID>","clientId":"<动态 clientId>"}]` |
| 首次持续连接 | 发送 | `[{"id":"<请求 ID>","channel":"/meta/connect","connectionType":"websocket","advice":{"timeout":0},"clientId":"<动态 clientId>"}]` |
| 持续连接结果 | 接收 | `[{"channel":"/meta/connect","successful":true,"advice":{"interval":0,"timeout":170000,"reconnect":"retry"},"id":"<请求 ID>"}]` |

订阅成功后，客户端继续发送不带 `advice` 的 `/meta/connect`。服务器推送业务事件时，帧的 `channel` 为 `/im/<当前账号 UID>`，`data` 包含 `sub_type`、`push_did`、`type`、`info`。

**群聊事件字段**：当日加载的官方脚本 [`app.48f8ddda.js`](https://h5.sinaimg.cn/m/pcweibochat/js/app.48f8ddda.js) 以 `data.type == "groupchat"` 识别群聊事件，从 `data.info.gid` 读取群 gid，从 `data.info.id` 读取消息 ID，并读取 `content`、`media_type`、`time`、`fids`、`annotations` 等字段更新界面。这些字段来自官方脚本的处理逻辑；本次观察到了业务推送帧，但没有捕获到完整的 `groupchat` 实帧，因此这里不提供伪造的原始响应，也不保证推送字段与 `query_messages.json` 完全一致。

**本项目的处理方式**：

- `GroupPushApi` 负责连接、Bayeux 协议，并把原始 `data` 发布为 Spring 事件（`GroupPushEvent`）；它不读取群配置，也不保存消息。
- `GroupPushApi` 仅在 `websocket_gray` 为真时连接；Credential 缺失时关闭连接；Credential 变化或超过 200 秒未收到帧时重连。
- `SyncTask` 每 1 分钟通过 `ChatService` 请求开启或维持连接；异步接收 `GroupPushEvent`，仅对开启了自动同步的群的 `groupchat` 事件调用 `ChatService.saveIncremental(gid)`。
- 无论 WebSocket 是否已连接，`SyncTask` 都按 `weibo.chat.sync-group-fixed-delay`（默认 1 分钟）定时增量拉取开启了自动同步的群。
- 本地消息只来自 `query_messages.json`，推送字段不直接写入本地消息库。

## 群聊消息翻页

**请求**

| 参数 | 值 | 说明 |
|------|-----|------|
| Method | GET | |
| URL | https://api.weibo.com/webim/groupchat/query_messages.json | |
| id | 4761715839862414 | 群 gid（contacts 响应的 user.id） |
| count | 50 | 固定 |
| max_mid | 第 1 页不传；第 2 页为 5319836654896760 | 上一页的 messages[0].id |
| convert_emoji | 1 | 固定 |
| query_sender | 1 | 固定 |
| source | 209678993 | 固定 |
| t | 1783844551087 | 当前毫秒时间戳 |
| Referer | https://weibo.com/ | |

**响应**

| 字段 | 说明 | 示例值（第 1 页） |
|------|------|--------|
| result | true 表示成功 | true |
| messages | 消息列表，按从旧到新排列 | [...] |
| messages[].id | 消息 id；取 messages[0].id 作为下一页 max_mid | 5319836654896760 |
| messages[].gid | 群 gid | 4761715839862414 |
| messages[].type | 消息类型 | 321 |
| messages[].from_uid | 发送者 uid | 1872678284 |
| messages[].content | 消息内容 | "上面这家好像涨了几倍的价格了..." |
| messages[].media_type | 0=文本，1=图片，10=视频，14=链接分享，15=动画表情 | 0 |
| messages[].time | 发送时间（秒级时间戳） | 1783831359 |
| ts | 服务器时间戳 | 1783844550 |

**原始响应：第 1 页**

```json
{
  "result": true,
  "messages": [
    {
      "id": 5319836654896760,
      "gid": 4761715839862414,
      "type": 321,
      "from_uid": 1872678284,
      "content": "上面这家好像涨了几倍的价格了，可以找其它吡虫啉替代。",
      "media_type": 0,
      "time": 1783831359
    }
  ],
  "ts": 1783844550
}
```

**原始响应：第 2 页**（max_mid=5319836654896760）

```json
{
  "result": true,
  "messages": [
    {
      "id": 5319808603393784,
      "gid": 4761715839862414,
      "type": 321,
      "from_uid": 2706566322,
      "content": "这女孩太厉害了，我估计即使是拉拉姐也得甘拜下风",
      "media_type": 0,
      "time": 1783824671
    }
  ],
  "ts": 1783844550
}
```

（两页原始均为 50 条，此处各保留第 1 条即最旧一条，其 id 用作下一页的 max_mid，且只保留部分字段）

**说明**

- 不传 max_mid 时返回最新一批。
- 每页 messages 按从旧到新排列：messages[0] 最旧，messages[-1] 最新。
- 翻页时把本页 messages[0].id 作为下一页的 max_mid，返回比它更早的消息；messages 为空表示翻到底。
- 图片和视频消息的媒体文件通过 fid + msget 下载，详见“群聊媒体文件下载”。

## 群聊媒体文件下载

**请求**

| 参数 | 值 | 说明 |
|------|-----|------|
| Method | GET | |
| URL | https://upload.api.weibo.com/2/mss/msget | |
| fid | 5319791961442994 | 文件 id，见下方说明 |
| source | 209678993 | 固定 |
| imageType | origin | 仅图片消息附加：origin（原图，默认）、compress（压缩图）；视频封面图不传 |
| Origin | https://web.im.weibo.com | |
| Referer | https://web.im.weibo.com/ | |

**响应**

| 字段 | 说明 | 示例值 |
|------|------|--------|
| Content-Type | 图片为 image/jpeg 或 image/png，视频为 video/mpeg4 | image/jpeg |
| Content-Length | 文件大小（字节） | 5442983 |
| Content-Disposition | 附件文件名，含原始文件名和时间戳 | attachment;filename="1783820702000.jpg" |
| 响应体 | 二进制文件数据 | （省略，5442983 字节） |

**说明**

图片、视频和视频封面图都通过 fid + msget 下载，无翻页。实测三种场景：

| 场景 | fid 来源 | Content-Type | 文件名 |
|------|----------|--------------|--------|
| 图片（media_type=1） | 消息 fids[0] | image/png 或 image/jpeg | - |
| 视频（media_type=10） | 消息 fids[0] | video/mpeg4 | 含 .mp4 |
| 视频封面图 | 消息 annotations.video_pic_fid | image/jpeg | 含 .jpg |

## 群聊发送媒体总览

```mermaid
flowchart LR
    subgraph Image["发送图片"]
        I1["fileplatform/init.json<br/>→ fileToken、分片大小"] --> I2["uploadx.json 分片上传<br/>→ 最后一片返回 fid"]
        I2 --> I3["send_message.json<br/>media_type=1，fids=图片 fid"]
    end
    subgraph Video["发送视频"]
        V1["uploadx.json 上传封面图<br/>→ 封面 fid"] --> V2["multimedia/init.json<br/>→ fileToken、auth"]
        V2 --> V3["up.video.weibocdn.com 分片上传<br/>→ 视频 fid"]
        V3 --> V4["send_message.json<br/>media_type=10，fids=视频 fid<br/>video_pic_fid=封面 fid"]
    end
```

发送成功后，query_messages 返回的消息以 fids[0] 保存图片或视频的 fid；视频消息另以 annotations.video_pic_fid 保存封面图 fid。以下实测的目标均为测试群 LinkNow（gid=5046020575330655）。

## 群聊发送图片：初始化文件

**请求**

| 参数 | 值 | 说明 |
|------|-----|------|
| Method | POST | application/x-www-form-urlencoded |
| URL | https://api.weibo.com/webim/fileplatform/init.json | |
| extprops | {"uploadType":3,"recipientId":5046020575330655} | recipientId 为群 gid，uploadType=3 表示群聊 |
| length | 630 | 文件字节数 |
| name | linknow-api-test.png | 原始文件名 |
| type | dm_attachment_pic | 图片固定 |
| md5 | 42509cffa005422b1ca82fb76ff6d4e7 | 整个文件的 MD5 |
| check | 42509cffa005422b1ca82fb76ff6d4e7 | 与 md5 相同 |
| source | 209678993 | 固定 |
| Referer | https://api.weibo.com/chat | |

**响应**

| 字段 | 说明 | 示例值 |
|------|------|--------|
| fileToken | 本次上传的动态令牌，供 uploadx 使用 | （省略） |
| length | 分片大小，单位 KB | 1024 |
| urlTag | 上传节点标识 | 1 |

**原始响应**

```json
{
  "fileToken": "<动态上传令牌>",
  "length": 1024,
  "urlTag": 1
}
```

**说明**

先计算整张图片的 MD5，再初始化。fileToken 仅用于本次上传，文档不记录真实值。

## 群聊发送图片：上传文件

**请求**

| 参数 | 值 | 说明 |
|------|-----|------|
| Method | POST | multipart/form-data |
| URL | https://api.weibo.com/webim/uploadx.json | |
| source（query） | 209678993 | 固定 |
| is_chunk（query） | 1 | 启用分片上传 |
| file | （图片二进制） | plupload 生成的文件字段 |
| filetoken | &lt;动态上传令牌&gt; | 来自 fileplatform/init.json |
| startloc | 0 | 当前分片起始偏移：首片为 0，之后由客户端累加已上传字节数 |
| selectId | 5046020575330655 | 群 gid |
| source（form） | 209678993 | 固定 |
| filelength／filecheck／percent | 空字符串 | 网页端固定附带 |
| Referer | https://api.weibo.com/chat | |

**响应**

| 字段 | 说明 | 示例值 |
|------|------|--------|
| fid | 图片文件 id，发送消息时作为 fids | 5326071291448867 |

**原始响应**

```json
{"fid":5326071291448867}
```

**说明**

分片大小取自初始化响应，实测为 1024 KB；630 字节的测试图只有 1 个分片。multipart 边界、文件名、chunk、chunks 等字段由 plupload 自动生成，上表只列核心业务字段。

分片上传实测（2.5 MB 图片，分片 1024 KB，共 3 片）：

- **中间分片**响应 `{"succ":true}`，不含 offset 和 fid。微博不回传 offset，下一片的 `startloc` 由客户端累加上一片字节数得到。
- **最后一片**响应 `{"fid":<图片文件 id>}`，与单片上传一致；只有最后一片返回 fid。
- **单片超过分片大小**会被拒绝：HTTP 状态仍为 200，body 为 `{"error":"file piece is larger than initialized pieceSplitLength","error_code":20054,"http_code":500,"request":"/fileplatform/upload.json","request_id":"..."}`，只能靠 body 区分成功与失败。

## 群聊发送图片：发送消息

**请求**

| 参数 | 值 | 说明 |
|------|-----|------|
| Method | POST | application/x-www-form-urlencoded |
| URL | https://api.weibo.com/webim/groupchat/send_message.json | |
| annotations | {"webchat":1,"clientid":"&lt;网页会话 clientid&gt;"} | clientid 为网页聊天会话标识 |
| content | 分享图片 | 网页端固定文案 |
| fids | 5326071291448867 | uploadx 响应的 fid |
| id | 5046020575330655 | 群 gid |
| return_detail | 1 | 返回消息详情 |
| media_type | 1 | 图片固定 |
| source | 209678993 | 固定 |
| Referer | https://api.weibo.com/chat | |

**响应**

| 字段 | 说明 | 示例值 |
|------|------|--------|
| result | true 表示发送成功 | true |
| mid／id | 新消息 id | 5326071289614715 |
| gid | 群 gid | 5046020575330655 |
| content | 消息文案 | 分享图片 |
| media_type | 图片为 1 | 1 |
| time／ts | 秒级时间戳 | 1785317812 |

**原始响应**

```json
{
  "from_uid": 1795308214,
  "time": 1785317812,
  "id": 5326071289614715,
  "gid": 5046020575330655,
  "type": 321,
  "content": "分享图片",
  "media_type": 1,
  "result": true,
  "mid": 5326071289614715,
  "ts": 1785317812
}
```

## 群聊发送视频：上传封面图

**请求**

| 参数 | 值 | 说明 |
|------|-----|------|
| Method | POST | multipart/form-data |
| URL | https://api.weibo.com/webim/uploadx.json | |
| source（query） | 209678993 | 固定 |
| gid（query） | 5046020575330655 | 群 gid |
| imageName | （PNG 二进制） | 浏览器从视频生成的封面图 |
| Referer | https://api.weibo.com/chat | |

**响应**

| 字段 | 说明 | 示例值 |
|------|------|--------|
| fid | 视频封面图 fid | 5326071353316787 |
| filename | 服务端文件名 | blob |
| filesize | 封面图字节数 | 18894 |
| extension | 封面图格式 | png |
| thumbnail_60 … thumbnail_600 | 不同尺寸的封面图下载地址 | https://upload.api.weibo.com/2/mss/msget_thumbnail?... |
| http_code | 200 表示成功 | 200 |

**原始响应**

```json
{
  "fid": 5326071353316787,
  "vfid": 5326071353316787,
  "tovfid": 5326071353316787,
  "filename": "blob",
  "filesize": 18894,
  "extension": "png",
  "fidstr": "5326071353316787",
  "is_outofdate": false,
  "flag": 0,
  "thumbnail_600": "https://upload.api.weibo.com/2/mss/msget_thumbnail?fid=5326071353316787&high=600&width=600&gid=5046020575330655&size=600,338",
  "http_code": 200
}
```

**说明**

网页端先从视频提取封面图，再以 imageName 字段上传。返回的 fid 在发送消息时写入 annotations.video_pic_fid，不是视频文件本身的 fid。

## 群聊发送视频：初始化文件

**请求**

| 参数 | 值 | 说明 |
|------|-----|------|
| Method | POST | application/x-www-form-urlencoded |
| URL | https://api.weibo.com/webim/2/multimedia/init.json | |
| extprops | {"uploadType":3,"recipientId":5046020575330655} | recipientId 为群 gid |
| length | 9355 | 视频文件字节数 |
| name | linknow-api-test.mp4 | 原始文件名 |
| type | dm_attachment_video | 视频固定 |
| md5 | 1b5f45f90889d408c7d29f33318ebfc9 | 整个视频的 MD5 |
| check | 1b5f45f90889d408c7d29f33318ebfc9 | 与 md5 相同 |
| mediaprops | 见下方 JSON | 视频属性 |
| source | 209678993 | 固定 |
| Referer | https://api.weibo.com/chat | |

mediaprops 解码后：

```json
{
  "raw_md5": "1b5f45f90889d408c7d29f33318ebfc9",
  "video_type": "dm_video",
  "screenshot": 0,
  "width": 320,
  "height": 180,
  "duration": 2,
  "dm_video_props": {
    "togid": 5046020575330655,
    "touid": 0,
    "gid": 0
  }
}
```

**响应**

| 字段 | 说明 | 示例值 |
|------|------|--------|
| auth | 分片上传的动态鉴权值，用于 X-Up-Auth | （省略） |
| fileToken | 本次视频上传令牌 | （省略） |
| length | 分片大小，单位 KB | 4096 |
| threads | 并发上传线程数 | 1 |
| chunk_retry | 分片重试次数 | 30 |
| chunk_timeout | 分片超时，单位毫秒 | 120000 |
| chunk_read_timeout | 分片读取超时，单位毫秒 | 30000 |
| media_id | 媒体 id | 5326071353245828 |
| request_id | 请求跟踪 id | req_c52674a8ac1947a3839bbfd1157b640a |

**原始响应**

```json
{
  "chunk_slow_speed": 100,
  "auth": "<动态上传鉴权>",
  "chunk_delay": 3000,
  "length": 4096,
  "threads": 1,
  "idc": "ali",
  "chunk_retry": 30,
  "chunk_timeout": 120000,
  "fileToken": "<动态上传令牌>",
  "urlTag": "1",
  "media_id": "5326071353245828",
  "request_id": "req_c52674a8ac1947a3839bbfd1157b640a",
  "chunk_read_timeout": 30000
}
```

**说明**

- 网页端只接受 MP4，实测代码限制为时长小于 5 分钟、文件小于 100 MB。
- screenshot=0 表示浏览器成功提取了封面图；无法提取时为 1，并在上传完成后轮询首帧接口补封面。

## 群聊发送视频：分片上传

**请求**

| 参数 | 值 | 说明 |
|------|-----|------|
| Method | POST | application/octet-stream |
| URL | https://up.video.weibocdn.com/2/multimedia/upload.json | |
| name | linknow-api-test.mp4 | 原始文件名 |
| chunk | 0 | 当前分片序号，从 0 开始 |
| chunks | 1 | 总分片数 |
| source | 209678993 | 固定 |
| filetoken | &lt;动态上传令牌&gt; | multimedia/init 响应的 fileToken |
| startloc | 0 | 当前分片起始偏移 |
| selectId | 5046020575330655 | 群 gid |
| check | 1b5f45f90889d408c7d29f33318ebfc9 | 整个文件的 MD5 |
| sectioncheck | 1b5f45f90889d408c7d29f33318ebfc9 | 当前分片的 MD5；单分片时与 check 相同 |
| filelength／filecheck／percent | 空字符串 | 网页端固定附带 |
| X-Up-Auth | &lt;动态上传鉴权&gt; | multimedia/init 响应的 auth，禁止持久化 |
| Origin | https://api.weibo.com | 跨域上传，由浏览器自动附加 |
| Referer | https://api.weibo.com/ | |
| Cookie | 官方网页端抓包中未记录 | |
| 请求体 | 当前视频分片二进制 | 非 multipart |

**响应**

| 字段 | 说明 | 示例值 |
|------|------|--------|
| fid | 视频文件 fid，发送消息时作为 fids | 5326071357508212 |
| HTTP 状态 | 200 表示当前分片上传成功 | 200 |

**原始响应**

```json
{"fid":5326071357508212}
```

**说明**

- 实测 9355 字节的视频只有 1 个分片。
- 浏览器网络面板中的响应正文因缓存淘汰未能直接读取；但网页端上传完成回调必须从 JSON 响应读取 fid，且随后的 send_message 实际使用了 fid=5326071357508212，因此响应结构由前端实现与后续请求共同确认。
- 多分片时，sectioncheck 使用当前分片的 MD5；本项目按已上传字节数累加 startloc，与图片分片上传的实测行为一致。

## 群聊发送视频：发送消息

**请求**

| 参数 | 值 | 说明 |
|------|-----|------|
| Method | POST | application/x-www-form-urlencoded |
| URL | https://api.weibo.com/webim/groupchat/send_message.json | |
| annotations | {"video_pic_fid":5326071353316787,"webchat":1,"clientid":"&lt;网页会话 clientid&gt;"} | video_pic_fid 为封面图 fid |
| content | 分享视频 | 网页端固定文案 |
| fids | 5326071357508212 | 视频分片上传响应的 fid |
| id | 5046020575330655 | 群 gid |
| return_detail | 1 | 返回消息详情 |
| media_type | 10 | 视频固定 |
| source | 209678993 | 固定 |
| Referer | https://api.weibo.com/chat | |

**响应**

| 字段 | 说明 | 示例值 |
|------|------|--------|
| result | true 表示发送成功 | true |
| mid／id | 新消息 id | 5326071357511649 |
| gid | 群 gid | 5046020575330655 |
| content | 消息文案 | 分享视频 |
| media_type | 视频为 10 | 10 |
| time／ts | 秒级时间戳 | 1785317828 |

**原始响应**

```json
{
  "from_uid": 1795308214,
  "time": 1785317828,
  "id": 5326071357511649,
  "gid": 5046020575330655,
  "type": 321,
  "content": "分享视频",
  "media_type": 10,
  "result": true,
  "mid": 5326071357511649,
  "ts": 1785317828
}
```

## 群聊消息表态（添加、取消与官方配置）

2026-12-12 核对微博网页版群聊脚本（`h5.sinaimg.cn/m/pcweibochat/js/app.15b59f04.js`），并仅在授权测试群 `LinkNow`（`gid = 5046020575330655`）实测了添加、多表态叠加、查询与取消清理全流程；完整调研记录见 `docs/research/weibo-chat-attitudes.md`。

| 操作 | 方法 | 微博接口 | 参数 |
| --- | --- | --- | --- |
| 查询群聊主配置（含官方表态清单） | POST | `https://api.weibo.com/webim/query_primary_info.json` | 表单 `source=209678993` |
| 添加／取消群聊消息表态 | POST | `https://api.weibo.com/webim/groupchat/attitude.json` | 表单 `gid=<群 ID>&mid=<消息 ID>&attitude=<表态名>&type=<1 添加 / 2 取消>&source=209678993` |

- 请求头复用 `HEADERS_WEBIM_SEND`（User-Agent 与 `Referer: https://api.weibo.com/chat`，不发送 `Origin`），以 `application/x-www-form-urlencoded` 表单携带 Cookie 发送。
- `attitude` 为不含方括号的表态名称（如 `good`、`鼓掌`、`太开心`）；`query_primary_info.json` 的 `attitude_config.attitudes` 共返回 25 项。
- 官方网页端读取表态配置时以 POST 调用 `query_primary_info.json`；本项目建立 WebSocket 前以 GET 调用同一接口（见“群聊 WebSocket 推送”）。

实测响应示例：

```json
{
  "result": true,
  "ts": 1797078857
}
```

- 同一条消息可以叠加多个不同表态；写入后可通过 `query_messages.json` 的 `attitude_info.attitudes`（`name`、`count`、`selected`）读到最新状态。
- 登录失效时返回 `error_code = 21301`。
- 本地后端通过 `GET /chat/attitudes`（只读查询）与 `POST /chat/attitudes`（参数 `gid`、`mid`、`attitude`、`selected`，成功返回 HTTP 204）提供统一接口，不修改本地 SQLite 消息表。
