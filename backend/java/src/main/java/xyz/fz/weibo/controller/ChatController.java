package xyz.fz.weibo.controller;

import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpRange;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RequestPart;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;
import xyz.fz.weibo.client.exception.WeiboException;
import xyz.fz.weibo.domain.Group;
import xyz.fz.weibo.domain.GroupAutoCaptureState;
import xyz.fz.weibo.domain.GroupListView;
import xyz.fz.weibo.domain.MediaBinary;
import xyz.fz.weibo.domain.MessageBriefResult;
import xyz.fz.weibo.domain.MessageCursorResult;
import xyz.fz.weibo.domain.MessageQueryResult;
import xyz.fz.weibo.domain.SaveResult;
import xyz.fz.weibo.exception.InvalidRequestException;
import xyz.fz.weibo.model.response.GroupMessagesResponse;
import xyz.fz.weibo.service.chat.ChatService;
import xyz.fz.weibo.service.chat.ImageProxyService;

@RestController
@RequestMapping("/chat")
public class ChatController {

    private static final Logger log = LoggerFactory.getLogger(ChatController.class);
    private static final ZoneId REQUEST_TIME_ZONE = ZoneId.of("Asia/Shanghai");
    private static final Pattern CONTENT_RANGE_PATTERN =
            Pattern.compile("bytes (\\d+)-(\\d+)/(\\d+)");
    private static final Pattern UNSATISFIED_CONTENT_RANGE_PATTERN =
            Pattern.compile("bytes \\*/(\\d+)");
    private static final Pattern SUFFIX_RANGE_PATTERN = Pattern.compile("bytes=-\\d+");

    private final ChatService chatService;
    private final ImageProxyService imageProxyService;

    public ChatController(ChatService chatService, ImageProxyService imageProxyService) {
        this.chatService = chatService;
        this.imageProxyService = imageProxyService;
    }

    @PostMapping("/groups/sync")
    public List<Group> syncGroups() {
        return chatService.syncGroups();
    }

    @GetMapping("/groups")
    public List<GroupListView> queryGroups() {
        return chatService.queryGroupList();
    }

    @PostMapping("/groups/autoCapture")
    public GroupAutoCaptureState setGroupAutoCapture(
            @RequestParam long gid, @RequestParam boolean enabled) {
        return chatService.setGroupAutoCapture(gid, enabled);
    }

    @PostMapping("/incremental")
    public SaveResult saveIncremental(@RequestParam long gid) {
        return chatService.saveIncremental(gid);
    }

    @PostMapping("/since")
    public ResponseEntity<Void> saveBySince(
            @RequestParam long gid,
            @RequestParam @DateTimeFormat(pattern = "yyyy-MM-dd HH:mm:ss") LocalDateTime sinceTime,
            @RequestParam(required = false) Long beforeMid) {
        chatService.saveBySince(gid, toEpochMillis(sinceTime), beforeMid);
        return ResponseEntity.noContent().build();
    }

    @PostMapping("/messages/send")
    public SaveResult sendText(@RequestParam long gid, @RequestParam String content) {
        return chatService.sendText(gid, content);
    }

    @PostMapping("/messages/sendImage")
    public SaveResult sendImage(@RequestParam long gid, @RequestPart MultipartFile file) {
        return chatService.sendImage(gid, file);
    }

    @PostMapping("/messages/sendVideo")
    public SaveResult sendVideo(@RequestParam long gid, @RequestPart MultipartFile file) {
        return chatService.sendVideo(gid, file);
    }

    @GetMapping("/messages")
    public MessageQueryResult queryMessages(
            @RequestParam long gid,
            @RequestParam(required = false) @DateTimeFormat(pattern = "yyyy-MM-dd HH:mm:ss")
                    LocalDateTime start,
            @RequestParam(required = false) @DateTimeFormat(pattern = "yyyy-MM-dd HH:mm:ss")
                    LocalDateTime end,
            @RequestParam(required = false) String senderName,
            @RequestParam(required = false) String keyword,
            @RequestParam int page,
            @RequestParam int size) {
        return chatService.queryMessages(
                gid, toEpochMillis(start), toEpochMillis(end), senderName, keyword, page, size);
    }

