package xyz.fz.weibo.service.release;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.concurrent.locks.ReentrantLock;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestTemplate;
import xyz.fz.weibo.domain.ReleaseStatus;

@Service
public class ReleaseService {

    static final String DEFAULT_RELEASES_URL = "https://github.com/findxyz/vb-weibo-plus/releases";
    private static final String TARGET_ASSET = "weibo-plus-java.7z";
    private static final Duration SUCCESS_TTL = Duration.ofHours(6);
    private static final Duration FAILURE_TTL = Duration.ofMinutes(5);
    private static final Pattern VERSION_PATTERN =
            Pattern.compile("^weibo-plus-(\\d{8})(?:\\.(\\d{1,4}))?$");

    private final RestTemplate restTemplate;
    private final ObjectMapper objectMapper;
    private final String currentVersion;
    private final String latestUrl;
    private final Clock clock;
    private final ReentrantLock queryLock = new ReentrantLock();
    private ReleaseStatus cachedStatus;
    private Instant cacheExpiresAt;

    @Autowired
    public ReleaseService(
            @Qualifier("releaseRestTemplate") RestTemplate restTemplate,
            ObjectMapper objectMapper,
            @Value("${weibo.release.current-version:}") String configuredVersion,
            @Value(
                            "${weibo.release.latest-url:https://api.github.com/repos/findxyz/vb-weibo-plus/releases/latest}")
                    String latestUrl) {
        this(
                restTemplate,
                objectMapper,
                resolveCurrentVersion(configuredVersion),
                latestUrl,
                Clock.systemUTC());
    }

    ReleaseService(
            RestTemplate restTemplate,
            ObjectMapper objectMapper,
            String currentVersion,
            String latestUrl,
            Clock clock) {
        this.restTemplate = restTemplate;
        this.objectMapper = objectMapper;
        this.currentVersion = normalizeVersion(currentVersion);
        this.latestUrl = latestUrl;
        this.clock = clock;
    }

    public String currentVersion() {
        return currentVersion;
    }

    public ReleaseStatus queryLatest(boolean refresh) {
        queryLock.lock();
        try {
            Instant now = clock.instant();
            if (!refresh
                    && cachedStatus != null
                    && cacheExpiresAt != null
                    && now.isBefore(cacheExpiresAt)) {
                return cachedStatus;
            }
            ReleaseStatus fetched = fetchLatest();
            Duration ttl = fetched.latestVersion() != null ? SUCCESS_TTL : FAILURE_TTL;
            cachedStatus = fetched;
            cacheExpiresAt = now.plus(ttl);
            return fetched;
        } finally {
            queryLock.unlock();
        }
    }

    static boolean isNewer(String latestVersion, String currentVersion) {
        long[] latest = parseVersion(latestVersion);
        long[] current = parseVersion(currentVersion);
        if (latest == null || current == null) {
            return false;
        }
        if (latest[0] != current[0]) {
            return latest[0] > current[0];
        }
        return latest[1] > current[1];
    }

    private ReleaseStatus fetchLatest() {
        try {
            @SuppressWarnings("PMD.LooseCoupling")
            HttpHeaders headers = new HttpHeaders();
            headers.set(HttpHeaders.USER_AGENT, "vb-weibo-plus");
            headers.setAccept(List.of(MediaType.parseMediaType("application/vnd.github+json")));
            ResponseEntity<String> response =
                    restTemplate.exchange(
                            latestUrl, HttpMethod.GET, new HttpEntity<Void>(headers), String.class);
            if (!response.getStatusCode().is2xxSuccessful() || response.getBody() == null) {
                return unavailable();
            }
            JsonNode root = objectMapper.readTree(response.getBody());
            String tag = root.path("tag_name").asText("").trim();
            if (tag.isEmpty()) {
                return unavailable();
            }
            String releaseUrl = safeHttpUrl(root.path("html_url").asText(""), DEFAULT_RELEASES_URL);
            String assetUrl = findAssetDownloadUrl(root.path("assets"));
            String assetName = assetUrl != null ? TARGET_ASSET : null;
            String downloadUrl = assetUrl != null ? assetUrl : releaseUrl;
            String publishedAt = blankToNull(root.path("published_at").asText(""));
            String notes = root.path("body").asText("").trim();
            boolean hasUpdate = isNewer(tag, currentVersion);
            return new ReleaseStatus(
                    currentVersion,
                    tag,
                    hasUpdate,
                    releaseUrl,
                    downloadUrl,
                    assetName,
                    publishedAt,
                    notes);
        } catch (RestClientException | IOException ignored) {
            return unavailable();
        }
    }

    private String findAssetDownloadUrl(JsonNode assets) {
        if (assets.isArray()) {
            for (JsonNode item : assets) {
                String name = item.path("name").asText("").trim();
                if (TARGET_ASSET.equals(name)) {
                    String url = safeHttpUrl(item.path("browser_download_url").asText(""), null);
                    if (url != null) {
                        return url;
                    }
                }
            }
        }
        return null;
    }

    private ReleaseStatus unavailable() {
        return new ReleaseStatus(
                currentVersion, null, false, DEFAULT_RELEASES_URL, null, null, null, "");
    }

    private static String resolveCurrentVersion(String configuredVersion) {
        if (configuredVersion != null && !configuredVersion.isBlank()) {
            return configuredVersion.trim();
        }
        try (InputStream stream =
                ReleaseService.class.getResourceAsStream("/weibo-release-version.txt")) {
            if (stream != null) {
                String value = new String(stream.readAllBytes(), StandardCharsets.UTF_8);
                return value.lines()
                        .map(String::trim)
                        .filter(line -> !line.isEmpty())
                        .findFirst()
                        .orElse("dev");
            }
        } catch (IOException ignored) {
            return "dev";
        }
        return "dev";
    }

    private static String normalizeVersion(String value) {
        return value == null || value.isBlank() ? "dev" : value.trim();
    }

    private static long[] parseVersion(String value) {
        if (value == null) {
            return null;
        }
        Matcher matcher = VERSION_PATTERN.matcher(value.trim());
        if (!matcher.matches()) {
            return null;
        }
        long date = Long.parseLong(matcher.group(1));
        long patch = matcher.group(2) == null ? 0L : Long.parseLong(matcher.group(2));
        return new long[] {date, patch};
    }

    private static String safeHttpUrl(String value, String fallback) {
        if (value == null) {
            return fallback;
        }
        String trimmed = value.trim();
        if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
            return trimmed;
        }
        return fallback;
    }

    private static String blankToNull(String value) {
        if (value == null) {
            return null;
        }
        String trimmed = value.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }
}
