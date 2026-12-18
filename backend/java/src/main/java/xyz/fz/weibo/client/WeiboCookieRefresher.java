package xyz.fz.weibo.client;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.URI;
import java.time.Instant;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.locks.ReentrantLock;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestTemplate;
import org.springframework.web.util.HtmlUtils;

@Component
public class WeiboCookieRefresher {

    private static final Logger log = LoggerFactory.getLogger(WeiboCookieRefresher.class);
    private static final String DEFAULT_WEIBO_HOME_URL = "https://weibo.com/";
    private static final String DEFAULT_CHAT_URL = "https://api.weibo.com/chat";
    private static final String DEFAULT_VERIFY_URL =
            "https://api.weibo.com/webim/2/direct_messages/contacts.json?source="
                    + WeiboConstants.SOURCE
                    + "&count=1";
    private static final int MAX_HOPS = 10;
    private static final long RECOVERY_COOLDOWN_SEC = 30L;
    private static final Pattern JS_REPLACE_PATTERN =
            Pattern.compile(
                    "location\\.replace\\(\\s*(?:\"([^\"]+)\"|'([^']+)')\\s*\\)",
                    Pattern.CASE_INSENSITIVE);
    private static final Pattern META_REFRESH_PATTERN =
            Pattern.compile(
                    "<meta[^>]+http-equiv\\s*=\\s*['\"]?refresh['\"]?"
                            + "[^>]*content\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)')",
                    Pattern.CASE_INSENSITIVE | Pattern.DOTALL);
    private static final Pattern META_URL_PATTERN =
            Pattern.compile("\\burl\\s*=\\s*(.+)", Pattern.CASE_INSENSITIVE | Pattern.DOTALL);

    private final RestTemplate restTemplate;
    private final WeiboCookieHolder cookieHolder;
    private final ObjectMapper objectMapper;
    private final String weiboHomeUrl;
    private final String chatUrl;
    private final String verifyUrl;
    private final String ssoBaseUrl;
    private final boolean enforceHttpsAndHostWhitelist;
    private final ReentrantLock refreshLock = new ReentrantLock();
    private volatile long lastRecoverySuccessEpochSec;

    @Autowired
    public WeiboCookieRefresher(
            RestTemplate restTemplate, WeiboCookieHolder cookieHolder, ObjectMapper objectMapper) {
        this(
                restTemplate,
                cookieHolder,
                objectMapper,
                DEFAULT_WEIBO_HOME_URL,
                DEFAULT_CHAT_URL,
                DEFAULT_VERIFY_URL,
                "https://login.sina.com.cn/sso/login.php",
                true);
    }

    WeiboCookieRefresher(
            RestTemplate restTemplate,
            WeiboCookieHolder cookieHolder,
            ObjectMapper objectMapper,
            String weiboHomeUrl,
            String chatUrl,
            String verifyUrl,
            String ssoBaseUrl,
            boolean enforceHttpsAndHostWhitelist) {
        this.restTemplate = restTemplate;
        this.cookieHolder = cookieHolder;
        this.objectMapper = objectMapper;
        this.weiboHomeUrl = weiboHomeUrl;
        this.chatUrl = chatUrl;
        this.verifyUrl = verifyUrl;
        this.ssoBaseUrl = ssoBaseUrl;
        this.enforceHttpsAndHostWhitelist = enforceHttpsAndHostWhitelist;
    }

    public boolean refreshPeriodic() {
        return refresh(false);
    }

    public boolean refreshOnExpired() {
        long nowSec = Instant.now().getEpochSecond();
        if (lastRecoverySuccessEpochSec > 0
                && nowSec - lastRecoverySuccessEpochSec <= RECOVERY_COOLDOWN_SEC) {
            return true;
        }
        return refresh(true);
    }

    private boolean refresh(boolean recovery) {
        refreshLock.lock();
        try {
            long nowSec = Instant.now().getEpochSecond();
            if (recovery
                    && lastRecoverySuccessEpochSec > 0
                    && nowSec - lastRecoverySuccessEpochSec <= RECOVERY_COOLDOWN_SEC) {
                return true;
            }
            WeiboCookieJar liveJar = cookieHolder.snapshotJar();
            if (liveJar.isEmpty()) {
                return false;
            }
            if (recovery && !liveJar.hasSsoCookies(nowSec)) {
                return false;
            }
            Map<String, StoredCookie> baseline = liveJar.snapshotMap();
            WeiboCookieJar staged = liveJar.copy();

            boolean ok;
            if (recovery || liveJar.shouldProactivelyRenewSso(nowSec)) {
                ok = followPage(staged, buildSsoUrl(), weiboHomeUrl, MAX_HOPS);
            } else {
                ok = followPage(staged, weiboHomeUrl, weiboHomeUrl, MAX_HOPS);
                if (ok && !staged.hasMutatedSso(baseline)) {
                    followPage(staged, chatUrl, weiboHomeUrl, 4);
                }
            }

            if (staged.hasMutatedSso(baseline)) {
                return verifyAndCommit(baseline, staged, recovery);
            }
            if (!ok) {
                return false;
            }
            return verifyAndCommit(baseline, staged, recovery);
        } catch (RuntimeException e) {
            log.atWarn().addArgument(e::getMessage).log("自动刷新 Cookie 失败：{}");
            return false;
        } finally {
            refreshLock.unlock();
        }
    }