    @GetMapping("/messages/brief")
    public MessageBriefResult queryMessagesBrief(
            @RequestParam long gid,
            @RequestParam(required = false) @DateTimeFormat(pattern = "yyyy-MM-dd HH:mm:ss")
                    LocalDateTime start,
            @RequestParam(required = false) @DateTimeFormat(pattern = "yyyy-MM-dd HH:mm:ss")
                    LocalDateTime end,
            @RequestParam(required = false) String senderName,
            @RequestParam(required = false) String keyword,
            @RequestParam(defaultValue = "1") int page,
            @RequestParam(defaultValue = "100") int size) {
        return chatService.queryMessagesBrief(
                gid, toEpochMillis(start), toEpochMillis(end), senderName, keyword, page, size);
    }

    @GetMapping("/messages/cursor")
    public MessageCursorResult queryMessagesByCursor(
            @RequestParam long gid,
            @RequestParam(required = false) Long beforeCreatedAt,
            @RequestParam(required = false) Long beforeMid,
            @RequestParam(required = false) Long afterCreatedAt,
            @RequestParam(required = false) Long afterMid,
            @RequestParam int size) {
        return chatService.queryMessagesByCursor(
                gid, beforeCreatedAt, beforeMid, afterCreatedAt, afterMid, size);
    }

    @GetMapping("/messages/weiboText")
    public Map<String, String> queryMessageWeiboText(
            @RequestParam long gid,
            @RequestParam long mid,
            @RequestParam(defaultValue = "false") boolean retweeted) {
        return Map.of("text", chatService.queryMessageWeiboText(gid, mid, retweeted));
    }

    @GetMapping("/attitudes")
    public Map<Long, List<GroupMessagesResponse.Attitude>> queryAttitudes(
            @RequestParam long gid, @RequestParam String mids) {
        return chatService.queryAttitudes(gid, parseMids(mids));
    }

    @PostMapping("/attitudes")
    public ResponseEntity<Void> setAttitude(
            @RequestParam long gid,
            @RequestParam long mid,
            @RequestParam String attitude,
            @RequestParam boolean selected) {
        chatService.setAttitude(gid, mid, attitude, selected);
        return ResponseEntity.noContent().build();
    }

    private List<Long> parseMids(String mids) {
        List<Long> result = new ArrayList<>();
        for (String part : mids.split(",")) {
            String trimmed = part.trim();
            if (trimmed.isEmpty()) {
                continue;
            }
            try {
                result.add(Long.parseLong(trimmed));
            } catch (NumberFormatException e) {
                throw new InvalidRequestException("mids 必须是逗号分隔的消息 ID。", e);
            }
        }
        return result;
    }

