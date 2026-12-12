# HTTP Range 与群视频流

本文说明 HTTP Range 的协议含义，以及本项目群视频接口如何处理它：

```http
GET /chat/media?gid={gid}&mid={mid}&variant=video
```

协议依据：[RFC 9110 第 14 章：Range Requests](https://www.rfc-editor.org/rfc/rfc9110.html#section-14)。

代码细节以 Java 后端为准（路径前缀 `backend/java/src/main/java/xyz/fz/weibo/`）；Rust 后端的对应实现位于 `backend/rust/src/media.rs`。

| 层次 | 文件 | 职责 |
| --- | --- | --- |
| HTTP 入口 | `controller/ChatController.java` | 按有无 `Range` 分流，校验上游分片，设置下游状态码与响应头，流式写出 |
| 业务校验 | `service/chat/ChatService.java` | 校验群和消息，确认是视频消息，取得媒体引用 |
| 上游接口 | `api/GroupMediaApi.java` | 把请求头合并后转发给微博媒体下载接口 |
| HTTP 客户端 | `client/WeiboHttpClient.java` | 用 `RestTemplate.execute` 流式读取微博响应 |
| 接口样例 | [`raws/CHAT_API.http`](CHAT_API.http) | 手动发送完整视频请求和 Range 请求 |
| 回归测试 | `backend/java/src/test/java/xyz/fz/weibo/controller/ChatControllerTest.java` | 覆盖 `200`、`206`、`416`、各种 Range 写法和连接中断 |

## 1. Range 解决什么问题

不带 `Range` 的 `GET` 请求整个资源。视频有 100 MB 时，即使用户只想从中间播放，服务器也要从头传输。`Range` 让客户端只请求其中一段字节：

```http
GET /chat/media?gid=101&mid=100&variant=video HTTP/1.1
Range: bytes=0-1048575
```

两端都包含在内，长度为 `1048575 - 0 + 1 = 1048576` 字节（1 MiB）。

Range 描述的是**字节位置，不是时间**。“跳到第 30 秒”由浏览器根据视频元数据和索引换算成字节范围。

服务器可以忽略 `Range` 直接返回完整的 `200`，但支持 Range 能显著提升大文件的随机访问和断点恢复效率。

## 2. 响应结果

| 场景 | 状态码 | 关键响应头 |
| --- | --- | --- |
| 不带 Range | `200 OK` | `Content-Length` = 完整长度；`Accept-Ranges: bytes`；不带 `Content-Range` |
| 合法 Range | `206 Partial Content` | `Content-Range: bytes 起点-终点/完整长度`；`Content-Length` = 分片长度 |
| 起点超出资源长度 | `416 Range Not Satisfiable` | `Content-Range: bytes */完整长度` |
| Range 格式错误或包含多个范围 | `400 Bad Request` | - |
| 上游响应无法证明是所请求的分片 | `502 Bad Gateway` | - |

以完整视频 `10000000` 字节为例：

```http
HTTP/1.1 206 Partial Content
Content-Type: video/mp4
Content-Length: 1048576
Content-Range: bytes 0-1048575/10000000
Accept-Ranges: bytes
```

```http
HTTP/1.1 416 Range Not Satisfiable
Content-Range: bytes */10000000
Accept-Ranges: bytes
```

要点：

- [`206`](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.3.7) 是成功响应，分片长度必须等于 `终点 - 起点 + 1`。
- [`416`](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.5.17) 中的 `*` 表示没有可返回的范围，斜杠后是完整长度。
- `502`：本项目是微博媒体源前面的网关。上游缺少有效的 `Content-Range`、起止位置与请求不符、`Content-Length` 不等于 `end - start + 1`，或长度探测结果不合法时，Controller 抛出 `WeiboException`，由全局异常处理映射为 `502`，不会伪装成 `206`。

## 3. Range 的写法

假设完整长度为 `1000` 字节（下标 `0` 到 `999`）：

| 写法 | 含义 | 实际范围 |
| --- | --- | --- |
| `bytes=100-199` | 指定起点和终点 | `100-199`，共 100 字节 |
| `bytes=800-` | 从起点到末尾 | `800-999`，共 200 字节 |
| `bytes=-200` | 最后 200 字节 | `800-999`，共 200 字节 |

协议还允许一次请求多个范围（如 `bytes=0-99,200-299`），响应需使用 `multipart/byteranges`。本项目只接受单个范围：`HttpRange.parseRanges` 解析出的数量不是 `1` 时返回 `400`。

## 4. 整体流程

```mermaid
flowchart TD
    A["GET /chat/media"] --> B{"variant = video？"}
    B -- 否 --> C["其他 variant：图片、文件、微博视频等"]
    B -- 是 --> D{"带 Range？"}

    D -- 否 --> E["ChatService 校验视频消息<br/>向微博请求完整视频"]
    E --> F{"上游有 Content-Length？"}
    F -- 否 --> Err502["502"]
    F -- 是 --> R200["200<br/>Content-Length · Accept-Ranges"]

    D -- 是 --> G{"格式正确且只有一个范围？"}
    G -- 否 --> Err400["400"]
    G -- 是 --> H{"后缀范围 bytes=-N？"}
    H -- 是 --> I["先请求 bytes=0-0 探测完整长度<br/>换算为绝对起止位置"]
    H -- 否 --> J
    I --> J["ChatService 校验视频消息<br/>把 Range 转发给微博"]
    J --> K{"上游响应"}
    K -- "416，或忽略越界 Range 返回完整内容" --> R416["416<br/>Content-Range: bytes */完整长度"]
    K -- "分片与请求一致" --> R206["206<br/>Content-Range · Content-Length · Accept-Ranges"]
    K -- "缺失或矛盾" --> Err502

    R200 --> S["8 KiB 缓冲区流式写给浏览器"]
    R206 --> S
```

## 5. 实现要点

### 5.1 同一个 URL，按请求头分流

`ChatController.queryMessageMedia` 读取可选的 `Range` 请求头：

```java
@RequestHeader(value = HttpHeaders.RANGE, required = false) String rangeHeader
```

- `variant` 不是 `video`：走其他媒体逻辑。
- `variant=video` 且无 `Range`：流式返回完整视频。
- `variant=video` 且有 `Range`：进入 `streamMessageVideoRange`。

因此不需要单独的 `/video/range` 接口。

### 5.2 业务校验不受 Range 影响

`ChatService.streamMessageVideo` 在访问媒体源前：

1. 校验 `gid`；
2. 按 `gid + mid` 查找本地消息；
3. 用 `messageMapper.isVideo` 确认是视频消息；
4. 从消息的 `fid` 取得媒体引用；
5. 调用 `GroupMediaApi.stream`。

Range 只改变传输的字节范围。

### 5.3 由微博媒体源切片

Controller 用 `HttpRange.parseRanges` 解析后，把标准化的 Range 传给 Service：

```java
upstreamHeaders.setRange(ranges);
chatService.streamMessageVideo(gid, mid, upstreamHeaders, ...);
```

`GroupMediaApi.stream` 合并请求头，`WeiboHttpClient.getForStream` 发出上游 `GET`。本项目不先下载完整视频再切片，而是让微博直接返回所需分片，减少无效流量。

### 5.4 校验上游分片

网关不能看到上游返回了字节就声称是 `206`。代码解析上游的 `Content-Range: bytes start-end/total`，检查：

1. `start` 等于请求范围按完整长度算出的起点；
2. `end` 等于对应的终点；
3. 上游 `Content-Length` 等于 `end - start + 1`。

全部成立才向浏览器返回 `206`。即使上游用了非标准的 `200 + Content-Range`，也会规范化为标准的 `206`。

上游忽略 Range、返回完整内容时：

- 若请求起点已超出上游 `Content-Length`，规范化为 `416`；
- 否则无法证明响应体就是所需分片，返回 `502`。

### 5.5 后缀 Range 需要探测长度

`bytes=-200` 必须先知道完整长度才能算出起点。`probeVideoLength` 先向媒体源请求 `Range: bytes=0-0`，期望得到：

```http
Content-Range: bytes 0-0/1000
Content-Length: 1
```

取得完整长度 `1000` 后，把 `bytes=-200` 换算为 `bytes=800-999`。只有后缀 Range 会多出这一次请求。

### 5.6 流式传输

`streamUntilClientDisconnects` 用 `8192` 字节缓冲区循环转发：

```text
微博响应 InputStream → 8 KiB 缓冲区 → 浏览器 OutputStream
```

服务端无需把整个视频读入 `byte[]`，内存占用只是固定大小的缓冲区。

## 6. 拖动播放与连接中断

```mermaid
sequenceDiagram
    participant U as 用户
    participant B as 浏览器 video
    participant C as ChatController
    participant W as 微博媒体源

    B->>C: Range: bytes=0-
    C->>W: 转发 Range
    W-->>C: 第一个分片
    C-->>B: 206，持续写出

    U->>B: 拖动进度条
    B-xC: 取消旧请求
    B->>C: Range: bytes=N-
    C->>W: 转发 Range
    W-->>C: 新位置的分片
    C-->>B: 206，继续播放
```

拖动后旧分片已无价值，浏览器会取消旧请求。此时向旧响应写数据会抛出 `IOException`，这是正常控制流，不是视频源故障。

响应头和部分响应体此时已经发出，无法再改写状态码。因此 `streamUntilClientDisconnects` 对传输中的 `IOException` 一律停止传输并记录 warn 日志：

- 浏览器断开（`output.write` 失败）：正常结束。
- 微博上游中断（`input.read` 失败）：同样停止并记录日志，浏览器只会收到不完整的响应体。

## 7. 如何测试

[`raws/CHAT_API.http`](CHAT_API.http) 提供两条请求：

```http
### 完整视频
GET {{host}}/chat/media?gid={{videoGid}}&mid={{videoMid}}&variant=video

### 前 1 MiB
GET {{host}}/chat/media?gid={{videoGid}}&mid={{videoMid}}&variant=video
Range: bytes=0-1048575
```

执行 Range 请求时检查：

- 状态码为 `206`；
- `Content-Range` 与请求范围一致；
- `Content-Length` 等于 `end - start + 1`；
- `Accept-Ranges` 为 `bytes`。

自动化覆盖见 `ChatControllerTest` 中以 `video_` 开头的测试。

## 8. 当前实现的边界

**支持**

- 完整视频的 `200` 流式响应；
- 单个闭区间（`bytes=0-1023`）、开放尾区间（`bytes=1024-`）、后缀区间（`bytes=-1024`）；
- 合法分片返回 `206`，越界分片返回 `416`；
- 浏览器取消旧请求时正常停止传输。

**不支持**

- 多范围的 `multipart/byteranges` 响应；
- `If-Range`、`ETag`、`Last-Modified` 条件请求；
- 本地视频文件的随机读取（视频字节始终来自微博媒体源）；
- 上游忽略合法 Range 时由本项目下载完整视频后自行切片。

这些都不是浏览器播放所必需的，因此当前选择“单 Range、上游切片、下游流式转发”的最小实现。

## 9. 常见误区

1. **`Range` ≠ `Content-Range`**：前者是请求头，后者是 `206`／`416` 中描述结果的响应头。
2. **`206` 不是错误**：它表示 Range 请求成功。
3. **末尾位置是包含的**：`bytes=0-9` 是 10 字节。
4. **`206` 的 `Content-Length` 是分片长度**：完整长度在 `Content-Range` 的斜杠后。
5. **Range 用字节，不用秒**：时间到字节的换算由浏览器和视频格式决定。
6. **[`Accept-Ranges: bytes`](https://www.rfc-editor.org/rfc/rfc9110.html#section-14.3) 只是能力提示**：本次结果要看状态码和 `Content-Range`。
7. **拖动时旧连接断开是正常现象**：浏览器在丢弃不再需要的分片。

## 10. 一句话总结

```text
同一个视频 URL + 没有 Range = 完整视频，返回 200
同一个视频 URL + 合法 Range = 指定字节，返回 206
同一个视频 URL + 越界 Range = 没有这段字节，返回 416
```

本项目在此之上多做一步：把 Range 转发给微博媒体源，严格核对上游分片，再把可信的字节流和规范化的响应头交给浏览器。
