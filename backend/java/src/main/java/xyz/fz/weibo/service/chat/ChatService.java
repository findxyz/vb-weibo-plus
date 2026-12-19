package xyz.fz.weibo.service.chat;

import com.fasterxml.jackson.databind.JsonNode;
import java.io.IOException;
import java.net.URI;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.ThreadLocalRandom;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.Predicate;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.scheduling.annotation.Async;
import org.springframework.stereotype.Service;
import org.springframework.web.client.ResponseExtractor;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.util.HtmlUtils;
import xyz.fz.weibo.api.GroupListApi;
import xyz.fz.weibo.api.GroupMediaApi;
import xyz.fz.weibo.api.GroupMessagesApi;
import xyz.fz.weibo.api.GroupPushApi;
import xyz.fz.weibo.api.LongTextApi;
import xyz.fz.weibo.api.PostDetailApi;
import xyz.fz.weibo.client.DigestUtils;
import xyz.fz.weibo.client.exception.WeiboCookieExpiredException;
import xyz.fz.weibo.client.exception.WeiboException;
import xyz.fz.weibo.client.exception.WeiboRateLimitException;
import xyz.fz.weibo.domain.Group;
import xyz.fz.weibo.domain.GroupAutoCaptureState;
import xyz.fz.weibo.domain.GroupListView;
import xyz.fz.weibo.domain.MediaBinary;
import xyz.fz.weibo.domain.Message;
import xyz.fz.weibo.domain.MessageBrief;
import xyz.fz.weibo.domain.MessageBriefResult;
import xyz.fz.weibo.domain.MessageCursorResult;
import xyz.fz.weibo.domain.MessageQueryResult;
import xyz.fz.weibo.domain.MessageView;
import xyz.fz.weibo.domain.PageCapture;
import xyz.fz.weibo.domain.SaveResult;
import xyz.fz.weibo.domain.VideoProbeResult;
import xyz.fz.weibo.domain.WeiboVideoCover;
import xyz.fz.weibo.entity.GroupEntity;
import xyz.fz.weibo.entity.MessageEntity;
import xyz.fz.weibo.exception.InvalidRequestException;
import xyz.fz.weibo.model.request.GroupAttitudeRequest;
import xyz.fz.weibo.model.request.GroupMediaRequest;
import xyz.fz.weibo.model.request.GroupMediaUploadInitRequest;
import xyz.fz.weibo.model.request.GroupMessagesRequest;
import xyz.fz.weibo.model.request.GroupSendImageRequest;
import xyz.fz.weibo.model.request.GroupSendMessageRequest;
import xyz.fz.weibo.model.request.GroupSendVideoRequest;
import xyz.fz.weibo.model.request.GroupVideoInitRequest;
import xyz.fz.weibo.model.request.LongTextRequest;
import xyz.fz.weibo.model.response.GroupListResponse;
import xyz.fz.weibo.model.response.GroupMediaUploadInitResponse;
import xyz.fz.weibo.model.response.GroupMediaUploadResponse;
import xyz.fz.weibo.model.response.GroupMessagesResponse;
import xyz.fz.weibo.model.response.GroupSendMessageResponse;
import xyz.fz.weibo.model.response.GroupVideoUploadInitResponse;
import xyz.fz.weibo.repository.GroupRepository;
import xyz.fz.weibo.repository.MessageRepository;
import xyz.fz.weibo.service.exception.MediaProcessingException;
import xyz.fz.weibo.service.exception.MessageSentButSyncFailedException;
import xyz.fz.weibo.service.exception.ResourceNotFoundException;

@Service
public class ChatService {

    private static final Logger log = LoggerFactory.getLogger(ChatService.class);
    private static final ZoneId REQUEST_TIME_ZONE = ZoneId.of("Asia/Shanghai");
    private static final DateTimeFormatter LOG_TIMESTAMP_FORMAT =
            DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss");
    private static final Pattern BR_TAG_PATTERN = Pattern.compile("(?i)<br\\s*/?>");
    private static final Pattern HTML_TAG_PATTERN = Pattern.compile("<[^>]+>");
    private static final long MAX_IMAGE_SIZE = 20L * 1024 * 1024;
    private static final long MAX_VIDEO_SIZE = 100L * 1024 * 1024;

    private static final int MAX_ATTITUDE_PAGES = 10;

