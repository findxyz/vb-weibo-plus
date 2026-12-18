package xyz.fz.weibo.client;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.annotation.PostConstruct;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

@Component
public class WeiboCookieHolder {

    private static final Logger log = LoggerFactory.getLogger(WeiboCookieHolder.class);
    private static final ObjectMapper MAPPER =
            new ObjectMapper().configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false);
    private static final TypeReference<List<StoredCookie>> COOKIE_LIST_TYPE =
            new TypeReference<>() {};

    @Value("${weibo.cookie-file:.weibo_cookie.txt}")
    private String cookieFile;

    private volatile String cookie;
    private volatile WeiboCookieJar jar = new WeiboCookieJar();

    @PostConstruct
    void init() {
        try {
            Path path = Path.of(cookieFile);
            if (Files.exists(path)) {
                String data = Files.readString(path).trim();
                loadFromString(data);
                if (cookie != null && !cookie.isEmpty()) {
                    log.info("已从 {} 恢复登录态", cookieFile);
                }
            } else {
                clearInMemory();
            }
        } catch (Exception e) {
            log.atWarn()
                    .addArgument(cookieFile)
                    .addArgument(e::getMessage)
                    .log("读取 cookie 文件 {} 失败，登录态置空：{}");
            clearInMemory();
        }
    }

    public String get() {
        WeiboCookieJar currentJar = this.jar;
        if (!currentJar.isEmpty()) {
            String header =
                    currentJar.cookieHeaderFor("weibo.com", "/", Instant.now().getEpochSecond());
            if (!header.isEmpty()) {
                return header;
            }
        }
        return cookie;
    }

    public WeiboCookieJar snapshotJar() {
        return jar.copy();
    }

    public boolean hasSsoCookies() {
        return jar.hasSsoCookies(Instant.now().getEpochSecond());
    }

    public boolean shouldProactivelyRenewSso() {
        return jar.shouldProactivelyRenewSso(Instant.now().getEpochSecond());
    }

    public void set(String cookie) {
        String normalized = cookie == null ? "" : cookie.replace("\n", "").replace("\r", "").trim();
        this.cookie = normalized;
        this.jar = WeiboCookieJar.fromRawHeader(normalized);
        persistText(normalized);
    }

    public void setCookies(List<StoredCookie> cookies) {
        WeiboCookieJar nextJar = new WeiboCookieJar(cookies);
        this.jar = nextJar;
        String header = nextJar.cookieHeaderFor("weibo.com", "/", Instant.now().getEpochSecond());
        this.cookie = header;
        if (nextJar.isEmpty()) {
            persistText("");
            return;
        }
        try {
            persistText(MAPPER.writeValueAsString(nextJar.snapshot()));
        } catch (Exception e) {
            log.atWarn()
                    .addArgument(cookieFile)
                    .addArgument(e::getMessage)
                    .log("序列化 cookie 文件 {} 失败，回退保存主域凭据：{}");
            persistText(header);
        }
    }

    void loadFromString(String data) {
        if (data == null || data.isBlank()) {
            clearInMemory();
            return;
        }
        if (data.startsWith("[")) {
            try {
                List<StoredCookie> stored = MAPPER.readValue(data, COOKIE_LIST_TYPE);
                WeiboCookieJar loaded = new WeiboCookieJar(stored);
                applyLoadedJar(loaded);
                return;
            } catch (Exception e) {
                log.atWarn().addArgument(e::getMessage).log("解析 JSON cookie 失败，按纯文本回退：{}");
            }
        }
        String cleaned = data.replace("\n", "").replace("\r", "").trim();
        this.cookie = cleaned;
        this.jar = WeiboCookieJar.fromRawHeader(cleaned);
    }

    private void applyLoadedJar(WeiboCookieJar loaded) {
        this.jar = loaded;
        this.cookie = loaded.cookieHeaderFor("weibo.com", "/", Instant.now().getEpochSecond());
    }

    private void clearInMemory() {
        this.cookie = null;
        this.jar = new WeiboCookieJar();
    }

    private void persistText(String content) {
        if (cookieFile == null || cookieFile.isBlank()) {
            return;
        }
        try {
            Files.writeString(Path.of(cookieFile), content == null ? "" : content);
        } catch (Exception e) {
            log.atWarn()
                    .addArgument(cookieFile)
                    .addArgument(e::getMessage)
                    .log("回写 cookie 文件 {} 失败，以内存值为准：{}");
        }
    }
}