    private boolean verifyAndCommit(
            Map<String, StoredCookie> baseline, WeiboCookieJar staged, boolean recovery) {
        if (!verifyStaged(staged)) {
            return false;
        }
        WeiboCookieJar currentLive = cookieHolder.snapshotJar();
        if (!currentLive.hasSameCoreCredentials(baseline)) {
            log.info("检测到新的扫码登录凭据，跳过本次自动刷新回写");
            return true;
        }
        boolean changed = currentLive.mergeStagedDelta(baseline, staged);
        if (changed) {
            cookieHolder.setCookies(currentLive.snapshot());
            if (log.isInfoEnabled()) {
                log.info("已通过 HTTP 沙箱自动刷新 Cookie（模式 = {}）", recovery ? "恢复" : "定时");
            }
        }
        if (recovery) {
            lastRecoverySuccessEpochSec = Instant.now().getEpochSecond();
        }
        return changed || recovery;
    }

    private boolean verifyStaged(WeiboCookieJar staged) {
        URI uri = URI.create(verifyUrl);
        long nowSec = Instant.now().getEpochSecond();
        String cookieHeader = staged.cookieHeaderFor(uri.getHost(), safePath(uri), nowSec);
        if (cookieHeader.isEmpty()) {
            return false;
        }
        @SuppressWarnings("PMD.LooseCoupling")
        HttpHeaders headers = new HttpHeaders();
        headers.set(HttpHeaders.USER_AGENT, WeiboConstants.USER_AGENT);
        headers.set(HttpHeaders.REFERER, weiboHomeUrl);
        headers.set(HttpHeaders.COOKIE, cookieHeader);
        try {
            ResponseEntity<String> resp =
                    restTemplate.exchange(
                            uri, HttpMethod.GET, new HttpEntity<Void>(headers), String.class);
            if (resp.getStatusCode().value() != 200) {
                return false;
            }
            staged.applySetCookieHeaders(
                    uri.getHost(),
                    resp.getHeaders().get(HttpHeaders.SET_COOKIE),
                    Instant.now().getEpochSecond());
            String body = resp.getBody();
            if (body == null || body.isBlank()) {
                return false;
            }
            JsonNode root = objectMapper.readTree(body);
            if (root == null || !root.isObject()) {
                return false;
            }
            JsonNode errorCode = root.get("error_code");
            if (errorCode != null && errorCode.asInt() == 21301) {
                return false;
            }
            JsonNode error = root.get("error");
            return error == null || !"relogin!".equals(error.asText());
        } catch (Exception e) {
            return false;
        }
    }

    private boolean followPage(
            WeiboCookieJar staged, String startUrl, String referer, int maxHops) {
        String currentUrl = startUrl;
        String currentReferer = referer;
        for (int hop = 0; hop <= maxHops; hop++) {
            URI uri;
            try {
                uri = URI.create(currentUrl);
            } catch (IllegalArgumentException e) {
                return false;
            }
            if (!isAllowedTarget(uri)) {
                return false;
            }
            @SuppressWarnings("PMD.LooseCoupling")
            HttpHeaders headers = new HttpHeaders();
            headers.set(HttpHeaders.USER_AGENT, WeiboConstants.USER_AGENT);
            headers.set(
                    HttpHeaders.ACCEPT,
                    "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8");
            if (currentReferer != null && !currentReferer.isEmpty()) {
                headers.set(HttpHeaders.REFERER, currentReferer);
            }
            long nowSec = Instant.now().getEpochSecond();
            String cookieHeader = staged.cookieHeaderFor(uri.getHost(), safePath(uri), nowSec);
            if (!cookieHeader.isEmpty()) {
                headers.set(HttpHeaders.COOKIE, cookieHeader);
            }

            ResponseEntity<String> resp;
            try {
                resp =
                        restTemplate.exchange(
                                uri, HttpMethod.GET, new HttpEntity<Void>(headers), String.class);
            } catch (RestClientException e) {
                return false;
            }

            staged.applySetCookieHeaders(
                    uri.getHost(),
                    resp.getHeaders().get(HttpHeaders.SET_COOKIE),
                    Instant.now().getEpochSecond());

            int status = resp.getStatusCode().value();
            if (status >= 400) {
                return false;
            }
            if (status >= 300) {
                String location = resp.getHeaders().getFirst(HttpHeaders.LOCATION);
                if (location == null || location.isBlank() || hop == maxHops) {
                    return false;
                }
                URI next = resolveRedirect(uri, location);
                if (next == null || !isAllowedRedirect(next)) {
                    return false;
                }
                currentReferer = currentUrl;
                currentUrl = next.toString();
                continue;
            }

            if (isSsoHost(uri.getHost()) || !enforceHttpsAndHostWhitelist) {
                String htmlRedirect = extractSsoHtmlRedirect(resp.getBody());
                if (htmlRedirect != null && !htmlRedirect.isBlank()) {
                    if (hop == maxHops) {
                        return false;
                    }
                    URI next = resolveRedirect(uri, htmlRedirect);
                    if (next == null || !isAllowedRedirect(next)) {
                        return false;
                    }
                    currentReferer = currentUrl;
                    currentUrl = next.toString();
                    continue;
                }
            }
            return true;
        }
        return false;
    }