    private final GroupListApi groupListApi;
    private final GroupMessagesApi groupMessagesApi;
    private final GroupMediaApi groupMediaApi;
    private final MessageMapper messageMapper;
    private final GroupRepository groupRepository;
    private final MessageRepository messageRepository;
    private final HeicConverter heicConverter;
    private final VideoProbe videoProbe;
    private final GroupPushApi pushApi;
    private final LongTextApi longTextApi;
    private final PostDetailApi postDetailApi;
    private final ImageProxyService imageProxyService;
    private final ReentrantLock saveBySinceLock = new ReentrantLock();

    public ChatService(
            GroupListApi groupListApi,
            GroupMessagesApi groupMessagesApi,
            GroupMediaApi groupMediaApi,
            MessageMapper messageMapper,
            GroupRepository groupRepository,
            MessageRepository messageRepository,
            HeicConverter heicConverter,
            VideoProbe videoProbe,
            GroupPushApi pushApi,
            LongTextApi longTextApi,
            PostDetailApi postDetailApi,
            ImageProxyService imageProxyService) {
        this.groupListApi = groupListApi;
        this.groupMessagesApi = groupMessagesApi;
        this.groupMediaApi = groupMediaApi;
        this.messageMapper = messageMapper;
        this.groupRepository = groupRepository;
        this.messageRepository = messageRepository;
        this.heicConverter = heicConverter;
        this.videoProbe = videoProbe;
        this.pushApi = pushApi;
        this.longTextApi = longTextApi;
        this.postDetailApi = postDetailApi;
        this.imageProxyService = imageProxyService;
    }

    public void openWebSocket() {
        pushApi.open();
    }

    public void closeWebSocket() {
        pushApi.closeConnection();
    }

    public List<Group> syncGroups() {
        GroupListResponse response = groupListApi.list();
        if (response == null || response.contacts() == null) {
            throw new WeiboException("群列表响应缺少 contacts。", -1);
        }
        List<GroupEntity> groups =
                messageMapper.toGroupEntities(response.contacts(), System.currentTimeMillis());
        groups.forEach(groupRepository::upsertMetadata);
        List<Group> result = queryGroups();
        log.atInfo().addArgument(result::size).log("群列表同步完成：共 {} 个群。");
        return result;
    }

    public List<Group> queryGroups() {
        return messageMapper.toGroupRecords(groupRepository.findAllOrdered());
    }

    public List<Long> queryAutoCaptureGroupIds() {
        return groupRepository.findAutoCaptureGids();
    }

    public List<GroupListView> queryGroupList() {
        List<GroupEntity> groups = groupRepository.findAllOrdered();
        List<Long> latestMids =
                groups.stream()
                        .map(GroupEntity::getMaxMid)
                        .filter(mid -> mid > 0)
                        .distinct()
                        .toList();
        Map<Long, Message> latestMessages = new HashMap<>();
        if (!latestMids.isEmpty()) {
            messageRepository.findAllById(latestMids).stream()
                    .map(messageMapper::toMessageRecord)
                    .forEach(message -> latestMessages.put(message.mid(), message));
        }
        List<Long> gids = groups.stream().map(GroupEntity::getGid).toList();
        Map<Long, Long> messageCounts = new HashMap<>();
        if (!gids.isEmpty()) {
            messageRepository
                    .countByGids(gids)
                    .forEach(item -> messageCounts.put(item.getGid(), item.getCnt()));
        }
        Set<Long> autoCaptureGids = new HashSet<>(groupRepository.findAutoCaptureGids());
        return groups.stream()
                .map(group ->
                        toGroupListView(
                                group,
                                autoCaptureGids.contains(group.getGid()),
                                latestMessages.get(group.getMaxMid()),
                                messageCounts.getOrDefault(group.getGid(), 0L)))
                .toList();
    }

    public GroupAutoCaptureState setGroupAutoCapture(long gid, boolean enabled) {
        validateGid(gid);
        if (!groupRepository.existsById(gid)) {
            throw new ResourceNotFoundException("本地群聊不存在。");
        }
        if (enabled) {
            groupRepository.enableAutoCapture(gid, System.currentTimeMillis());
        } else {
            groupRepository.disableAutoCapture(gid);
        }
        return new GroupAutoCaptureState(gid, enabled);
    }

