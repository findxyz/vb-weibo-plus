package xyz.fz.weibo.service.post;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ThreadLocalRandom;
import java.util.stream.Stream;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.core.task.TaskExecutor;
import org.springframework.core.task.TaskRejectedException;
import org.springframework.data.domain.Page;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Service;
import org.springframework.web.client.ResponseExtractor;
import xyz.fz.weibo.api.DirectMediaApi;
import xyz.fz.weibo.api.LongTextApi;
import xyz.fz.weibo.api.MyBlogApi;
import xyz.fz.weibo.api.PostCommentApi;
import xyz.fz.weibo.api.PostDetailApi;
import xyz.fz.weibo.api.PostLikeApi;
import xyz.fz.weibo.api.SearchProfileApi;
import xyz.fz.weibo.client.exception.WeiboCookieExpiredException;
import xyz.fz.weibo.client.exception.WeiboException;
import xyz.fz.weibo.client.exception.WeiboRateLimitException;
import xyz.fz.weibo.domain.Blogger;
import xyz.fz.weibo.domain.CalendarView;
import xyz.fz.weibo.domain.MediaBinary;
import xyz.fz.weibo.domain.PicInfo;
import xyz.fz.weibo.domain.Post;
import xyz.fz.weibo.domain.PostCommentPage;
import xyz.fz.weibo.domain.PostHistoryStatus;
import xyz.fz.weibo.domain.PostHistoryStatus.Phase;
import xyz.fz.weibo.domain.PostLikeState;
import xyz.fz.weibo.domain.PostQueryResult;
import xyz.fz.weibo.domain.PostView;
import xyz.fz.weibo.domain.SaveResult;
import xyz.fz.weibo.entity.BloggerEntity;
import xyz.fz.weibo.entity.PostEntity;
import xyz.fz.weibo.exception.InvalidRequestException;
import xyz.fz.weibo.model.request.LongTextRequest;
import xyz.fz.weibo.model.request.MyBlogRequest;
import xyz.fz.weibo.model.request.SearchProfileRequest;
import xyz.fz.weibo.model.response.LongTextResponse;
import xyz.fz.weibo.model.response.MblogResponse;
import xyz.fz.weibo.model.response.MyBlogResponse;
import xyz.fz.weibo.model.response.SearchProfileResponse;
import xyz.fz.weibo.repository.BloggerRepository;
import xyz.fz.weibo.repository.DailyPostCount;
import xyz.fz.weibo.repository.PostRepository;
import xyz.fz.weibo.service.exception.ResourceNotFoundException;

@Service
public class PostService {

    private static final Logger log = LoggerFactory.getLogger(PostService.class);
    private static final ZoneId REQUEST_TIME_ZONE = ZoneId.of("Asia/Shanghai");
    private static final DateTimeFormatter LOG_TIMESTAMP_FORMAT =
            DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss");

    private final MyBlogApi myBlogApi;
    private final SearchProfileApi searchProfileApi;
    private final LongTextApi longTextApi;
    private final DirectMediaApi directMediaApi;
    private final PostMapper postMapper;
    private final BloggerRepository bloggerRepository;
    private final PostRepository postRepository;
    private final PostLikeApi postLikeApi;
    private final PostCommentApi postCommentApi;
    private final PostDetailApi postDetailApi;
    private final TaskExecutor taskExecutor;
    private boolean rangeRunning;
    private volatile PostHistoryStatus rangeStatus;

    public PostService(
            MyBlogApi myBlogApi,
            SearchProfileApi searchProfileApi,
            LongTextApi longTextApi,
            DirectMediaApi directMediaApi,
            PostMapper postMapper,
            BloggerRepository bloggerRepository,
            PostRepository postRepository,
            PostLikeApi postLikeApi,
            PostCommentApi postCommentApi,
            PostDetailApi postDetailApi,
            @Qualifier("applicationTaskExecutor") TaskExecutor taskExecutor) {
        this.myBlogApi = myBlogApi;
        this.searchProfileApi = searchProfileApi;
        this.longTextApi = longTextApi;
        this.directMediaApi = directMediaApi;
        this.postMapper = postMapper;
        this.bloggerRepository = bloggerRepository;
        this.postRepository = postRepository;
        this.postLikeApi = postLikeApi;
        this.postCommentApi = postCommentApi;
        this.postDetailApi = postDetailApi;
        this.taskExecutor = taskExecutor;
    }

    public PostLikeState queryLike(String mblogId) {
        return postLikeApi.query(findPost(mblogId).postId());
    }

