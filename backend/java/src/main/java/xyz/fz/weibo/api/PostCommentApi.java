package xyz.fz.weibo.api;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.URI;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Component;
import org.springframework.web.util.UriComponentsBuilder;
import xyz.fz.weibo.client.WeiboConstants;
import xyz.fz.weibo.client.WeiboHttpClient;
import xyz.fz.weibo.client.exception.WeiboException;
import xyz.fz.weibo.domain.PostCommentPage;
import xyz.fz.weibo.domain.PostCommentReplyTarget;
import xyz.fz.weibo.domain.PostCommentUser;
import xyz.fz.weibo.domain.PostCommentView;
import xyz.fz.weibo.domain.PostImageView;
import xyz.fz.weibo.exception.InvalidRequestException;

@Component
public class PostCommentApi {

    private static final String BUILD_COMMENTS_URL =
            "https://weibo.com/ajax/statuses/buildComments";
    private static final String STATUS_URL = "https://weibo.com/ajax/statuses/";
    private static final DateTimeFormatter CREATED_AT_FORMAT =
            DateTimeFormatter.ofPattern("EEE MMM dd HH:mm:ss Z yyyy", Locale.ENGLISH);

    private final WeiboHttpClient client;
    private final ObjectMapper objectMapper;
    private final PostLikeApi postLikeApi;

    public PostCommentApi(
            WeiboHttpClient client, ObjectMapper objectMapper, PostLikeApi postLikeApi) {
        this.client = client;
        this.objectMapper = objectMapper;
        this.postLikeApi = postLikeApi;
    }

    public PostCommentPage queryComments(long postId, long postUid, String maxId, int count) {
        if (postId <= 0) {
            throw new InvalidRequestException("微博数字 ID 必须大于 0。");
        }
        requireUid(postUid);
        requireCount(count);
        final String cursor = normalizeMaxId(maxId);
        final boolean firstPage = cursor == null || "0".equals(cursor);
        Map<String, String> params = new LinkedHashMap<>();
        params.put("flow", "0");
        params.put("is_reload", "1");
        params.put("id", Long.toString(postId));
        params.put("is_show_bulletin", "2");
        params.put("is_mix", "0");
        params.put("count", Integer.toString(count));
        params.put("uid", Long.toString(postUid));
        params.put("fetch_level", "0");
        params.put("locale", "zh-CN");
        if (!firstPage) {
            params.put("max_id", cursor);
        }
        return parsePage(requestComments(params), postUid, true, firstPage);
    }

    public PostCommentPage queryReplies(
            String rootCommentId, long postUid, String maxId, int count) {
        final String normalizedRoot = requirePositiveId(rootCommentId);
        requireUid(postUid);
        requireCount(count);
        final String cursor = normalizeMaxId(maxId);
        final boolean firstPage = cursor == null || "0".equals(cursor);
        Map<String, String> params = new LinkedHashMap<>();
        params.put("flow", "0");
        params.put("is_reload", "1");
        params.put("id", normalizedRoot);
        params.put("is_show_bulletin", "2");
        params.put("is_mix", "1");
        params.put("fetch_level", "1");
        params.put("max_id", cursor == null ? "0" : cursor);
        params.put("count", Integer.toString(count));
        params.put("uid", Long.toString(postUid));
        params.put("locale", "zh-CN");
        return parsePage(requestComments(params), postUid, false, firstPage);
    }

    public void setLike(String commentId, boolean liked) {
        String normalizedId = requirePositiveId(commentId);
        Map<String, String> form = new LinkedHashMap<>();
        form.put("object_id", normalizedId);
        form.put("object_type", "comment");
        postLikeApi.postWithXsrf(STATUS_URL + (liked ? "updateLike" : "destroyLike"), form);
    }

    private JsonNode requestComments(Map<String, String> params) {
        ResponseEntity<String> response =
                client.getForString(BUILD_COMMENTS_URL, params, WeiboConstants.HEADERS_AJAX, true);
        try {
            JsonNode body =
                    response.getBody() == null ? null : objectMapper.readTree(response.getBody());
            if (response.getStatusCode().value() != 200
                    || body == null
                    || body.path("ok").asInt() <= 0) {
                throw new WeiboException("微博评论接口请求失败，请稍后重试。", -1);
            }
            return body;
        } catch (JsonProcessingException e) {
            throw new WeiboException("微博评论接口返回无效响应，请稍后重试。", -1, e);
        }
    }