    public SaveResult saveIncremental(long gid) {
        validateGid(gid);
        long capturedAt = System.currentTimeMillis();
        groupRepository.ensurePlaceholderExists(gid, capturedAt);
        long boundaryMid = groupRepository.findMaxMid(gid);
        Long beforeMid = null;
        int fetched = 0;
        int inserted = 0;
        int ignored = 0;
        long oldestTime = Long.MAX_VALUE;
        long newestTime = Long.MIN_VALUE;
        while (true) {
            List<GroupMessagesResponse.Message> messages =
                    requireMessages(
                            groupMessagesApi.messages(new GroupMessagesRequest(gid, beforeMid)));
            if (messages.isEmpty()) {
                break;
            }
            fetched += messages.size();
            for (GroupMessagesResponse.Message message : messages) {
                long messageTime = messageMapper.toMessageTimestamp(message);
                oldestTime = Math.min(oldestTime, messageTime);
                newestTime = Math.max(newestTime, messageTime);
            }
            PageCapture capture =
                    capturePage(
                            messages,
                            gid,
                            capturedAt,
                            message -> boundaryMid > 0 && requireMid(message) <= boundaryMid);
            inserted += capture.inserted();
            ignored += capture.ignored();
            if (boundaryMid == 0 || capture.reachedBoundary()) {
                break;
            }
            beforeMid = requireMid(messages.getFirst());
        }
        messageRepository.refreshGroupRange(gid);
        if (inserted > 0) {
            if (log.isInfoEnabled()) {
                log.info(
                        "群 {} 增量同步：拉取 {} 条，新增 {} 条，忽略 {} 条，最旧 {}，最新 {}",
                        gid,
                        fetched,
                        inserted,
                        ignored,
                        formatTimestamp(oldestTime),
                        formatTimestamp(newestTime));
            }
        }
        return new SaveResult(fetched, inserted, ignored);
    }

    public MessageQueryResult queryMessages(
            long gid, Long start, Long end, String senderName, String keyword, int page, int size) {
        validateGid(gid);
        validateQuery(start, end, page, size);
        Page<MessageEntity> result =
                messageRepository.findPage(
                        gid,
                        start,
                        end,
                        senderName,
                        keyword,
                        MessageRepository.pageRequest(page, size));
        Group group =
                groupRepository
                        .findById(gid)
                        .map(messageMapper::toGroupRecord)
                        .orElseGet(() -> messageMapper.toEmptyGroupRecord(gid));
        List<MessageView> items = messageMapper.toMessageViews(result.getContent());
        return new MessageQueryResult(group, items, page, size, result.getTotalElements());
    }

    public MessageBriefResult queryMessagesBrief(
            long gid, Long start, Long end, String senderName, String keyword, int page, int size) {
        validateGid(gid);
        validateQuery(start, end, page, size);
        Page<MessageEntity> result =
                messageRepository.findPage(
                        gid,
                        start,
                        end,
                        senderName,
                        keyword,
                        MessageRepository.pageRequest(page, size));
        List<MessageBrief> items =
                result.getContent().stream()
                        .map(entity ->
                                new MessageBrief(
                                        entity.getMid(),
                                        entity.getSenderName(),
                                        entity.getText(),
                                        Instant.ofEpochMilli(entity.getCreatedAt())
                                                .atZone(REQUEST_TIME_ZONE)
                                                .format(LOG_TIMESTAMP_FORMAT)))
                        .toList();
        return new MessageBriefResult(gid, result.getTotalElements(), page, size, items);
    }

    public MessageCursorResult queryMessagesByCursor(
            long gid,
            Long beforeCreatedAt,
            Long beforeMid,
            Long afterCreatedAt,
            Long afterMid,
            int size) {
        validateGid(gid);
        validateCursorQuery(beforeCreatedAt, beforeMid, afterCreatedAt, afterMid, size);
        boolean loadingAfter = afterCreatedAt != null;
        List<MessageEntity> result =
                loadingAfter
                        ? messageRepository.findAfterCursorPage(
                                gid, afterCreatedAt, afterMid, PageRequest.of(0, size + 1))
                        : messageRepository.findCursorPage(
                                gid, beforeCreatedAt, beforeMid, PageRequest.of(0, size + 1));
        boolean hasMore = result.size() > size;
        List<MessageEntity> page =
                new ArrayList<>(result.subList(0, Math.min(size, result.size())));
        if (loadingAfter) {
            Collections.reverse(page);
        }
        Group group =
                groupRepository
                        .findById(gid)
                        .map(messageMapper::toGroupRecord)
                        .orElseGet(() -> messageMapper.toEmptyGroupRecord(gid));
        List<MessageView> items = messageMapper.toMessageViews(page);
        MessageEntity next = hasMore ? (loadingAfter ? page.getFirst() : page.getLast()) : null;
        return new MessageCursorResult(
                group,
                items,
                size,
                hasMore,
                !loadingAfter && next != null ? next.getCreatedAt() : null,
                !loadingAfter && next != null ? next.getMid() : null,
                loadingAfter && next != null ? next.getCreatedAt() : null,
                loadingAfter && next != null ? next.getMid() : null);
    }