    public void setLike(String mblogId, boolean liked) {
        long postId = findPost(mblogId).postId();
        postLikeApi.setLike(postId, liked);
    }

    public PostCommentPage queryComments(String mblogId, String maxId, int count) {
        Post post = findPost(mblogId);
        return postCommentApi.queryComments(post.postId(), post.uid(), maxId, count);
    }

    public PostCommentPage queryCommentReplies(
            String mblogId, String rootCommentId, String maxId, int count) {
        Post post = findPost(mblogId);
        return postCommentApi.queryReplies(rootCommentId, post.uid(), maxId, count);
    }

    public void setCommentLike(String commentId, boolean liked) {
        postCommentApi.setLike(commentId, liked);
    }

    public SaveResult saveIncremental(long uid) {
        if (uid <= 0) {
            throw new InvalidRequestException("uid 必须大于 0。");
        }

        long latestPostId = bloggerRepository.findLatestPostId(uid);
        int page = 1;
        String sinceId = null;
        int fetched = 0;
        int inserted = 0;
        int ignored = 0;
        long oldestTime = Long.MAX_VALUE;
        long newestTime = Long.MIN_VALUE;
        try {
            while (true) {
                MyBlogResponse response = myBlogApi.myBlog(new MyBlogRequest(uid, page, sinceId));
                List<MblogResponse> posts = requirePosts(response);
                if (posts.isEmpty()) {
                    break;
                }

                long capturedAt = System.currentTimeMillis();
                BloggerEntity blogger =
                        postMapper.toBloggerEntity(posts.getFirst().user(), capturedAt);
                bloggerRepository.upsertMetadata(blogger);

                boolean reachedBoundary = false;
                for (MblogResponse post : posts) {
                    fetched++;
                    if (latestPostId > 0 && post.id() <= latestPostId) {
                        ignored++;
                        reachedBoundary = true;
                        continue;
                    }
                    long postTime = postMapper.parseCreatedAt(post.createdAt());
                    oldestTime = Math.min(oldestTime, postTime);
                    newestTime = Math.max(newestTime, postTime);
                    if (capturePost(post, capturedAt)) {
                        inserted++;
                    } else {
                        ignored++;
                    }
                }

                if (latestPostId == 0 || reachedBoundary) {
                    break;
                }
                if (response.data().sinceId() == null || response.data().sinceId().isBlank()) {
                    throw new WeiboException("微博列表响应缺少 data.since_id。", -1);
                }
                page++;
                sinceId = response.data().sinceId();
            }

            if (fetched > 0 || latestPostId > 0) {
                long currentLatestPostId = postRepository.findMaxPostIdByUid(uid);
                bloggerRepository.refreshLatestPostId(uid, currentLatestPostId);
            }
            if (inserted > 0) {
                if (log.isInfoEnabled()) {
                    log.info(
                            "博主 {} 增量同步：拉取 {} 条，新增 {} 条，忽略 {} 条，最旧 {}，最新 {}",
                            uid,
                            fetched,
                            inserted,
                            ignored,
                            formatTimestamp(oldestTime),
                            formatTimestamp(newestTime));
                }
            }
            return new SaveResult(fetched, inserted, ignored);
        } catch (RuntimeException e) {
            log.atWarn()
                    .setCause(e)
                    .addArgument(uid)
                    .addArgument(e::getMessage)
                    .log("博主 {} 增量同步失败：error = {}");
            throw e;
        }
    }

    public synchronized boolean submitRange(long uid, long startMillis, long endMillis) {
        validateRange(uid, startMillis, endMillis);
        if (!reserveRange()) {
            return false;
        }

        PostHistoryStatus previous = rangeStatus;
        rangeStatus =
                new PostHistoryStatus(
                        uid,
                        rangeDate(startMillis),
                        rangeDate(endMillis),
                        Phase.PENDING,
                        null,
                        0,
                        0,
                        null);
        try {
            taskExecutor.execute(() -> captureRange(uid, startMillis, endMillis, true));
            return true;
        } catch (TaskRejectedException error) {
            rangeStatus = previous;
            rangeRunning = false;
            throw error;
        }
    }

    public PostHistoryStatus rangeStatus() {
        return rangeStatus;
    }

    public SaveResult saveByRange(long uid, long startMillis, long endMillis) {
        if (!reserveRange()) {
            log.warn("博主 {} 历史同步跳过：已有同步任务在运行。", uid);
            return new SaveResult(0, 0, 0);
        }
        try {
            validateRange(uid, startMillis, endMillis);
            return captureRange(uid, startMillis, endMillis, false);
        } finally {
            releaseRange();
        }
    }

