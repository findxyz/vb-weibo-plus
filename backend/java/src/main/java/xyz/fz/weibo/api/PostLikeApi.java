package xyz.fz.weibo.api;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.HttpCookie;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Component;
import org.springframework.web.util.UriUtils;
import xyz.fz.weibo.client.WeiboConstants;
import xyz.fz.weibo.client.WeiboCookieHolder;
import xyz.fz.weibo.client.WeiboHttpClient;
import xyz.fz.weibo.client.exception.WeiboCookieExpiredException;
import xyz.fz.weibo.client.exception.WeiboException;
import xyz.fz.weibo.domain.PostLikeState;
import xyz.fz.weibo.exception.InvalidRequestException;

@Component
public class PostLikeApi {

    private static final String STATUS_URL = "https://weibo.com/ajax/statuses/";

    private final WeiboHttpClient client;
    private final WeiboCookieHolder credential;
    private final ObjectMapper objectMapper;
    private final PostDetailApi postDetailApi;

    public PostLikeApi(
            WeiboHttpClient client,
            WeiboCookieHolder credential,
            ObjectMapper objectMapper,
            PostDetailApi postDetailApi) {
        this.client = client;
        this.credential = credential;
        this.objectMapper = objectMapper;
        this.postDetailApi = postDetailApi;
    }

    public PostLikeState query(long id) {
        requireId(id);
        JsonNode body = requireSuccess(postDetailApi.get(Long.toString(id)));
        JsonNode status = body.path("attitudes_status");
        JsonNode count = body.path("attitudes_count");
        if (!Long.toString(id).equals(body.path("idstr").asText())
                || !status.isIntegralNumber()
                || !status.canConvertToInt()
                || (status.intValue() != 0 && status.intValue() != 1)
                || !count.isIntegralNumber()
                || !count.canConvertToInt()
                || count.intValue() < 0) {
            throw new WeiboException("微博点赞状态不完整，请重试。", -1);
        }
        return new PostLikeState(
                status.intValue() == 1,
                count.intValue(),
                optionalNonNegativeInt(body.path("comments_count")));
    }

    public void setLike(long id, boolean liked) {
        requireId(id);
        postWithXsrf(
                STATUS_URL + (liked ? "setLike" : "cancelLike"), Map.of("id", Long.toString(id)));
    }

    void postWithXsrf(String url, Map<String, String> form) {
        String current = credential.get();
        if (current == null || current.isBlank()) {
            throw new WeiboCookieExpiredException("未登录，请扫码登录后重试。");
        }
        Map<String, String> headers = new LinkedHashMap<>(WeiboConstants.HEADERS_AJAX);
        headers.put(HttpHeaders.COOKIE, current);
        ResponseEntity<String> page =
                client.getForString("https://weibo.com/", null, headers, false);
        Map<String, String> cookies = parseCookiePairs(current);
        for (String value : page.getHeaders().getOrEmpty(HttpHeaders.SET_COOKIE)) {
            for (HttpCookie cookie : HttpCookie.parse(value)) {
                String name = cookie.getName();
                String cookieValue = cookie.getValue();
                if (("XSRF-TOKEN".equals(name) || "WBPSESS".equals(name))
                        && cookieValue != null
                        && !cookieValue.isBlank()) {
                    cookies.put(name, cookieValue.trim());
                }
            }
        }
        String rawXsrf = cookies.get("XSRF-TOKEN");
        if (page.getStatusCode().value() != 200 || rawXsrf == null || rawXsrf.isBlank()) {
            throw new WeiboException("无法获取微博点赞验证信息，请重新登录后重试。", -1);
        }
        headers.put(HttpHeaders.COOKIE, formatCookiePairs(cookies));
        headers.put(HttpHeaders.ORIGIN, "https://weibo.com");
        headers.put("X-XSRF-TOKEN", UriUtils.decode(rawXsrf, StandardCharsets.UTF_8));
        requireSuccess(client.postFormOnce(url, form, headers, false));
    }

    private Map<String, String> parseCookiePairs(String rawCookie) {
        Map<String, String> pairs = new LinkedHashMap<>();
        for (String segment : rawCookie.split(";")) {
            int eq = segment.indexOf('=');
            if (eq <= 0) {
                continue;
            }
            String name = segment.substring(0, eq).trim();
            if (!name.isEmpty()) {
                pairs.put(name, segment.substring(eq + 1).trim());
            }
        }
        return pairs;
    }

    private String formatCookiePairs(Map<String, String> pairs) {
        StringBuilder cookieHeader = new StringBuilder();
        pairs.forEach((name, value) -> {
            if (!cookieHeader.isEmpty()) {
                cookieHeader.append("; ");
            }
            cookieHeader.append(name).append('=').append(value);
        });
        return cookieHeader.toString();
    }

    private Integer optionalNonNegativeInt(JsonNode node) {
        if (node.isIntegralNumber() && node.canConvertToInt() && node.intValue() >= 0) {
            return node.intValue();
        }
        return null;
    }

    private void requireId(long id) {
        if (id <= 0) {
            throw new InvalidRequestException("微博数字 ID 必须大于 0。");
        }
    }

    private JsonNode requireSuccess(ResponseEntity<String> response) {
        try {
            JsonNode body =
                    response.getBody() == null ? null : objectMapper.readTree(response.getBody());
            if (response.getStatusCode().value() != 200
                    || body == null
                    || body.path("ok").asInt() <= 0) {
                int code = body == null ? -1 : body.path("error_code").asInt(-1);
                if (code == 20062 || code == 20067) {
                    throw new WeiboException("微博要求安全验证，请前往微博网页版完成验证后重试。", code);
                }
                throw new WeiboException("微博点赞接口请求失败，请稍后重试。", -1);
            }
            return body;
        } catch (JsonProcessingException e) {
            throw new WeiboException("微博点赞接口返回无效响应，请稍后重试。", -1, e);
        }
    }
}
