package xyz.fz.weibo.client;

import java.time.Instant;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

public final class WeiboCookieJar {

    private static final long SSO_SUBP_RENEW_WINDOW_SEC = 24L * 3600L;
    private static final long SSO_ALF_RENEW_WINDOW_SEC = 24L * 24L * 3600L;
    private static final List<DateTimeFormatter> EXPIRES_FORMATTERS =
            List.of(
                    DateTimeFormatter.RFC_1123_DATE_TIME,
                    DateTimeFormatter.ofPattern("EEE, dd-MMM-yyyy HH:mm:ss zzz", Locale.ENGLISH),
                    DateTimeFormatter.ofPattern("EEE, dd MMM yyyy HH:mm:ss zzz", Locale.ENGLISH),
                    DateTimeFormatter.ofPattern("EEE, dd-MMM-yy HH:mm:ss zzz", Locale.ENGLISH));

    private final Map<String, StoredCookie> cookies = new LinkedHashMap<>();

    public WeiboCookieJar() {}

    public WeiboCookieJar(List<StoredCookie> initial) {
        if (initial != null) {
            for (StoredCookie cookie : initial) {
                put(cookie);
            }
        }
    }

    public static WeiboCookieJar fromRawHeader(String rawHeader) {
        WeiboCookieJar jar = new WeiboCookieJar();
        if (rawHeader == null || rawHeader.isBlank()) {
            return jar;
        }
        for (String part : rawHeader.split(";")) {
            String trimmed = part.trim();
            int eq = trimmed.indexOf('=');
            if (eq <= 0) {
                continue;
            }
            String name = trimmed.substring(0, eq).trim();
            String value = trimmed.substring(eq + 1).trim();
            if (!name.isEmpty()) {
                jar.put(new StoredCookie(name, value, ".weibo.com", "/", 0L));
            }
        }
        return jar;
    }

    public WeiboCookieJar copy() {
        return new WeiboCookieJar(snapshot());
    }

    public List<StoredCookie> snapshot() {
        return new ArrayList<>(cookies.values());
    }

    public Map<String, StoredCookie> snapshotMap() {
        return new LinkedHashMap<>(cookies);
    }

    public boolean isEmpty() {
        return cookies.isEmpty();
    }

    public void put(StoredCookie cookie) {
        if (cookie == null || cookie.name().isEmpty()) {
            return;
        }
        if (!StoredCookie.isAllowedDomain(cookie.domain())) {
            return;
        }
        cookies.put(cookie.key(), cookie);
    }

    public void applySetCookieHeaders(
            String requestHost, List<String> setCookieHeaders, long nowEpochSec) {
        if (setCookieHeaders == null || setCookieHeaders.isEmpty()) {
            return;
        }
        for (String header : setCookieHeaders) {
            applySetCookie(requestHost, header, nowEpochSec);
        }
    }

