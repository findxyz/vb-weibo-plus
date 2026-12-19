package xyz.fz.weibo.client;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.header;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withStatus;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.hamcrest.Matchers;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestTemplate;

@SuppressWarnings("PMD.LooseCoupling")
class WeiboCookieRefresherTest {

    @Test
    void cookie_holder_supports_legacy_raw_and_json_multi_domain_formats() {
        WeiboCookieHolder holder = new WeiboCookieHolder();
        long now = Instant.now().getEpochSecond();
        holder.loadFromString("SUBP=p1; ALF=1900000000; SSOLoginState=1; SUB=old_sub");
        assertThat(holder.get()).contains("SUB=old_sub").contains("SUBP=p1");
        assertThat(holder.snapshotJar().hasSsoCookies(now)).isFalse();

        long future = now + 3600 * 12;
        holder.setCookies(
                List.of(
                        new StoredCookie("SUB", "weibo_sub", ".weibo.com", "/", future),
                        new StoredCookie("ALC", "alc_secret", "login.sina.com.cn", "/", future),
                        new StoredCookie("SUBP", "sina_subp", ".sina.com.cn", "/", future)));

        assertThat(holder.get()).isEqualTo("SUB=weibo_sub");
        assertThat(holder.get()).doesNotContain("alc_secret");
        assertThat(holder.snapshotJar().hasSsoCookies(now)).isTrue();
        assertThat(holder.snapshotJar().shouldProactivelyRenewSso(now)).isTrue();
    }

    @Test
    void refreshes_sso_cookies_in_sandbox_and_commits_after_verify() {
        RestTemplate restTemplate = new RestTemplate();
        MockRestServiceServer server = MockRestServiceServer.createServer(restTemplate);
        WeiboCookieHolder holder = new WeiboCookieHolder();
        long future = Instant.now().getEpochSecond() + 3600 * 12;
        holder.setCookies(
                List.of(
                        new StoredCookie("SUB", "expired_sub", ".weibo.com", "/", future),
                        new StoredCookie("ALC", "alc_v1", "login.sina.com.cn", "/", future),
                        new StoredCookie("SUBP", "sina_subp", ".sina.com.cn", "/", future)));

        HttpHeaders ssoHeaders = new HttpHeaders();
        ssoHeaders.add(
                HttpHeaders.SET_COOKIE,
                "ALC=alc_v2; Domain=login.sina.com.cn; Path=/; Max-Age=864000");
        server.expect(requestTo(Matchers.startsWith("https://login.sina.com.cn/sso/login.php?")))
                .andExpect(header(HttpHeaders.COOKIE, Matchers.containsString("ALC=alc_v1")))
                .andRespond(
                        withSuccess(
                                        "<script>location.replace('https://passport.weibo.com/sso/crossdomain?ticket=ST-1')</script>",
                                        MediaType.TEXT_HTML)
                                .headers(ssoHeaders));

        HttpHeaders crossHeaders = new HttpHeaders();
        crossHeaders.add(
                HttpHeaders.SET_COOKIE, "SUB=fresh_sub; Domain=.weibo.com; Path=/; Max-Age=604800");
        crossHeaders.add(
                HttpHeaders.SET_COOKIE,
                "SUBP=fresh_subp; Domain=.weibo.com; Path=/; Max-Age=604800");
        server.expect(requestTo("https://passport.weibo.com/sso/crossdomain?ticket=ST-1"))
                .andRespond(
                        withSuccess("<html>ok</html>", MediaType.TEXT_HTML).headers(crossHeaders));

        server.expect(
                        requestTo(
                                "https://api.weibo.com/webim/2/direct_messages/contacts.json?source=209678993&count=1"))
                .andExpect(header(HttpHeaders.COOKIE, Matchers.containsString("SUB=fresh_sub")))
                .andRespond(withSuccess("{\"contacts\":[]}", MediaType.APPLICATION_JSON));

        WeiboCookieRefresher refresher = createRefresher(restTemplate, holder, new ObjectMapper());
        boolean refreshed = refresher.refreshOnExpired();

        assertThat(refreshed).isTrue();
        assertThat(holder.get()).contains("SUB=fresh_sub").contains("SUBP=fresh_subp");
        assertThat(
                        holder.snapshotJar()
                                .cookieHeaderFor(
                                        "login.sina.com.cn", "/", Instant.now().getEpochSecond()))
                .contains("ALC=alc_v2");
        server.verify();
    }