    @GetMapping("/media")
    public void queryMessageMedia(
            @RequestParam long gid,
            @RequestParam long mid,
            @RequestParam String variant,
            @RequestParam(defaultValue = "false") boolean retweeted,
            @RequestParam(defaultValue = "0") int videoIndex,
            @RequestHeader(value = HttpHeaders.RANGE, required = false) String rangeHeader,
            HttpServletResponse response)
            throws IOException {
        if ("weiboVideo".equals(variant)) {
            chatService.streamMessageWeiboVideo(
                    gid,
                    mid,
                    retweeted,
                    videoIndex,
                    rangeHeader,
                    upstream -> WeiboVideoResponse.write(upstream, response));
            return;
        }
        if ("video".equals(variant)) {
            if (rangeHeader != null) {
                streamMessageVideoRange(gid, mid, rangeHeader, response);
                return;
            }
            chatService.streamMessageVideo(
                    gid,
                    mid,
                    upstream -> {
                        String contentType =
                                upstream.getHeaders().getFirst(HttpHeaders.CONTENT_TYPE);
                        long contentLength = upstream.getHeaders().getContentLength();
                        if (contentLength < 0) {
                            throw new WeiboException("群消息视频响应缺少 Content-Length。", -1);
                        }
                        response.setStatus(HttpServletResponse.SC_OK);
                        response.setContentType(
                                contentType == null || contentType.isBlank()
                                        ? "application/octet-stream"
                                        : contentType);
                        response.setContentLengthLong(contentLength);
                        response.setHeader(HttpHeaders.ACCEPT_RANGES, "bytes");
                        streamUntilClientDisconnects(
                                upstream.getBody(), response.getOutputStream());
                        return null;
                    });
            return;
        }
        if ("file".equals(variant)) {
            MediaBinary file = chatService.downloadMessageFile(gid, mid);
            response.setStatus(HttpServletResponse.SC_OK);
            response.setContentType(file.contentType());
            response.setContentLength(file.content().length);
            response.getOutputStream().write(file.content());
            return;
        }
        MediaBinary media;
        if ("weiboCover".equals(variant)) {
            var cover = chatService.queryMessageWeiboCover(gid, mid, retweeted, videoIndex);
            media = cover.image();
            if (!cover.pageUrl().isBlank()) {
                response.setHeader("X-Weibo-Video-Url", cover.pageUrl());
            }
            if (cover.duration() > 0) {
                response.setHeader("X-Weibo-Video-Duration", Integer.toString(cover.duration()));
            }
        } else {
            media = chatService.queryMessageMedia(gid, mid, variant);
        }
        response.setStatus(HttpServletResponse.SC_OK);
        response.setContentType(media.contentType());
        response.setContentLength(media.content().length);
        response.setHeader(HttpHeaders.CACHE_CONTROL, "max-age=86400, private");
        response.getOutputStream().write(media.content());
    }

    private void streamMessageVideoRange(
            long gid, long mid, String rangeHeader, HttpServletResponse response) {
        List<HttpRange> ranges;
        try {
            ranges = HttpRange.parseRanges(rangeHeader);
        } catch (IllegalArgumentException e) {
            throw new InvalidRequestException("Range 请求格式不正确。", e);
        }
        if (ranges.size() != 1) {
            throw new InvalidRequestException("仅支持单个 Range 请求。");
        }
        HttpRange requestedRange = ranges.getFirst();
        if (SUFFIX_RANGE_PATTERN.matcher(rangeHeader.trim()).matches()) {
            long completeLength = probeVideoLength(gid, mid);
            requestedRange =
                    HttpRange.createByteRange(
                            requestedRange.getRangeStart(completeLength),
                            requestedRange.getRangeEnd(completeLength));
            ranges = List.of(requestedRange);
        }
        HttpRange effectiveRange = requestedRange;
        @SuppressWarnings("PMD.LooseCoupling")
        HttpHeaders upstreamHeaders = new HttpHeaders();
        upstreamHeaders.setRange(ranges);
        chatService.streamMessageVideo(
                gid,
                mid,
                upstreamHeaders,
                upstream -> {
                    String contentRange = upstream.getHeaders().getFirst(HttpHeaders.CONTENT_RANGE);
                    if (upstream.getStatusCode() == HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE) {
                        Matcher unsatisfied =
                                UNSATISFIED_CONTENT_RANGE_PATTERN.matcher(
                                        contentRange == null ? "" : contentRange);
                        if (!unsatisfied.matches()) {
                            throw new WeiboException("群消息视频范围错误响应缺少完整长度。", -1);
                        }
                        response.setStatus(HttpServletResponse.SC_REQUESTED_RANGE_NOT_SATISFIABLE);
                        response.setHeader(
                                HttpHeaders.CONTENT_RANGE, "bytes */" + unsatisfied.group(1));
                        response.setHeader(HttpHeaders.ACCEPT_RANGES, "bytes");
                        return null;
                    }
                    Matcher matcher =
                            CONTENT_RANGE_PATTERN.matcher(contentRange == null ? "" : contentRange);
                    if (!matcher.matches()) {
                        long completeLength = upstream.getHeaders().getContentLength();
                        if (completeLength >= 0
                                && effectiveRange.getRangeStart(completeLength) >= completeLength) {
                            response.setStatus(
                                    HttpServletResponse.SC_REQUESTED_RANGE_NOT_SATISFIABLE);
                            response.setHeader(
                                    HttpHeaders.CONTENT_RANGE, "bytes */" + completeLength);
                            response.setHeader(HttpHeaders.ACCEPT_RANGES, "bytes");
                            return null;
                        }
                        throw new WeiboException("群消息视频分片响应缺少有效的 Content-Range。", -1);
                    }
                    long start = Long.parseLong(matcher.group(1));
                    long end = Long.parseLong(matcher.group(2));
                    long total = Long.parseLong(matcher.group(3));
                    if (start != effectiveRange.getRangeStart(total)
                            || end != effectiveRange.getRangeEnd(total)) {
                        throw new WeiboException("群消息视频分片响应与请求范围不一致。", -1);
                    }
                    long contentLength = end - start + 1;
                    if (upstream.getHeaders().getContentLength() != contentLength) {
                        throw new WeiboException("群消息视频分片响应长度不正确。", -1);
                    }
                    String contentType = upstream.getHeaders().getFirst(HttpHeaders.CONTENT_TYPE);
                    response.setStatus(HttpServletResponse.SC_PARTIAL_CONTENT);
                    response.setContentType(
                            contentType == null || contentType.isBlank()
                                    ? "application/octet-stream"
                                    : contentType);
                    response.setContentLengthLong(contentLength);
                    response.setHeader(
                            HttpHeaders.CONTENT_RANGE, "bytes " + start + "-" + end + "/" + total);
                    response.setHeader(HttpHeaders.ACCEPT_RANGES, "bytes");
                    streamUntilClientDisconnects(upstream.getBody(), response.getOutputStream());
                    return null;
                });
    }