    public Map<Long, List<GroupMessagesResponse.Attitude>> queryAttitudes(
            long gid, List<Long> mids) {
        validateGid(gid);
        Set<Long> wanted = new HashSet<>(mids);
        wanted.remove(null);
        if (wanted.isEmpty()) {
            return Map.of();
        }
        Map<Long, List<GroupMessagesResponse.Attitude>> result = new HashMap<>();
        long cursor = Collections.max(wanted) + 1;
        for (int page = 0; page < MAX_ATTITUDE_PAGES && !wanted.isEmpty(); page++) {
            List<GroupMessagesResponse.Message> messages =
                    requireMessages(
                            groupMessagesApi.messages(new GroupMessagesRequest(gid, cursor)));
            if (messages.isEmpty()) {
                break;
            }
            for (GroupMessagesResponse.Message message : messages) {
                long mid = requireMid(message);
                if (wanted.remove(mid)) {
                    List<GroupMessagesResponse.Attitude> attitudes =
                            message.attitudeInfo() == null
                                    ? List.of()
                                    : message.attitudeInfo().attitudes();
                    result.put(mid, attitudes == null ? List.of() : attitudes);
                }
            }
            cursor = requireMid(messages.getFirst());
        }
        return result;
    }

    public void setAttitude(long gid, long mid, String attitude, boolean selected) {
        validateGid(gid);
        if (mid <= 0) {
            throw new InvalidRequestException("mid 必须是正整数。");
        }
        String normalized = attitude == null ? "" : attitude.trim();
        if (normalized.isEmpty() || normalized.codePointCount(0, normalized.length()) > 32) {
            throw new InvalidRequestException("表态名称不能为空且不能超过 32 个字符。");
        }
        groupMessagesApi.setAttitude(new GroupAttitudeRequest(gid, mid, normalized, selected));
    }

    @Async
    public void saveBySince(long gid, long sinceTime, Long beforeMid) {
        if (!saveBySinceLock.tryLock()) {
            log.warn("群 {} 历史同步跳过：已有同步任务在运行。", gid);
            return;
        }
        try {
            validateGid(gid);
            long capturedAt = System.currentTimeMillis();
            groupRepository.ensurePlaceholderExists(gid, capturedAt);
            Long cursor = beforeMid != null ? beforeMid : startCursor(gid);
            while (true) {
                List<GroupMessagesResponse.Message> messages =
                        requireMessages(
                                groupMessagesApi.messages(new GroupMessagesRequest(gid, cursor)));
                if (messages.isEmpty()) {
                    break;
                }
                PageCapture capture =
                        capturePage(
                                messages,
                                gid,
                                capturedAt,
                                message -> messageMapper.toMessageTimestamp(message) < sinceTime);
                long oldestTime = messageMapper.toMessageTimestamp(messages.getFirst());
                if (log.isInfoEnabled()) {
                    log.info(
                            "群 {} 历史同步：新增消息 {} 条，忽略 {} 条，最旧消息时间 {}",
                            gid,
                            capture.inserted(),
                            capture.ignored(),
                            formatTimestamp(oldestTime));
                }
                if (capture.reachedBoundary()) {
                    break;
                }
                cursor = requireMid(messages.getFirst());
                sleep(ThreadLocalRandom.current().nextLong(200, 2_001));
            }
            messageRepository.refreshGroupRange(gid);
        } finally {
            saveBySinceLock.unlock();
        }
    }

    private Long startCursor(long gid) {
        long minMid = groupRepository.findMinMid(gid);
        return minMid > 0 ? minMid : null;
    }

    private static String formatTimestamp(long epochMillis) {
        return Instant.ofEpochMilli(epochMillis)
                .atZone(REQUEST_TIME_ZONE)
                .format(LOG_TIMESTAMP_FORMAT);
    }

    public SaveResult sendText(long gid, String content) {
        validateGid(gid);
        if (content == null || content.isBlank()) {
            throw new InvalidRequestException("消息内容不能为空。");
        }
        GroupSendMessageResponse response =
                groupMessagesApi.send(new GroupSendMessageRequest(gid, content));
        if (!response.result()) {
            throw new WeiboException("消息发送失败：result != true。", -1);
        }
        try {
            return saveIncremental(gid);
        } catch (RuntimeException e) {
            throw new MessageSentButSyncFailedException("消息已发出，但本地同步失败，稍后会自动补全。", e);
        }
    }

