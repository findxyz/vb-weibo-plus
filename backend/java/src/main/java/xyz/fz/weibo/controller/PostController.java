package xyz.fz.weibo.controller;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.List;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import xyz.fz.weibo.domain.Blogger;
import xyz.fz.weibo.domain.CalendarView;
import xyz.fz.weibo.domain.MediaBinary;
import xyz.fz.weibo.domain.PostCommentPage;
import xyz.fz.weibo.domain.PostHistoryStatus;
import xyz.fz.weibo.domain.PostLikeState;
import xyz.fz.weibo.domain.PostQueryResult;
import xyz.fz.weibo.domain.SaveResult;
import xyz.fz.weibo.exception.InvalidRequestException;
import xyz.fz.weibo.service.post.PostService;

@RestController
@RequestMapping("/post")
public class PostController {

    private static final ZoneId REQUEST_TIME_ZONE = ZoneId.of("Asia/Shanghai");

    private final PostService postService;

    public PostController(PostService postService) {
        this.postService = postService;
    }

    @PostMapping("/incremental")
    public SaveResult saveIncremental(@RequestParam long uid) {
        return postService.saveIncremental(uid);
    }

    @PostMapping("/range")
    public ResponseEntity<Void> saveByRange(
            @RequestParam long uid,
            @RequestParam @DateTimeFormat(pattern = "yyyy-MM-dd HH:mm:ss") LocalDateTime start,
            @RequestParam @DateTimeFormat(pattern = "yyyy-MM-dd HH:mm:ss") LocalDateTime end) {
        if (uid <= 0) {
            throw new InvalidRequestException("uid 必须大于 0。");
        }
        if (start.isAfter(end)) {
            throw new InvalidRequestException("start 不能晚于 end。");
        }
        if (!postService.submitRange(uid, toEpochMillis(start), toEpochMillis(end))) {
            return ResponseEntity.status(HttpStatus.CONFLICT).build();
        }
        return ResponseEntity.noContent().build();
    }

    @GetMapping(value = "/range", produces = "application/json")
    public ResponseEntity<PostHistoryStatus> rangeStatus() {
        PostHistoryStatus task = postService.rangeStatus();
        if (task == null) {
            return ResponseEntity.noContent().cacheControl(CacheControl.noStore()).build();
        }
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(task);
    }

    @GetMapping("/image")
    public ResponseEntity<byte[]> queryPostImage(
            @RequestParam String mblogId, @RequestParam String pid, @RequestParam String variant) {
        MediaBinary image = postService.queryPostImage(mblogId, pid, variant);
        return ResponseEntity.ok()
                .header(HttpHeaders.CACHE_CONTROL, "max-age=86400, private")
                .header(HttpHeaders.CONTENT_TYPE, image.contentType())
                .body(image.content());
    }

    @GetMapping("/videoCover")
    public ResponseEntity<byte[]> queryPostVideoCover(
            @RequestParam String mblogId, @RequestParam(defaultValue = "false") boolean retweeted) {
        return mediaResponse(postService.queryPostVideoCover(mblogId, retweeted));
    }

    @GetMapping("/video")
    public void streamPostVideo(
            @RequestParam String mblogId,
            @RequestParam(defaultValue = "false") boolean retweeted,
            @RequestParam(defaultValue = "0") int videoIndex,
            @RequestHeader(value = HttpHeaders.RANGE, required = false) String range,
            HttpServletResponse response) {
        postService.streamPostVideo(
                mblogId,
                retweeted,
                videoIndex,
                range,
                upstream -> WeiboVideoResponse.write(upstream, response));
    }

    @GetMapping("/bloggers")
    public List<Blogger> queryBloggers() {
        return postService.queryBloggers();
    }

    @GetMapping("/like")
    public ResponseEntity<PostLikeState> queryLike(@RequestParam String mblogId) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(postService.queryLike(mblogId));
    }

    @PostMapping("/like")
    public ResponseEntity<Void> setLike(@RequestParam String mblogId, @RequestParam boolean liked) {
        postService.setLike(mblogId, liked);
        return ResponseEntity.noContent().build();
    }

    @GetMapping("/comments")
    public ResponseEntity<PostCommentPage> queryComments(
            @RequestParam String mblogId,
            @RequestParam(required = false) String maxId,
            @RequestParam(defaultValue = "20") int count) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(postService.queryComments(mblogId, maxId, count));
    }

    @GetMapping("/commentReplies")
    public ResponseEntity<PostCommentPage> queryCommentReplies(
            @RequestParam String mblogId,
            @RequestParam String rootCommentId,
            @RequestParam(required = false) String maxId,
            @RequestParam(defaultValue = "20") int count) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(postService.queryCommentReplies(mblogId, rootCommentId, maxId, count));
    }

    @PostMapping("/commentLike")
    public ResponseEntity<Void> setCommentLike(
            @RequestParam String commentId, @RequestParam boolean liked) {
        postService.setCommentLike(commentId, liked);
        return ResponseEntity.noContent().build();
    }

    @PostMapping("/bloggers")
    public Blogger addBlogger(@RequestParam long uid) {
        return postService.addBlogger(uid);
    }

    @GetMapping("/calendar")
    public CalendarView queryCalendar(@RequestParam(required = false) Long uid) {
        return postService.queryCalendar(uid);
    }

    @GetMapping("/list")
    public PostQueryResult queryPosts(
            HttpServletRequest request,
            @RequestParam(required = false) List<Long> uids,
            @RequestParam(required = false) @DateTimeFormat(pattern = "yyyy-MM-dd HH:mm:ss")
                    LocalDateTime start,
            @RequestParam(required = false) @DateTimeFormat(pattern = "yyyy-MM-dd HH:mm:ss")
                    LocalDateTime end,
            @RequestParam(required = false) String keyword,
            @RequestParam(defaultValue = "1") int page,
            @RequestParam(defaultValue = "100") int size) {
        rejectCommaSeparatedUids(request);
        return postService.queryPosts(
                uids, toEpochMillis(start), toEpochMillis(end), keyword, page, size);
    }

    private void rejectCommaSeparatedUids(HttpServletRequest request) {
        String[] values = request.getParameterValues("uids");
        if (values == null) {
            return;
        }
        for (String value : values) {
            if (value.contains(",")) {
                throw new InvalidRequestException("uids 必须使用重复查询参数传递。");
            }
        }
    }

    private Long toEpochMillis(LocalDateTime value) {
        if (value == null) {
            return null;
        }
        return value.atZone(REQUEST_TIME_ZONE).toInstant().toEpochMilli();
    }

    private ResponseEntity<byte[]> mediaResponse(MediaBinary media) {
        return ResponseEntity.ok()
                .header(HttpHeaders.CACHE_CONTROL, "max-age=86400, private")
                .header(HttpHeaders.CONTENT_TYPE, media.contentType())
                .body(media.content());
    }
}