    @Test
    void failed_sandbox_refresh_does_not_overwrite_live_cookies() {
        WeiboCookieHolder holder = new WeiboCookieHolder();
        long future = Instant.now().getEpochSecond() + 3600 * 12;
        holder.setCookies(
                List.of(
                        new StoredCookie("SUB", "live_sub", ".weibo.com", "/", future),
                        new StoredCookie("ALC", "alc_v1", "login.sina.com.cn", "/", future)));

        HttpHeaders wipeHeaders = new HttpHeaders();
        wipeHeaders.add(HttpHeaders.SET_COOKIE, "SUB=deleted; Domain=.weibo.com; Max-Age=0");
        wipeHeaders.add(HttpHeaders.LOCATION, "https://passport.weibo.com/sso/signin?retcode=6102");
        RestTemplate restTemplate = new RestTemplate();
        MockRestServiceServer server = MockRestServiceServer.createServer(restTemplate);
        server.expect(requestTo(Matchers.startsWith("https://login.sina.com.cn/sso/login.php?")))
                .andRespond(withStatus(HttpStatus.FOUND).headers(wipeHeaders));

        WeiboCookieRefresher refresher = createRefresher(restTemplate, holder, new ObjectMapper());
        boolean refreshed = refresher.refreshOnExpired();

        assertThat(refreshed).isFalse();
        assertThat(holder.get()).isEqualTo("SUB=live_sub");
        server.verify();
    }

    @Test
    void http_client_retries_once_after_cookie_recovery() {
        RestTemplate restTemplate = new RestTemplate();
        MockRestServiceServer server = MockRestServiceServer.createServer(restTemplate);
        WeiboCookieHolder holder = new WeiboCookieHolder();
        long future = Instant.now().getEpochSecond() + 3600 * 12;
        holder.setCookies(
                List.of(
                        new StoredCookie("SUB", "stale_sub", ".weibo.com", "/", future),
                        new StoredCookie("ALC", "alc_v1", "login.sina.com.cn", "/", future)));

        server.expect(requestTo("https://api.weibo.com/webim/groupchat/query_messages.json"))
                .andExpect(header(HttpHeaders.COOKIE, "SUB=stale_sub"))
                .andRespond(
                        withSuccess(
                                "{\"error_code\":21301,\"error\":\"relogin!\"}",
                                MediaType.APPLICATION_JSON));

        server.expect(requestTo(Matchers.startsWith("https://login.sina.com.cn/sso/login.php?")))
                .andRespond(
                        withSuccess(
                                "<script>location.replace('https://passport.weibo.com/sso/crossdomain?ticket=ST-2')</script>",
                                MediaType.TEXT_HTML));

        HttpHeaders refreshedHeaders = new HttpHeaders();
        refreshedHeaders.add(
                HttpHeaders.SET_COOKIE,
                "SUB=recovered_sub; Domain=.weibo.com; Path=/; Max-Age=604800");
        server.expect(requestTo("https://passport.weibo.com/sso/crossdomain?ticket=ST-2"))
                .andRespond(
                        withSuccess("<html>ok</html>", MediaType.TEXT_HTML)
                                .headers(refreshedHeaders));

        server.expect(
                        requestTo(
                                "https://api.weibo.com/webim/2/direct_messages/contacts.json?source=209678993&count=1"))
                .andExpect(header(HttpHeaders.COOKIE, "SUB=recovered_sub"))
                .andRespond(withSuccess("{\"contacts\":[]}", MediaType.APPLICATION_JSON));

        server.expect(requestTo("https://api.weibo.com/webim/groupchat/query_messages.json"))
                .andExpect(header(HttpHeaders.COOKIE, "SUB=recovered_sub"))
                .andRespond(
                        withSuccess(
                                "{\"result\":true,\"messages\":[]}", MediaType.APPLICATION_JSON));

        ObjectMapper objectMapper = new ObjectMapper();
        WeiboCookieRefresher refresher = createRefresher(restTemplate, holder, objectMapper);
        WeiboHttpClient client = new WeiboHttpClient(restTemplate, holder, objectMapper, refresher);
        ResponseEntity<String> resp =
                client.getForString(
                        "https://api.weibo.com/webim/groupchat/query_messages.json",
                        Map.of(),
                        WeiboConstants.HEADERS_WEBIM,
                        true);

        assertThat(resp.getBody()).contains("\"result\":true");
        server.verify();
    }

    @Test
    void cookie_jar_enforces_max_age_precedence_and_host_scope() {
        long now = Instant.now().getEpochSecond();
        WeiboCookieJar jar = new WeiboCookieJar();
        jar.applySetCookie(
                "passport.weibo.com",
                "SUB=valid_sub; Domain=.weibo.com; Path=/; Max-Age=3600;"
                        + " Expires=Thu, 01 Jan 1970 00:00:00 GMT",
                now);
        jar.applySetCookie(
                "api.weibo.com", "ALC=forged; Domain=login.sina.com.cn; Path=/; Max-Age=3600", now);

        assertThat(jar.cookieHeaderFor("weibo.com", "/", now)).isEqualTo("SUB=valid_sub");
        assertThat(jar.cookieHeaderFor("login.sina.com.cn", "/", now)).isEmpty();
    }

    private WeiboCookieRefresher createRefresher(
            RestTemplate restTemplate, WeiboCookieHolder holder, ObjectMapper objectMapper) {
        return new WeiboCookieRefresher(
                restTemplate,
                holder,
                objectMapper,
                "https://weibo.com/",
                "https://api.weibo.com/chat",
                "https://api.weibo.com/webim/2/direct_messages/contacts.json?source=209678993&count=1",
                "https://login.sina.com.cn/sso/login.php",
                true);
    }
}