    public SaveResult sendImage(long gid, MultipartFile file) {
        validateGid(gid);
        if (file == null || file.isEmpty()) {
            throw new InvalidRequestException("图片文件不能为空。");
        }
        String contentType = file.getContentType();
        if (contentType == null || !contentType.startsWith("image/")) {
            throw new InvalidRequestException("仅支持图片文件。");
        }
        if (file.getSize() > MAX_IMAGE_SIZE) {
            throw new InvalidRequestException("图片不能超过 20MB。");
        }
        try {
            byte[] bytes = file.getBytes();
            String md5 = DigestUtils.md5Hex(bytes);
            String filename = file.getOriginalFilename();
            if (filename == null || filename.isBlank()) {
                filename = "image.png";
            }
            GroupMediaUploadInitResponse initResponse =
                    groupMediaApi.initUpload(
                            new GroupMediaUploadInitRequest(
                                    gid, bytes.length, filename, md5, "dm_attachment_pic"));
            GroupMediaUploadResponse uploadResponse =
                    groupMediaApi.upload(
                            bytes, filename, initResponse.fileToken(), gid, initResponse.length());
            GroupSendMessageResponse response =
                    groupMessagesApi.sendImage(
                            new GroupSendImageRequest(gid, uploadResponse.fid()));
            if (!response.result()) {
                throw new WeiboException("图片消息发送失败：result != true。", -1);
            }
            try {
                return saveIncremental(gid);
            } catch (RuntimeException e) {
                throw new MessageSentButSyncFailedException("消息已发出，但本地同步失败，稍后会自动补全。", e);
            }
        } catch (InvalidRequestException | WeiboException | MessageSentButSyncFailedException e) {
            throw e;
        } catch (IOException | RuntimeException e) {
            throw new WeiboException("图片上传失败：" + e.getMessage(), e);
        }
    }

    public SaveResult sendVideo(long gid, MultipartFile file) {
        validateGid(gid);
        if (file == null || file.isEmpty()) {
            throw new InvalidRequestException("视频文件不能为空。");
        }
        String contentType = file.getContentType();
        if (!"video/mp4".equals(contentType)) {
            throw new InvalidRequestException("仅支持 MP4 视频文件。");
        }
        if (file.getSize() > MAX_VIDEO_SIZE) {
            throw new InvalidRequestException("视频不能超过 100MB。");
        }
        try {
            byte[] bytes = file.getBytes();
            String md5 = DigestUtils.md5Hex(bytes);
            String filename = file.getOriginalFilename();
            if (filename == null || filename.isBlank()) {
                filename = "video.mp4";
            }
            VideoProbeResult probeResult = videoProbe.probe(bytes);
            GroupMediaUploadResponse coverResponse =
                    groupMediaApi.uploadCover(probeResult.coverPng(), "cover.png", gid);
            GroupVideoUploadInitResponse initResponse =
                    groupMediaApi.initVideoUpload(
                            new GroupVideoInitRequest(
                                    gid,
                                    bytes.length,
                                    filename,
                                    md5,
                                    probeResult.width(),
                                    probeResult.height(),
                                    probeResult.duration()));
            GroupMediaUploadResponse uploadResponse =
                    groupMediaApi.uploadVideo(
                            bytes,
                            filename,
                            initResponse.fileToken(),
                            initResponse.auth(),
                            gid,
                            initResponse.length(),
                            md5);
            GroupSendMessageResponse response =
                    groupMessagesApi.sendVideo(
                            new GroupSendVideoRequest(
                                    gid, uploadResponse.fid(), coverResponse.fid()));
            if (!response.result()) {
                throw new WeiboException("视频消息发送失败：result != true。", -1);
            }
            try {
                return saveIncremental(gid);
            } catch (RuntimeException e) {
                throw new MessageSentButSyncFailedException("消息已发出，但本地同步失败，稍后会自动补全。", e);
            }
        } catch (InvalidRequestException
                | WeiboException
                | MediaProcessingException
                | MessageSentButSyncFailedException e) {
            throw e;
        } catch (IOException | RuntimeException e) {
            throw new WeiboException("视频上传失败：" + e.getMessage(), e);
        }
    }