    private PostCommentPage parsePage(
            JsonNode body, long postUid, boolean includeReplies, boolean firstPage) {
        List<PostCommentView> items = new ArrayList<>();
        JsonNode data = body.path("data");
        if (data.isArray()) {
            for (JsonNode item : data) {
                if (item.isObject()) {
                    items.add(parseComment(item, postUid, includeReplies));
                }
            }
        }
        int total = nonNegativeInt(body.path("total_number"));
        boolean allAccounted =
                firstPage && total > 0 && accountedCount(items, includeReplies) >= total;
        String nextMaxId =
                items.isEmpty() || allAccounted ? null : positiveCursor(body.path("max_id"));
        return new PostCommentPage(List.copyOf(items), total, nextMaxId, nextMaxId != null);
    }

    private int accountedCount(List<PostCommentView> items, boolean includeReplies) {
        Set<String> seen = new LinkedHashSet<>();
        long count = 0;
        for (PostCommentView item : items) {
            if (!item.id().isEmpty() && !seen.add(item.id())) {
                continue;
            }
            count += 1;
            if (includeReplies) {
                count += Math.max(item.replyCount(), item.replies().size());
            }
        }
        return count > Integer.MAX_VALUE ? Integer.MAX_VALUE : (int) count;
    }

    private PostCommentView parseComment(JsonNode node, long postUid, boolean includeReplies) {
        String id = nonBlankId(node, "idstr", "id");
        String rootId = nonBlankId(node, "rootidstr", "rootid");
        if (rootId.isEmpty()) {
            rootId = id;
        }
        PostCommentUser user = parseUser(node.path("user"));
        int likeCount =
                node.has("like_counts")
                        ? nonNegativeInt(node.path("like_counts"))
                        : nonNegativeInt(node.path("like_count"));
        List<PostCommentView> replies = List.of();
        int replyCount = 0;
        if (includeReplies) {
            replyCount = nonNegativeInt(node.path("total_number"));
            replies = parsePreviewReplies(node.path("comments"), postUid);
        }
        return new PostCommentView(
                id,
                rootId,
                node.path("text").asText(""),
                node.path("text_raw").asText(""),
                parseCreatedAt(node.path("created_at").asText("")),
                stripHtml(node.path("source").asText("")).trim(),
                node.path("liked").asBoolean(false),
                likeCount,
                user.uid() > 0 && user.uid() == postUid,
                node.path("isLikedByMblogAuthor").asBoolean(false),
                user,
                parsePics(node),
                replyCount,
                replies,
                parseReplyTarget(node.path("reply_comment")));
    }

    private List<PostCommentView> parsePreviewReplies(JsonNode commentsNode, long postUid) {
        if (!commentsNode.isArray() || commentsNode.isEmpty()) {
            return List.of();
        }
        List<PostCommentView> replies = new ArrayList<>();
        for (JsonNode child : commentsNode) {
            if (child.isObject()) {
                replies.add(parseComment(child, postUid, false));
            }
        }
        return List.copyOf(replies);
    }

    private PostCommentUser parseUser(JsonNode user) {
        if (!user.isObject()) {
            return new PostCommentUser(0L, "", "", "", false);
        }
        long uid = parseLong(user.path("id"));
        String screenName = user.path("screen_name").asText("");
        String avatar = firstNonBlank(user.path("avatar_large"), user.path("profile_image_url"));
        String profileUrl = user.path("profile_url").asText("");
        boolean verified = user.path("verified").asBoolean(false);
        return new PostCommentUser(uid, screenName, avatar, profileUrl, verified);
    }

    private PostCommentReplyTarget parseReplyTarget(JsonNode reply) {
        if (!reply.isObject()) {
            return null;
        }
        String commentId = nonBlankId(reply, "idstr", "id");
        JsonNode user = reply.path("user");
        long uid = parseLong(user.path("id"));
        String screenName = user.path("screen_name").asText("");
        if (commentId.isEmpty() && screenName.isEmpty()) {
            return null;
        }
        return new PostCommentReplyTarget(commentId, uid, screenName);
    }

