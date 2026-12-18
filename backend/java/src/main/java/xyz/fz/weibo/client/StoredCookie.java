package xyz.fz.weibo.client;

import java.util.Locale;

public record StoredCookie(String name, String value, String domain, String path, long expires) {

    public StoredCookie {
        name = name == null ? "" : name.trim();
        value = value == null ? "" : value.trim();
        domain = normalizeDomain(domain);
        path = path == null || path.isBlank() ? "/" : path.trim();
        expires = Math.max(0L, expires);
    }

    public String key() {
        return bareDomain(domain) + "|" + path + "|" + name;
    }

    public boolean isExpiredAt(long nowEpochSec) {
        return expires > 0 && expires <= nowEpochSec;
    }

    public boolean matchesHost(String host) {
        if (host == null || host.isBlank() || domain.isEmpty()) {
            return false;
        }
        String normalizedHost = host.trim().toLowerCase(Locale.ROOT);
        if (domain.startsWith(".")) {
            String suffix = domain.substring(1);
            return normalizedHost.equals(suffix) || normalizedHost.endsWith(domain);
        }
        return normalizedHost.equals(domain);
    }

    public boolean matchesPath(String requestPath) {
        String normalized = requestPath == null || requestPath.isBlank() ? "/" : requestPath.trim();
        if ("/".equals(path)) {
            return true;
        }
        return normalized.equals(path)
                || (normalized.startsWith(path)
                        && (path.endsWith("/") || normalized.charAt(path.length()) == '/'));
    }

    public static String normalizeDomain(String domain) {
        if (domain == null || domain.isBlank()) {
            return ".weibo.com";
        }
        return domain.trim().toLowerCase(Locale.ROOT);
    }

    public static String bareDomain(String domain) {
        String normalized = normalizeDomain(domain);
        return normalized.startsWith(".") ? normalized.substring(1) : normalized;
    }

    public static boolean isAllowedDomain(String domain) {
        String bare = bareDomain(domain);
        return "weibo.com".equals(bare)
                || bare.endsWith(".weibo.com")
                || "sina.com.cn".equals(bare)
                || bare.endsWith(".sina.com.cn")
                || "weibo.cn".equals(bare)
                || bare.endsWith(".weibo.cn");
    }
}