    private PageCapture capturePage(
            List<GroupMessagesResponse.Message> messages,
            long gid,
            long capturedAt,
            Predicate<GroupMessagesResponse.Message> reachedBoundary) {
        List<MessageEntity> collected = new ArrayList<>();
        int ignored = 0;
        boolean reached = false;
        for (GroupMessagesResponse.Message message : messages) {
            requireMid(message);
            if (reachedBoundary.test(message)) {
                reached = true;
                ignored++;
            } else {
                var entity = messageMapper.toMessageEntity(message, gid, capturedAt);
                if (entity.isPresent()) {
                    collected.add(entity.orElseThrow());
                } else {
                    ignored++;
                }
            }
        }
        int inserted = messageRepository.insertAllIfAbsent(collected);
        return new PageCapture(inserted, ignored + (collected.size() - inserted), reached);
    }

    public String queryMessageWeiboText(long gid, long mid, boolean retweeted) {
        Map<?, ?> status = requireSharedWeibo(gid, mid, retweeted);
        if (!Boolean.TRUE.equals(status.get("isLongText"))) {
            return Objects.toString(status.get("text"), "");
        }
        String id = requireSharedWeiboId(status);
        var response = longTextApi.longText(new LongTextRequest(id));
        if (response == null || response.ok() != 1 || response.data() == null) {
            throw new WeiboException("微博全文暂不可用。", -1);
        }
        String text = response.data().longTextContentRaw();
        if (text == null || text.isBlank()) {
            String html = response.data().longTextContent();
            text =
                    html == null
                            ? ""
                            : HtmlUtils.htmlUnescape(
                                    HTML_TAG_PATTERN
                                            .matcher(BR_TAG_PATTERN.matcher(html).replaceAll("\n"))
                                            .replaceAll(""));
        }
        if (text.isBlank()) {
            throw new WeiboException("微博全文暂不可用。", -1);
        }
        return text;
    }

    public <T> T streamMessageWeiboVideo(
            long gid, long mid, boolean retweeted, String range, ResponseExtractor<T> extractor) {
        return streamMessageWeiboVideo(gid, mid, retweeted, 0, range, extractor);
    }

    public <T> T streamMessageWeiboVideo(
            long gid,
            long mid,
            boolean retweeted,
            int videoIndex,
            String range,
            ResponseExtractor<T> extractor) {
        validateVideoIndex(videoIndex);
        String id = requireSharedWeiboId(requireSharedWeibo(gid, mid, retweeted));
        return postDetailApi.streamVideo(id, videoIndex, range, extractor);
    }

    public WeiboVideoCover queryMessageWeiboCover(long gid, long mid, boolean retweeted) {
        return queryMessageWeiboCover(gid, mid, retweeted, 0);
    }

    public WeiboVideoCover queryMessageWeiboCover(
            long gid, long mid, boolean retweeted, int videoIndex) {
        validateVideoIndex(videoIndex);
        String id = requireSharedWeiboId(requireSharedWeibo(gid, mid, retweeted));
        JsonNode detail = postDetailApi.query(id);
        List<JsonNode> pages = videoCoverPages(detail);
        JsonNode page = videoIndex < pages.size() ? pages.get(videoIndex) : null;
        String cover = page == null ? "" : page.path("page_pic").asText("");
        if (cover.isBlank()
                || (!retweeted && videoCovers(detail.path("retweeted_status")).contains(cover))) {
            throw new ResourceNotFoundException("该微博没有视频封面。");
        }
        return new WeiboVideoCover(
                imageProxyService.fetch(cover), videoPageUrl(page), videoDuration(page));
    }

    private void validateVideoIndex(int videoIndex) {
        if (videoIndex < 0) {
            throw new InvalidRequestException("videoIndex 不能小于 0。");
        }
    }

    private int videoDuration(JsonNode page) {
        double raw = page.path("media_info").path("duration").asDouble(0);
        return raw > 0 ? (int) Math.round(raw) : 0;
    }

    private String videoPageUrl(JsonNode page) {
        String pageUrl = validVideoPageUrl(page.path("page_url").asText());
        return pageUrl.isEmpty()
                ? validVideoPageUrl(page.path("media_info").path("h5_url").asText())
                : pageUrl;
    }

    private String validVideoPageUrl(String candidate) {
        try {
            URI uri = URI.create(candidate);
            if (("http".equalsIgnoreCase(uri.getScheme())
                            || "https".equalsIgnoreCase(uri.getScheme()))
                    && uri.getHost() != null
                    && uri.getUserInfo() == null) {
                return uri.toASCIIString();
            }
        } catch (IllegalArgumentException ignored) {
            return "";
        }
        return "";
    }