    private void streamUntilClientDisconnects(InputStream input, OutputStream output) {
        byte[] buffer = new byte[65536];
        int read;
        try {
            while ((read = input.read(buffer)) != -1) {
                output.write(buffer, 0, read);
            }
        } catch (IOException e) {
            log.atWarn().addArgument(e::getMessage).log("视频流式传输中断：{}");
        }
    }

    private long probeVideoLength(long gid, long mid) {
        @SuppressWarnings("PMD.LooseCoupling")
        HttpHeaders probeHeaders = new HttpHeaders();
        probeHeaders.setRange(List.of(HttpRange.createByteRange(0, 0)));
        return chatService.streamMessageVideo(
                gid,
                mid,
                probeHeaders,
                upstream -> {
                    String contentRange = upstream.getHeaders().getFirst(HttpHeaders.CONTENT_RANGE);
                    Matcher matcher =
                            CONTENT_RANGE_PATTERN.matcher(contentRange == null ? "" : contentRange);
                    if (!matcher.matches()
                            || Long.parseLong(matcher.group(1)) != 0
                            || Long.parseLong(matcher.group(2)) != 0
                            || upstream.getHeaders().getContentLength() != 1) {
                        throw new WeiboException("群消息视频长度探测响应不正确。", -1);
                    }
                    return Long.parseLong(matcher.group(3));
                });
    }

    @GetMapping("/image")
    public ResponseEntity<byte[]> proxyImage(@RequestParam String url) {
        MediaBinary image = imageProxyService.fetch(url);
        return ResponseEntity.ok()
                .header(HttpHeaders.CACHE_CONTROL, "max-age=86400, private")
                .header(HttpHeaders.CONTENT_TYPE, image.contentType())
                .body(image.content());
    }

    private Long toEpochMillis(LocalDateTime value) {
        if (value == null) {
            return null;
        }
        return value.atZone(REQUEST_TIME_ZONE).toInstant().toEpochMilli();
    }
}