    private synchronized boolean reserveRange() {
        if (rangeRunning) {
            return false;
        }
        rangeRunning = true;
        return true;
    }

    private synchronized void releaseRange() {
        rangeRunning = false;
    }

    private static void validateRange(long uid, long startMillis, long endMillis) {
        if (uid <= 0) {
            throw new InvalidRequestException("uid 必须大于 0。");
        }
        if (startMillis > endMillis) {
            throw new InvalidRequestException("start 不能晚于 end。");
        }
    }

    private static LocalDate rangeDate(long millis) {
        return Instant.ofEpochMilli(millis).atZone(REQUEST_TIME_ZONE).toLocalDate();
    }

    private void updateRange(
            Phase phase, LocalDate date, int fetched, int inserted, String failureReason) {
        PostHistoryStatus task = rangeStatus;
        rangeStatus =
                new PostHistoryStatus(
                        task.uid(),
                        task.start(),
                        task.end(),
                        phase,
                        date,
                        fetched,
                        inserted,
                        failureReason);
    }

    private synchronized void finishRange(
            Phase phase, LocalDate date, int fetched, int inserted, String failureReason) {
        updateRange(phase, date, fetched, inserted, failureReason);
        rangeRunning = false;
    }

    private static String rangeFailureReason(RuntimeException error) {
        if (error instanceof WeiboCookieExpiredException) {
            return "微博登录已失效。";
        }
        if (error instanceof WeiboRateLimitException) {
            return "微博请求过于频繁。";
        }
        if (error instanceof WeiboException) {
            return "微博请求失败。";
        }
        return "处理或保存微博失败。";
    }

    private SaveResult captureRange(long uid, long startMillis, long endMillis, boolean tracked) {
        int fetched = 0;
        int inserted = 0;
        int ignored = 0;
        long oldestTime = Long.MAX_VALUE;
        long newestTime = Long.MIN_VALUE;
        boolean firstRequest = true;
        LocalDate firstDate = rangeDate(startMillis);
        LocalDate lastDate = rangeDate(endMillis);
        LocalDate currentDate = null;
        try {
            log.info("博主 {} 历史同步开始：范围 {} ~ {}", uid, firstDate, lastDate);
            for (LocalDate date = firstDate; !date.isAfter(lastDate); date = date.plusDays(1)) {
                currentDate = date;
                if (tracked) {
                    updateRange(Phase.RUNNING, date, fetched, inserted, null);
                }
                long dayStartMillis =
                        date.equals(firstDate)
                                ? startMillis
                                : date.atStartOfDay(REQUEST_TIME_ZONE).toInstant().toEpochMilli();
                long dayEndMillis =
                        date.equals(lastDate)
                                ? endMillis
                                : date.plusDays(1)
                                                .atStartOfDay(REQUEST_TIME_ZONE)
                                                .toInstant()
                                                .toEpochMilli()
                                        - 1;
                int dayFetched = 0;
                int dayInserted = 0;
                int page = 1;
                while (true) {
                    if (!firstRequest) {
                        sleep(ThreadLocalRandom.current().nextLong(200, 2_001));
                    }
                    firstRequest = false;
                    SearchProfileResponse response =
                            searchProfileApi.searchProfile(
                                    new SearchProfileRequest(
                                            uid,
                                            page,
                                            Math.floorDiv(dayStartMillis, 1000),
                                            Math.floorDiv(dayEndMillis, 1000)));
                    List<MblogResponse> posts = requirePosts(response);
                    if (posts.isEmpty()) {
                        break;
                    }

                    long capturedAt = System.currentTimeMillis();
                    BloggerEntity blogger =
                            postMapper.toBloggerEntity(posts.getFirst().user(), capturedAt);
                    bloggerRepository.upsertMetadata(blogger);
                    for (MblogResponse post : posts) {
                        fetched++;
                        dayFetched++;
                        long postTime = postMapper.parseCreatedAt(post.createdAt());
                        oldestTime = Math.min(oldestTime, postTime);
                        newestTime = Math.max(newestTime, postTime);
                        if (capturePost(post, capturedAt)) {
                            inserted++;
                            dayInserted++;
                        } else {
                            ignored++;
                        }
                    }
                    page++;
                }
                log.info("博主 {} 历史同步进度：{} 拉取 {} 条，新增 {} 条", uid, date, dayFetched, dayInserted);
            }
            if (inserted > 0) {
                if (log.isInfoEnabled()) {
                    log.info(
                            "博主 {} 历史同步：拉取 {} 条，新增 {} 条，忽略 {} 条，最旧 {}，最新 {}",
                            uid,
                            fetched,
                            inserted,
                            ignored,
                            formatTimestamp(oldestTime),
                            formatTimestamp(newestTime));
                }
            } else {
                log.info("博主 {} 历史同步完成：拉取 {} 条，无新增。", uid, fetched);
            }
            if (tracked) {
                finishRange(Phase.SUCCEEDED, currentDate, fetched, inserted, null);
            }
            return new SaveResult(fetched, inserted, ignored);
        } catch (RuntimeException e) {
            log.atWarn()
                    .setCause(e)
                    .addArgument(uid)
                    .addArgument(firstDate)
                    .addArgument(lastDate)
                    .addArgument(e::getMessage)
                    .log("博主 {} 历史同步失败：范围 {} ~ {}，error = {}");
            if (tracked) {
                finishRange(Phase.FAILED, currentDate, fetched, inserted, rangeFailureReason(e));
                return new SaveResult(fetched, inserted, ignored);
            }
            throw e;
        }
    }