    private Map<?, ?> requireSharedWeibo(long gid, long mid, boolean retweeted) {
        validateGid(gid);
        Message message = requireLocalMessage(gid, mid);
        if (message.mediaType() != 14
                || message.urlObjects().isEmpty()
                || !(message.urlObjects().getFirst().get("status") instanceof Map<?, ?> status)) {
            throw new InvalidRequestException("该消息不是微博分享。");
        }
        if (!retweeted) {
            return status;
        }
        if (status.get("retweeted_status") instanceof Map<?, ?> original) {
            return original;
        }
        throw new ResourceNotFoundException("本地微博分享缺少原微博。");
    }

    private String requireSharedWeiboId(Map<?, ?> status) {
        String id = Objects.toString(status.get("idstr"), "");
        if (id.isBlank()) {
            throw new ResourceNotFoundException("本地微博分享缺少微博 ID。");
        }
        return id;
    }

    private Set<String> videoCovers(JsonNode status) {
        Set<String> covers = new HashSet<>();
        for (JsonNode page : videoCoverPages(status)) {
            String cover = page.path("page_pic").asText("");
            if (!cover.isBlank()) {
                covers.add(cover);
            }
        }
        return covers;
    }

    private List<JsonNode> videoCoverPages(JsonNode status) {
        List<JsonNode> pages = new ArrayList<>();
        JsonNode page = status.path("page_info");
        if (("video".equals(page.path("object_type").asText())
                        || "5".equals(page.path("type").asText())
                        || page.path("media_info").isObject())
                && !page.path("page_pic").asText("").isBlank()) {
            pages.add(page);
        }
        for (JsonNode item : status.path("mix_media_info").path("items")) {
            if ("video".equals(item.path("type").asText())) {
                JsonNode data = item.path("data");
                if (!data.path("page_pic").asText("").isBlank()) {
                    pages.add(data);
                }
            }
        }
        return pages;
    }

    public MediaBinary queryMessageMedia(long gid, long mid, String variant) {
        validateGid(gid);
        if (!"preview".equals(variant) && !"original".equals(variant)) {
            throw new InvalidRequestException("variant 必须是 preview 或 original。");
        }
        Message message = requireLocalMessage(gid, mid);
        GroupMediaRequest request = mediaRequest(message, variant);
        try {
            var response = groupMediaApi.download(request);
            if (response == null || !response.getStatusCode().is2xxSuccessful()) {
                throw new WeiboException("群消息媒体下载失败。", -1);
            }
            return heicConverter.convertIfHeic(messageMapper.toMediaBinary(response));
        } catch (WeiboException | MediaProcessingException e) {
            throw e;
        } catch (RuntimeException e) {
            throw new WeiboException("群消息媒体下载失败。", -1, e);
        }
    }

    public MediaBinary downloadMessageFile(long gid, long mid) {
        validateGid(gid);
        Message message = requireLocalMessage(gid, mid);
        if (message.mediaType() != 5) {
            throw new InvalidRequestException("该消息不是文件消息。");
        }
        GroupMediaRequest request =
                new GroupMediaRequest(requireMediaReference(message.fid()), null);
        try {
            var response = groupMediaApi.download(request);
            if (response == null || !response.getStatusCode().is2xxSuccessful()) {
                throw new WeiboException("群消息媒体下载失败。", -1);
            }
            return messageMapper.toMediaBinary(response);
        } catch (WeiboException e) {
            throw e;
        } catch (RuntimeException e) {
            throw new WeiboException("群消息媒体下载失败。", -1, e);
        }
    }

    public <T> T streamMessageVideo(long gid, long mid, ResponseExtractor<T> responseExtractor) {
        return streamMessageVideo(gid, mid, new HttpHeaders(), responseExtractor);
    }

    public <T> T streamMessageVideo(
            long gid,
            long mid,
            @SuppressWarnings("PMD.LooseCoupling") HttpHeaders requestHeaders,
            ResponseExtractor<T> responseExtractor) {
        validateGid(gid);
        Message message = requireLocalMessage(gid, mid);
        if (!messageMapper.isVideo(message)) {
            throw new InvalidRequestException("该消息不是视频消息。");
        }
        GroupMediaRequest request =
                new GroupMediaRequest(requireMediaReference(message.fid()), null);
        try {
            return groupMediaApi.stream(
                    request,
                    requestHeaders,
                    response -> {
                        if (!response.getStatusCode().is2xxSuccessful()
                                && response.getStatusCode()
                                        != HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE) {
                            throw new WeiboException("群消息媒体下载失败。", -1);
                        }
                        return responseExtractor.extractData(response);
                    });
        } catch (WeiboCookieExpiredException | WeiboRateLimitException e) {
            throw e;
        } catch (RuntimeException e) {
            throw new WeiboException("群消息媒体下载失败。", -1, e);
        }
    }