    private String buildSsoUrl() {
        double randSec = System.currentTimeMillis() / 1000.0;
        String separator = ssoBaseUrl.contains("?") ? "&" : "?";
        return String.format(
                Locale.ROOT,
                "%s%surl=https%%3A%%2F%%2Fweibo.com%%2F&_rand=%.3f&gateway=1&service=miniblog"
                        + "&entry=miniblog&useticket=1&returntype=META"
                        + "&sudaref=&_client_version=0.6.33",
                ssoBaseUrl,
                separator,
                randSec);
    }

    private boolean isAllowedTarget(URI uri) {
        if (!enforceHttpsAndHostWhitelist) {
            return uri.getHost() != null && !uri.getHost().isBlank();
        }
        return "https".equalsIgnoreCase(uri.getScheme())
                && uri.getUserInfo() == null
                && StoredCookie.isAllowedDomain(uri.getHost());
    }

    private boolean isAllowedRedirect(URI next) {
        if (!isAllowedTarget(next)) {
            return false;
        }
        String query =
                next.getRawQuery() == null ? "" : next.getRawQuery().toLowerCase(Locale.ROOT);
        if (query.contains("retcode=6102")) {
            return false;
        }
        String path = safePath(next).toLowerCase(Locale.ROOT);
        if (path.contains("visitor") || path.contains("captcha") || path.contains("/sso/signin")) {
            return false;
        }
        if (("/login.php".equals(path) || path.endsWith("/login.php"))
                && !query.contains("gateway=1")) {
            return false;
        }
        return true;
    }

    private static URI resolveRedirect(URI base, String rawLocation) {
        try {
            return base.resolve(rawLocation.trim());
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    private static boolean isSsoHost(String host) {
        if (host == null) {
            return false;
        }
        String lower = host.toLowerCase(Locale.ROOT);
        return "login.sina.com.cn".equals(lower)
                || "passport.weibo.com".equals(lower)
                || "passport.weibo.cn".equals(lower);
    }

    private static String safePath(URI uri) {
        String path = uri.getRawPath();
        return path == null || path.isEmpty() ? "/" : path;
    }

    static String extractSsoHtmlRedirect(String body) {
        if (body == null || body.isEmpty()) {
            return null;
        }
        Matcher jsMatcher = JS_REPLACE_PATTERN.matcher(body);
        if (jsMatcher.find()) {
            String target = firstGroup(jsMatcher);
            if (target != null && !target.isBlank()) {
                return HtmlUtils.htmlUnescape(target).trim();
            }
        }
        Matcher metaMatcher = META_REFRESH_PATTERN.matcher(body);
        if (metaMatcher.find()) {
            String content = firstGroup(metaMatcher);
            if (content != null) {
                Matcher urlMatcher = META_URL_PATTERN.matcher(HtmlUtils.htmlUnescape(content));
                if (urlMatcher.find()) {
                    String rawUrl = urlMatcher.group(1).trim();
                    return stripQuotes(rawUrl);
                }
            }
        }
        return null;
    }

    private static String firstGroup(Matcher matcher) {
        for (int i = 1; i <= matcher.groupCount(); i++) {
            String group = matcher.group(i);
            if (group != null && !group.isEmpty()) {
                return group;
            }
        }
        return null;
    }

    private static String stripQuotes(String value) {
        String trimmed = value.trim();
        while (trimmed.length() >= 2
                && ((trimmed.startsWith("\"") && trimmed.endsWith("\""))
                        || (trimmed.startsWith("'") && trimmed.endsWith("'")))) {
            trimmed = trimmed.substring(1, trimmed.length() - 1).trim();
        }
        return trimmed;
    }
}