    private List<PostImageView> parsePics(JsonNode node) {
        if (node.has("pic_num")
                && !node.path("pic_num").isNull()
                && nonNegativeInt(node.path("pic_num")) == 0
                && !node.path("pic").isObject()) {
            return List.of();
        }
        String commentId = nonBlankId(node, "idstr", "id");
        List<PostImageView> pics = new ArrayList<>();
        Set<String> seenPids = new LinkedHashSet<>();
        JsonNode urlStruct = node.path("url_struct");
        if (urlStruct.isArray()) {
            for (JsonNode entry : urlStruct) {
                if (belongsToComment(node, entry, commentId)) {
                    collectUrlStructPics(entry, seenPids, pics);
                }
            }
        }
        if (pics.isEmpty() && node.path("pic").isObject()) {
            PostImageView single = parseSinglePic(node.path("pic"));
            if (single != null) {
                pics.add(single);
            }
        }
        return List.copyOf(pics);
    }

    private boolean belongsToComment(JsonNode node, JsonNode entry, String commentId) {
        String ownerId = nonBlankId(entry.path("vip_gif"), "comment_id_str", "comment_id");
        if (!ownerId.isEmpty() && !commentId.isEmpty()) {
            return ownerId.equals(commentId);
        }
        String shortUrl = entry.path("short_url").asText("").trim();
        if (shortUrl.isEmpty()) {
            return true;
        }
        JsonNode mixMediaIds = node.path("mix_media_ids");
        if (mixMediaIds.isArray()) {
            for (JsonNode item : mixMediaIds) {
                if (shortUrl.equals(item.asText("").trim())) {
                    return true;
                }
            }
            return false;
        }
        String textRaw = node.path("text_raw").asText("");
        String text = node.path("text").asText("");
        if (!textRaw.isEmpty() || !text.isEmpty()) {
            return textRaw.contains(shortUrl) || text.contains(shortUrl);
        }
        return true;
    }

    private void collectUrlStructPics(
            JsonNode entry, Set<String> seenPids, List<PostImageView> pics) {
        JsonNode picInfos = entry.path("pic_infos");
        if (!picInfos.isObject() || picInfos.isEmpty()) {
            return;
        }
        JsonNode picIds = entry.path("pic_ids");
        if (picIds.isArray() && !picIds.isEmpty()) {
            for (JsonNode pidNode : picIds) {
                String pid = pidNode.asText("").trim();
                if (!pid.isEmpty() && seenPids.add(pid)) {
                    PostImageView view = buildPicView(pid, picInfos.path(pid));
                    if (view != null) {
                        pics.add(view);
                    }
                }
            }
            return;
        }
        for (Map.Entry<String, JsonNode> pair : picInfos.properties()) {
            String pid = pair.getKey();
            if (!pid.isEmpty() && seenPids.add(pid)) {
                PostImageView view = buildPicView(pid, pair.getValue());
                if (view != null) {
                    pics.add(view);
                }
            }
        }
    }

    private PostImageView parseSinglePic(JsonNode pic) {
        String pid = pic.path("pid").asText("").trim();
        if (pid.isEmpty()) {
            pid = "comment-pic";
        }
        return buildPicView(pid, pic);
    }

    private PostImageView buildPicView(String pid, JsonNode info) {
        if (!info.isObject()) {
            return null;
        }
        JsonNode thumbnail = firstImage(info, "bmiddle", "thumbnail", "large");
        JsonNode original =
                firstImage(info, "woriginal", "largest", "original", "large", "bmiddle");
        String thumbUrl =
                proxyCommentImage(thumbnail == null ? "" : thumbnail.path("url").asText(""));
        String origUrl = proxyCommentImage(original == null ? "" : original.path("url").asText(""));
        if (thumbUrl.isEmpty() && origUrl.isEmpty()) {
            return null;
        }
        if (thumbUrl.isEmpty()) {
            thumbUrl = origUrl;
        }
        if (origUrl.isEmpty()) {
            origUrl = thumbUrl;
        }
        return new PostImageView(
                pid,
                thumbnail == null ? 0 : nonNegativeInt(thumbnail.path("width")),
                thumbnail == null ? 0 : nonNegativeInt(thumbnail.path("height")),
                original == null ? 0 : nonNegativeInt(original.path("width")),
                original == null ? 0 : nonNegativeInt(original.path("height")),
                thumbUrl,
                origUrl);
    }

