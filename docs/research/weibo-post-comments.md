# 微博评论、楼中楼与评论点赞调研

调研日期：2026-12-12

## 结论与范围

### 微博接口

- `GET https://weibo.com/ajax/statuses/buildComments`：拉取一级评论（`fetch_level=0`）与二级楼中楼回复（`fetch_level=1`）。
- `POST https://weibo.com/ajax/statuses/updateLike`／`destroyLike`：对一级评论和二级回复执行点赞／取消点赞，表单字段为 `object_id=<评论数字 ID>&object_type=comment`。

### 用户已确认的需求范围

- 仅针对“本地微博”页外层微博卡片，在线按需拉取评论，不写入本地数据库，不修改本地已抓微博的 `comments_count`。
- 在微博卡片下方原地展开评论区，按热度排序（`flow=0`）。
- 一级评论下展示接口附带的预览回复，点击“共 N 条回复”后再分页展开楼中楼。
- 支持一级评论与楼中楼的真实点赞和取消点赞。
- 展示评论者头像、昵称、认证标记、作者标识、“博主赞过”标签、时间、IP 属地、微博表情、评论配图（点击查看大图）。
- 卡片未展开时展示最新评论数（见下文“最新评论数复用”）；展开评论区时以 `buildComments` 的 `total_number` 同步更新。
- Java 与 Rust 两个后端同步实现，前端统一对接 `/post/...` 业务接口。

## 一方来源