    public void applySetCookie(String requestHost, String setCookieHeader, long nowEpochSec) {
        if (setCookieHeader == null || setCookieHeader.isBlank()) {
            return;
        }
        String[] segments = setCookieHeader.split(";");
        String first = segments[0].trim();
        int eq = first.indexOf('=');
        if (eq <= 0) {
            return;
        }
        String name = first.substring(0, eq).trim();
        String value = first.substring(eq + 1).trim();
        if (name.isEmpty()) {
            return;
        }
        String domain = requestHost == null || requestHost.isBlank() ? ".weibo.com" : requestHost;
        String path = "/";
        long expires = 0L;
        boolean hasMaxAge = false;
        boolean deleted = false;
        for (int i = 1; i < segments.length; i++) {
            String attr = segments[i].trim();
            if (attr.isEmpty()) {
                continue;
            }
            int attrEq = attr.indexOf('=');
            String attrName =
                    (attrEq >= 0 ? attr.substring(0, attrEq) : attr)
                            .trim()
                            .toLowerCase(Locale.ROOT);
            String attrValue = attrEq >= 0 ? attr.substring(attrEq + 1).trim() : "";
            switch (attrName) {
                case "domain" -> {
                    if (!attrValue.isEmpty()) {
                        domain = attrValue.startsWith(".") ? attrValue : "." + attrValue;
                    }
                }
                case "path" -> {
                    if (!attrValue.isEmpty()) {
                        path = attrValue;
                    }
                }
                case "max-age" -> {
                    try {
                        long maxAge = Long.parseLong(attrValue);
                        hasMaxAge = true;
                        if (maxAge <= 0) {
                            deleted = true;
                            expires = 0L;
                        } else {
                            deleted = false;
                            expires = nowEpochSec + maxAge;
                        }
                    } catch (NumberFormatException ignored) {
                        expires = Math.max(expires, 0L);
                    }
                }
                case "expires" -> {
                    if (!hasMaxAge) {
                        long parsed = parseExpiresEpochSec(attrValue);
                        if (parsed > 0) {
                            if (parsed <= nowEpochSec) {
                                deleted = true;
                            } else {
                                expires = parsed;
                            }
                        }
                    }
                }
                default -> {}
            }
        }
        StoredCookie candidate = new StoredCookie(name, value, domain, path, expires);
        if (!StoredCookie.isAllowedDomain(candidate.domain())) {
            return;
        }
        if (requestHost != null
                && !requestHost.isBlank()
                && StoredCookie.isAllowedDomain(requestHost)
                && !candidate.matchesHost(requestHost)) {
            return;
        }
        if (deleted || "deleted".equalsIgnoreCase(value) || value.isEmpty()) {
            cookies.remove(candidate.key());
            return;
        }
        cookies.put(candidate.key(), candidate);
    }

    public String cookieHeaderFor(String host, String path, long nowEpochSec) {
        Map<String, String> selected = new LinkedHashMap<>();
        for (StoredCookie cookie : cookies.values()) {
            if (cookie.isExpiredAt(nowEpochSec) || cookie.value().isEmpty()) {
                continue;
            }
            if (cookie.matchesHost(host) && cookie.matchesPath(path)) {
                selected.put(cookie.name(), cookie.value());
            }
        }
        if (selected.isEmpty()) {
            return "";
        }
        StringBuilder sb = new StringBuilder();
        for (Map.Entry<String, String> entry : selected.entrySet()) {
            if (!sb.isEmpty()) {
                sb.append("; ");
            }
            sb.append(entry.getKey()).append('=').append(entry.getValue());
        }
        return sb.toString();
    }

    public boolean hasSsoCookies(long nowEpochSec) {
        for (StoredCookie cookie : cookies.values()) {
            if (cookie.isExpiredAt(nowEpochSec) || cookie.value().isEmpty()) {
                continue;
            }
            String bare = StoredCookie.bareDomain(cookie.domain());
            if (("ALC".equals(cookie.name()) && "login.sina.com.cn".equals(bare))
                    || ("SUB".equals(cookie.name()) && "sina.com.cn".equals(bare))) {
                return true;
            }
        }
        return false;
    }

    public boolean shouldProactivelyRenewSso(long nowEpochSec) {
        if (!hasSsoCookies(nowEpochSec)) {
            return false;
        }
        long sinaSubpExp = findExpires("SUBP", "sina.com.cn", nowEpochSec);
        if (sinaSubpExp > 0) {
            return sinaSubpExp <= nowEpochSec + SSO_SUBP_RENEW_WINDOW_SEC;
        }
        long alfExp = findAlfExpires(nowEpochSec);
        if (alfExp > 0) {
            return alfExp <= nowEpochSec + SSO_ALF_RENEW_WINDOW_SEC;
        }
        return false;
    }