    public List<Blogger> queryBloggers() {
        return postMapper.toBloggerRecords(bloggerRepository.findAllOrdered());
    }

    public Blogger addBlogger(long uid) {
        if (uid <= 0) {
            throw new InvalidRequestException("uid 必须大于 0。");
        }
        if (bloggerRepository.existsById(uid)) {
            throw new InvalidRequestException("该博主已在列表中。");
        }
        saveIncremental(uid);
        BloggerEntity blogger =
                bloggerRepository
                        .findById(uid)
                        .orElseThrow(() -> new InvalidRequestException("没有拉到该博主的微博，请确认 UID 是否正确。"));
        return postMapper.toBloggerRecord(blogger);
    }

    public CalendarView queryCalendar(Long uid) {
        List<DailyPostCount> dailyCounts = postRepository.findDailyCounts(uid);
        Map<String, List<CalendarView.DayCount>> byMonth = new LinkedHashMap<>();
        Map<String, Long> monthTotals = new LinkedHashMap<>();
        for (DailyPostCount daily : dailyCounts) {
            String date = daily.getDate();
            String month = date.substring(0, 7);
            byMonth.computeIfAbsent(month, k -> new ArrayList<>())
                    .add(new CalendarView.DayCount(date, daily.getCount()));
            monthTotals.merge(month, daily.getCount(), Long::sum);
        }
        List<CalendarView.MonthGroup> months =
                byMonth.entrySet().stream()
                        .map(entry ->
                                new CalendarView.MonthGroup(
                                        entry.getKey(),
                                        monthTotals.get(entry.getKey()),
                                        entry.getValue()))
                        .toList();
        return new CalendarView(months);
    }

    public PostQueryResult queryPosts(
            List<Long> uids, Long start, Long end, String keyword, int page, int size) {
        validateQuery(start, end, page, size);
        Page<PostEntity> result =
                postRepository.findPage(
                        uids, start, end, keyword, PostRepository.pageRequest(page, size));
        List<BloggerEntity> bloggers = bloggerRepository.findAllOrdered();
        List<PostView> items = postMapper.toPostViews(result.getContent(), bloggers);
        return new PostQueryResult(items, page, size, result.getTotalElements());
    }

    public MediaBinary queryPostImage(String mblogId, String pid, String variant) {
        if (!"thumbnail".equals(variant) && !"original".equals(variant)) {
            throw new InvalidRequestException("variant 必须是 thumbnail 或 original。");
        }
        Post post = findPost(mblogId);
        Stream<PicInfo> retweetedPictures =
                post.retweeted() == null ? Stream.empty() : post.retweeted().pics().stream();
        PicInfo picture =
                Stream.concat(post.pics().stream(), retweetedPictures)
                        .filter(pic -> pic.pid().equals(pid))
                        .findFirst()
                        .orElseThrow(() -> new ResourceNotFoundException("本地微博图片不存在。"));
        String reference =
                "thumbnail".equals(variant) ? picture.thumbnail().url() : picture.original().url();
        requireMediaReference(reference);
        return downloadMedia(reference);
    }

    public <T> T streamPostVideo(
            String mblogId, boolean retweeted, String range, ResponseExtractor<T> extractor) {
        return streamPostVideo(mblogId, retweeted, 0, range, extractor);
    }