- [微博根页](https://weibo.com/)：携带现有 Credential 请求，引用的主包脚本为 `https://h5.sinaimg.cn/m/weibo-pro-next/assets/index-DflvFeEi.js`（长度 6,866,158 字符）。
- [评论列表接口](https://weibo.com/ajax/statuses/buildComments)：对本地数据库中多条已有微博执行只读 GET 实测，验证一级评论、预览楼中楼、二级楼中楼分页与评论配图结构。
- 本次调研未发起任何真实评论点赞写入请求：评论点赞契约来自一方主包静态代码证据，复用已验证的 `XSRF-TOKEN` 写入链路。

## 评论与楼中楼查询契约

### 一级评论

```http
GET https://weibo.com/ajax/statuses/buildComments?flow=0&is_reload=1&id=<postId>&is_show_bulletin=2&is_mix=0&count=20&uid=<postUid>&fetch_level=0&locale=zh-CN
```

翻页时追加 `max_id=<cursor>`，取值来自上一页响应根层的 `max_id`。

关键响应字段（实测 HTTP 200，根层 `ok == 1`）：

- `total_number`：当前微博总评论数。
- `max_id`：下一页游标，可能为 15–16 位非评论 ID 游标值，必须以字符串／长整型原样透传；`0` 表示没有更多数据。
- `data`：一级评论数组，每项包含：
  - `idstr`／`id`：评论数字 ID（16 位数字，对外契约使用字符串，避免 JS 数值精度问题）。
  - `rootidstr`／`rootid`：所属一级评论 ID。
  - `text`、`text_raw`：HTML 富文本（含 `face.t.sinajs.cn` 表情 `<img>` 与 `@用户` 链接）与纯文本。
  - `created_at`：微博时间字符串（`EEE MMM dd HH:mm:ss Z yyyy`）。
  - `source`：IP 属地文本（实测为省份／地区名，如 `四川`、`上海`）。
  - `liked`：布尔值，当前登录账号是否已赞。
  - `like_counts`（部分子评论同时返回 `like_count`）：点赞数；主包按 `like_counts || like_count || 0` 读取。
  - `isLikedByMblogAuthor`：布尔值，是否“博主赞过”。
  - `user`：`id`、`screen_name`、`avatar_large`／`profile_image_url`、`profile_url`、`verified`。
  - `comments`：附带的预览楼中楼数组（通常 0～2 条）；`total_number` 为该一级评论下楼中楼总数。
  - `url_struct`：评论配图承载数组。带图项包含 `pic_ids` 与 `pic_infos[pid]`（含 `thumbnail`、`bmiddle`、`large`、`woriginal` 的 `url`、`width`、`height`，宽高可能为数字或数字字符串）。多图评论中不同 `url_struct` 项可能重复引用同一 `pid`，解析时需按 `pid` 去重。

### 二级回复（楼中楼）

```http
GET https://weibo.com/ajax/statuses/buildComments?flow=0&is_reload=1&id=<rootCommentId>&is_show_bulletin=2&is_mix=1&fetch_level=1&max_id=<cursor>&count=20&uid=<postUid>&locale=zh-CN
```

- 响应根层结构与一级评论一致（`ok`、`total_number`、`max_id`、`data`）。
- `reply_comment`：被回复评论对象（含 `idstr`／`id` 与 `user`）。
- 回复非一级楼主时，`text` 通常以 `回复<a ...>@昵称</a>:` 开头。

## 评论点赞与取消点赞契约：静态证据

一方主包 `index-DflvFeEi.js`（字符偏移约 3,549,820 与 4,462,070）中，一级评论（`cmt`）与二级回复（`replyCmt`）使用完全相同的写入端点与参数：

| 项目 | 观察结果 |
| --- | --- |
| 评论点赞 | `POST https://weibo.com/ajax/statuses/updateLike` |
| 取消评论点赞 | `POST https://weibo.com/ajax/statuses/destroyLike` |
| 表单参数 | `object_id=<评论数字 ID 字符串>&object_type=comment`（`application/x-www-form-urlencoded`） |
| 成功判据 | HTTP `200` 且响应 JSON 根层 `ok > 0` |
| XSRF 与风控 | 复用现有 `GET https://weibo.com/` 获取 `XSRF-TOKEN`／`WBPSESS`，携带 `Origin: https://weibo.com` 与 `X-XSRF-TOKEN`；错误码 `20062`、`20067` 提示安全验证 |

## 最新评论数复用

- `GET https://weibo.com/ajax/statuses/show?id=<postId>&locale=zh-CN` 响应根层除 `attitudes_status` 与 `attitudes_count` 外，同样包含 `comments_count`。
- 将其作为可选整数 `commentsCount` 随 `GET /post/like` 一并返回：不增加每卡片的远程请求数即可展示最新评论数，且不修改本地 SQLite 中的 `posts.comments_count`。

## 本地接口（据当前代码补充）

Java（`PostController` → `PostService` → `PostCommentApi`）与 Rust（`backend/rust/src/post.rs`）行为一致：

| 本地接口 | 参数 | 说明 |
| --- | --- | --- |
| `GET /post/comments` | `mblogId`、`maxId`（可选）、`count`（默认 20，范围 1–50） | 由本地记录解析微博数字 ID 与博主 UID 后请求一级评论 |
| `GET /post/commentReplies` | `mblogId`、`rootCommentId`、`maxId`（可选）、`count`（同上） | 楼中楼分页；未传 `maxId` 时向微博发送 `max_id=0` |
| `POST /post/commentLike` | `commentId`、`liked` | 成功返回 HTTP 204 |

- 查询返回 `items`、`total`、`nextMaxId`、`hasMore`；当前页为空、微博 `max_id` 不大于 0，或首页已返回的一级评论数与各条 `replyCount` 之和（楼中楼为已返回回复数）达到 `total` 时，`nextMaxId` 为空且 `hasMore` 为 `false`。
- 上游分页边界补充（2026-12-13 实测）：微博 `buildComments`（`flow=0`）在最后一页仍经常返回非 0 的 `max_id`（下一页返回空数组与 `max_id=0`），且大贴中间页可能因过滤返回少于 `count` 条评论（如 19 条后仍有后续页）；因此不能简单用 `items.length < count` 判定无更多，需由首页后端与多页前端按累计条数对比 `total` 提前结束，并对因审核／折叠导致 `total` 虚高的空尾页展示终态提示。
- 参数非法返回 HTTP 400；微博返回 `20062`／`20067` 时返回 HTTP 502，并提示前往微博网页版完成安全验证。
- 评论配图只接受 `*.sinaimg.cn` 地址并经 `/chat/image` 代理；`url_struct` 中没有图片时回退读取 `pic` 字段。
- 评论配图归属边界补充（2026-12-13 实测）：楼中楼直接回复带图一级评论时，微博会把父评论的 `url_struct` 拷贝到子回复对象中（子回复自身 `pic_num = 0`、`mix_media_ids = null`，且 `url_struct[].vip_gif.comment_id` 指向父评论 ID）；真正自带配图的楼中楼则具备 `pic_num > 0`、`vip_gif.comment_id == 自身 ID` 与自身 `short_url`。Java 与 Rust 双端均在 `pic_num == 0` 且无 `pic` 对象时跳过配图，并逐项校验 `url_struct` 归属（`vip_gif.comment_id` 或 `mix_media_ids` / `text_raw` 中的 `short_url`），避免父图泄漏到纯文字回复中，同时保留楼中楼自身配图。
- `/weibo/blog/comments`、`/weibo/blog/commentReplies` 与 `/weibo/blog/commentLike` 仅作底层接口测试入口。