    private GroupMediaRequest mediaRequest(Message message, String variant) {
        if ("original".equals(variant)) {
            if (message.mediaType() != 1) {
                throw new InvalidRequestException("original 仅支持图片消息。");
            }
            return new GroupMediaRequest(requireMediaReference(message.fid()), "origin");
        }
        if (message.mediaType() == 1) {
            return new GroupMediaRequest(requireMediaReference(message.fid()), "compress");
        }
        if (messageMapper.isVideo(message)) {
            if (!message.videoCoverFid().isBlank()) {
                return new GroupMediaRequest(message.videoCoverFid(), null);
            }
            throw new ResourceNotFoundException("本地群消息媒体引用不存在。");
        }
        throw new InvalidRequestException("该消息类型不支持 preview。");
    }

    private Message requireLocalMessage(long gid, long mid) {
        Message message =
                messageMapper.toMessageRecord(
                        messageRepository
                                .findById(mid)
                                .orElseThrow(() -> new ResourceNotFoundException("本地群消息不存在。")));
        if (message.gid() != gid) {
            throw new ResourceNotFoundException("本地群消息不存在。");
        }
        return message;
    }

    private GroupListView toGroupListView(
            GroupEntity entity, boolean autoCapture, Message latestMessage, long messageCount) {
        Group group = messageMapper.toGroupRecord(entity);
        String senderName = latestMessage == null ? "" : latestMessage.senderName();
        String message = latestMessage == null ? "" : latestMessage.text();
        if (latestMessage != null && (message == null || message.isBlank())) {
            message = "[" + latestMessage.msgTypeName() + "]";
        }
        return new GroupListView(
                group.gid(),
                group.name(),
                group.avatar(),
                group.memberCount(),
                group.maxMember(),
                group.ownerId(),
                group.admins(),
                group.summary(),
                group.groupType(),
                autoCapture,
                senderName == null ? "" : senderName,
                message,
                messageCount);
    }

    private String requireMediaReference(String reference) {
        if (reference == null || reference.isBlank()) {
            throw new ResourceNotFoundException("本地群消息媒体引用不存在。");
        }
        return reference;
    }

    private List<GroupMessagesResponse.Message> requireMessages(GroupMessagesResponse response) {
        if (response == null || !response.result()) {
            throw new WeiboException("群消息响应失败：result != true。", -1);
        }
        if (response.messages() == null) {
            throw new WeiboException("群消息响应缺少 messages。", -1);
        }
        return response.messages();
    }

    private long requireMid(GroupMessagesResponse.Message message) {
        if (message == null || message.id() == null) {
            throw new WeiboException("群消息响应缺少消息 mid。", -1);
        }
        return message.id();
    }

    private void validateGid(long gid) {
        if (gid <= 0) {
            throw new InvalidRequestException("gid 必须大于 0。");
        }
    }

    @SuppressWarnings("DuplicatedCode")
    private void validateQuery(Long start, Long end, int page, int size) {
        if (page < 1) {
            throw new InvalidRequestException("page 必须大于等于 1。");
        }
        if (size < 1 || size > 100) {
            throw new InvalidRequestException("size 必须介于 1 和 100 之间。");
        }
        if (start != null && end != null && start > end) {
            throw new InvalidRequestException("start 不能晚于 end。");
        }
    }

    private void validateCursorQuery(
            Long beforeCreatedAt, Long beforeMid, Long afterCreatedAt, Long afterMid, int size) {
        if ((beforeCreatedAt == null) != (beforeMid == null)) {
            throw new InvalidRequestException("beforeCreatedAt 和 beforeMid 必须同时提供或同时省略。");
        }
        if ((afterCreatedAt == null) != (afterMid == null)) {
            throw new InvalidRequestException("afterCreatedAt 和 afterMid 必须同时提供或同时省略。");
        }
        if (beforeCreatedAt != null && afterCreatedAt != null) {
            throw new InvalidRequestException("before 游标和 after 游标不能同时提供。");
        }
        if (size < 1 || size > 100) {
            throw new InvalidRequestException("size 必须介于 1 和 100 之间。");
        }
    }

    private static void sleep(long millis) {
        try {
            Thread.sleep(millis);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new WeiboException("群消息拉取等待被中断。", -1, e);
        }
    }
}