    public <T> T streamPostVideo(
            String mblogId,
            boolean retweeted,
            int videoIndex,
            String range,
            ResponseExtractor<T> extractor) {
        if (videoIndex < 0) {
            throw new InvalidRequestException("videoIndex 不能小于 0。");
        }
        Post post = findPost(mblogId);
        long id = post.postId();
        if (retweeted) {
            if (post.retweeted() == null || post.retweeted().postId() <= 0) {
                throw new ResourceNotFoundException("本地转发微博不存在。");
            }
            id = post.retweeted().postId();
        }
        return postDetailApi.streamVideo(Long.toString(id), videoIndex, range, extractor);
    }

    public MediaBinary queryPostVideoCover(String mblogId, boolean retweeted) {
        Post post = findPost(mblogId);
        String reference;
        if (retweeted) {
            if (post.retweeted() == null) {
                throw new ResourceNotFoundException("本地转发微博不存在。");
            }
            reference = post.retweeted().videoCoverUrl();
        } else {
            reference = post.video().coverUrl();
        }
        requireMediaReference(reference);
        return downloadMedia(reference);
    }

    private List<MblogResponse> requirePosts(MyBlogResponse response) {
        if (response == null || response.ok() != 1) {
            int errorCode = response == null || response.ok() == 0 ? -1 : response.ok();
            throw new WeiboException("微博列表响应失败：ok != 1。", errorCode);
        }
        if (response.data() == null || response.data().list() == null) {
            throw new WeiboException("微博列表响应缺少 data.list。", -1);
        }
        return response.data().list();
    }

    private List<MblogResponse> requirePosts(SearchProfileResponse response) {
        if (response == null || response.ok() != 1) {
            int errorCode = response == null || response.ok() == 0 ? -1 : response.ok();
            throw new WeiboException("微博搜索响应失败：ok != 1。", errorCode);
        }
        if (response.data() == null || response.data().list() == null) {
            throw new WeiboException("微博搜索响应缺少 data.list。", -1);
        }
        return response.data().list();
    }

    private boolean capturePost(MblogResponse post, long capturedAt) {
        LongTextResponse currentLongText = fetchLongText(post);
        LongTextResponse retweetedLongText = fetchLongText(post.retweetedStatus());
        PostEntity entity =
                postMapper.toPostEntity(post, currentLongText, retweetedLongText, capturedAt);
        return postRepository.insertIfAbsent(entity);
    }

    private MediaBinary downloadMedia(String reference) {
        try {
            ResponseEntity<byte[]> response = directMediaApi.download(reference);
            if (response == null || !response.getStatusCode().is2xxSuccessful()) {
                throw new WeiboException("微博媒体下载失败。", -1);
            }
            return postMapper.toMediaBinary(response);
        } catch (WeiboCookieExpiredException | WeiboRateLimitException e) {
            throw e;
        } catch (RuntimeException e) {
            throw new WeiboException("微博媒体下载失败。", -1, e);
        }
    }

    private Post findPost(String mblogId) {
        return postMapper.toPostRecord(
                postRepository
                        .findById(mblogId)
                        .orElseThrow(() -> new ResourceNotFoundException("本地微博不存在。")));
    }

    private void requireMediaReference(String reference) {
        if (reference == null || reference.isBlank()) {
            throw new ResourceNotFoundException("本地微博媒体引用不存在。");
        }
    }

    private LongTextResponse fetchLongText(MblogResponse post) {
        if (post == null || !post.isLongText()) {
            return null;
        }
        LongTextResponse response = longTextApi.longText(new LongTextRequest(post.mblogId()));
        if (response == null || response.ok() != 1) {
            int errorCode = response == null || response.ok() == 0 ? -1 : response.ok();
            throw new WeiboException("长文响应失败：mblogId = " + post.mblogId() + "。", errorCode);
        }
        if (response.data() == null) {
            return null;
        }
        return response;
    }

    private static void sleep(long millis) {
        try {
            Thread.sleep(millis);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new WeiboException("微博范围保存等待被中断。", -1, e);
        }
    }

    private static String formatTimestamp(long epochMillis) {
        return Instant.ofEpochMilli(epochMillis)
                .atZone(REQUEST_TIME_ZONE)
                .format(LOG_TIMESTAMP_FORMAT);
    }

    @SuppressWarnings("DuplicatedCode")
    private void validateQuery(Long start, Long end, int page, int size) {
        if (page < 1) {
            throw new InvalidRequestException("page 必须大于等于 1。");
        }
        if (size < 1 || size > 9999) {
            throw new InvalidRequestException("size 必须介于 1 和 9999 之间。");
        }
        if (start != null && end != null && start > end) {
            throw new InvalidRequestException("start 不能晚于 end。");
        }
    }
}