    public boolean hasMutatedSso(Map<String, StoredCookie> baseline) {
        for (Map.Entry<String, StoredCookie> entry : cookies.entrySet()) {
            StoredCookie cookie = entry.getValue();
            String bare = StoredCookie.bareDomain(cookie.domain());
            boolean isSsoKey =
                    ("ALC".equals(cookie.name()) && "login.sina.com.cn".equals(bare))
                            || ("SUB".equals(cookie.name())
                                    && ("sina.com.cn".equals(bare) || "weibo.com".equals(bare)));
            if (!isSsoKey) {
                continue;
            }
            StoredCookie previous = baseline.get(entry.getKey());
            if (previous == null || !previous.value().equals(cookie.value())) {
                return true;
            }
        }
        return false;
    }

    public boolean hasSameCoreCredentials(Map<String, StoredCookie> baseline) {
        return sameCoreCookieValue(baseline, "weibo.com", "SUB")
                && sameCoreCookieValue(baseline, "login.sina.com.cn", "ALC");
    }

    private boolean sameCoreCookieValue(
            Map<String, StoredCookie> baseline, String targetBareDomain, String name) {
        String baseVal = findCoreValue(baseline, targetBareDomain, name);
        String currentVal = findCoreValue(cookies, targetBareDomain, name);
        return baseVal.equals(currentVal);
    }

    private static String findCoreValue(
            Map<String, StoredCookie> source, String targetBareDomain, String name) {
        for (StoredCookie cookie : source.values()) {
            if (name.equals(cookie.name())
                    && targetBareDomain.equals(StoredCookie.bareDomain(cookie.domain()))) {
                return cookie.value();
            }
        }
        return "";
    }

    public boolean mergeStagedDelta(Map<String, StoredCookie> baseline, WeiboCookieJar staged) {
        boolean changed = false;
        for (Map.Entry<String, StoredCookie> entry : staged.cookies.entrySet()) {
            StoredCookie prev = baseline.get(entry.getKey());
            StoredCookie next = entry.getValue();
            if (!next.equals(prev)) {
                cookies.put(entry.getKey(), next);
                changed = true;
            }
        }
        for (String key : baseline.keySet()) {
            if (!staged.cookies.containsKey(key) && cookies.remove(key) != null) {
                changed = true;
            }
        }
        return changed;
    }

    private long findExpires(String name, String bareDomain, long nowEpochSec) {
        for (StoredCookie cookie : cookies.values()) {
            if (name.equals(cookie.name())
                    && bareDomain.equals(StoredCookie.bareDomain(cookie.domain()))
                    && cookie.expires() > nowEpochSec) {
                return cookie.expires();
            }
        }
        return 0L;
    }

    private long findAlfExpires(long nowEpochSec) {
        long fallback = 0L;
        for (StoredCookie cookie : cookies.values()) {
            if (!"ALF".equals(cookie.name())) {
                continue;
            }
            String bare = StoredCookie.bareDomain(cookie.domain());
            if (!"weibo.com".equals(bare) && !"sina.com.cn".equals(bare)) {
                continue;
            }
            if (cookie.expires() > nowEpochSec) {
                if ("weibo.com".equals(bare)) {
                    return cookie.expires();
                }
                fallback = cookie.expires();
            } else if (cookie.expires() == 0L && fallback == 0L) {
                try {
                    long parsed = Long.parseLong(cookie.value().trim());
                    if (parsed > nowEpochSec) {
                        fallback = parsed;
                    }
                } catch (NumberFormatException ignored) {
                    fallback = 0L;
                }
            }
        }
        return fallback;
    }

    private static long parseExpiresEpochSec(String raw) {
        if (raw == null || raw.isBlank()) {
            return 0L;
        }
        String cleaned = raw.trim();
        for (DateTimeFormatter formatter : EXPIRES_FORMATTERS) {
            try {
                return ZonedDateTime.parse(cleaned, formatter).toEpochSecond();
            } catch (DateTimeParseException ignored) {
                continue;
            }
        }
        try {
            return Instant.parse(cleaned).getEpochSecond();
        } catch (DateTimeParseException ignored) {
            return 0L;
        }
    }
}