    private JsonNode firstImage(JsonNode info, String... keys) {
        for (String key : keys) {
            JsonNode candidate = info.path(key);
            if (candidate.isObject() && !candidate.path("url").asText("").isBlank()) {
                return candidate;
            }
        }
        if (!info.path("url").asText("").isBlank()) {
            return info;
        }
        return null;
    }

    private String proxyCommentImage(String rawUrl) {
        if (rawUrl == null || rawUrl.isBlank()) {
            return "";
        }
        String normalized = rawUrl.startsWith("//") ? "https:" + rawUrl : rawUrl.trim();
        try {
            URI uri = URI.create(normalized);
            String scheme = uri.getScheme();
            String host = uri.getHost();
            if (scheme == null
                    || !("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme))
                    || host == null
                    || !host.toLowerCase(Locale.ROOT).endsWith(".sinaimg.cn")
                    || uri.getUserInfo() != null) {
                return "";
            }
            return UriComponentsBuilder.fromPath("/chat/image")
                    .queryParam("url", "{url}")
                    .encode()
                    .buildAndExpand(Map.of("url", normalized))
                    .toUriString();
        } catch (IllegalArgumentException ignored) {
            return "";
        }
    }

    private void requireUid(long uid) {
        if (uid <= 0) {
            throw new InvalidRequestException("博主 UID 必须大于 0。");
        }
    }

    private void requireCount(int count) {
        if (count < 1 || count > 50) {
            throw new InvalidRequestException("count 必须介于 1 和 50 之间。");
        }
    }

    private String requirePositiveId(String value) {
        if (value == null || value.isBlank()) {
            throw new InvalidRequestException("评论数字 ID 必须大于 0。");
        }
        String trimmed = value.trim();
        try {
            long parsed = Long.parseLong(trimmed);
            if (parsed <= 0) {
                throw new InvalidRequestException("评论数字 ID 必须大于 0。");
            }
            return Long.toString(parsed);
        } catch (NumberFormatException e) {
            throw new InvalidRequestException("评论数字 ID 必须大于 0。", e);
        }
    }

    private String normalizeMaxId(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        String trimmed = value.trim();
        try {
            long parsed = Long.parseLong(trimmed);
            if (parsed < 0) {
                throw new InvalidRequestException("maxId 格式无效。");
            }
            return Long.toString(parsed);
        } catch (NumberFormatException e) {
            throw new InvalidRequestException("maxId 格式无效。", e);
        }
    }

    private String positiveCursor(JsonNode node) {
        long parsed = parseLong(node);
        return parsed > 0 ? Long.toString(parsed) : null;
    }

    private String nonBlankId(JsonNode node, String primary, String fallback) {
        String value = node.path(primary).asText("").trim();
        if (!value.isEmpty()) {
            return value;
        }
        JsonNode alt = node.path(fallback);
        if (alt.isIntegralNumber()) {
            return Long.toString(alt.asLong());
        }
        return alt.asText("").trim();
    }

    private long parseLong(JsonNode node) {
        if (node.isIntegralNumber()) {
            return node.asLong();
        }
        if (node.isTextual()) {
            try {
                return Long.parseLong(node.asText().trim());
            } catch (NumberFormatException ignored) {
                return 0L;
            }
        }
        return 0L;
    }

    private int nonNegativeInt(JsonNode node) {
        long value = parseLong(node);
        if (value <= 0) {
            return 0;
        }
        return value > Integer.MAX_VALUE ? Integer.MAX_VALUE : (int) value;
    }

    private long parseCreatedAt(String value) {
        if (value == null || value.isBlank()) {
            return 0L;
        }
        try {
            return ZonedDateTime.parse(value, CREATED_AT_FORMAT).toInstant().toEpochMilli();
        } catch (DateTimeParseException ignored) {
            return 0L;
        }
    }

    private String stripHtml(String source) {
        return source == null ? "" : source.replaceAll("<[^>]*>", "");
    }

    private String firstNonBlank(JsonNode first, JsonNode second) {
        String a = first.asText("").trim();
        if (!a.isEmpty()) {
            return a;
        }
        return second.asText("").trim();
    }
}
