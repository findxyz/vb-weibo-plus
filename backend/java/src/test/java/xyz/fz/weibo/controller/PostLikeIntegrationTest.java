package xyz.fz.weibo.controller;

import static org.hamcrest.Matchers.containsString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.content;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.header;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withException;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withStatus;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.SocketTimeoutException;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.client.RestTemplate;
import xyz.fz.weibo.api.PostCommentApi;
import xyz.fz.weibo.api.PostDetailApi;
import xyz.fz.weibo.api.PostLikeApi;
import xyz.fz.weibo.client.WeiboCookieHolder;
import xyz.fz.weibo.client.WeiboHttpClient;
import xyz.fz.weibo.config.NoOpResponseErrorHandler;
import xyz.fz.weibo.entity.PostEntity;
import xyz.fz.weibo.repository.PostRepository;
import xyz.fz.weibo.service.post.PostMapper;
import xyz.fz.weibo.service.post.PostService;

class PostLikeIntegrationTest {

    private MockRestServiceServer upstream;
    private MockMvc mvc;
    private WeiboCookieHolder credential;

    @BeforeEach
    void set_up() {
        final ObjectMapper mapper = new ObjectMapper();
        RestTemplate restTemplate = new RestTemplate();
        restTemplate.setErrorHandler(new NoOpResponseErrorHandler());
        upstream = MockRestServiceServer.bindTo(restTemplate).build();
        credential = mock(WeiboCookieHolder.class);
        when(credential.get()).thenReturn("SUB=test-credential; SUBP=test-profile");
        WeiboHttpClient client = new WeiboHttpClient(restTemplate, credential, mapper);
        PostRepository posts = mock(PostRepository.class);
        when(posts.findById("local-repost"))
                .thenReturn(
                        Optional.of(
                                new PostEntity(
                                        "local-repost",
                                        5316949752945053L,
                                        1,
                                        "captured",
                                        "",
                                        "",
                                        "",
                                        "[]",
                                        "",
                                        "",
                                        "",
                                        0,
                                        0,
                                        99,
                                        100,
                                        200)));
        PostDetailApi detail = new PostDetailApi(client, mapper);
        PostLikeApi likeApi = new PostLikeApi(client, credential, mapper, detail);
        PostService service =
                new PostService(
                        null,
                        null,
                        null,
                        null,
                        new PostMapper(mapper),
                        null,
                        posts,
                        likeApi,
                        new PostCommentApi(client, mapper, likeApi),
                        detail,
                        Runnable::run);
        mvc =
                MockMvcBuilders.standaloneSetup(new PostController(service))
                        .setControllerAdvice(new WeiboExceptionHandler())
                        .build();
    }

    @Test
    void queries_current_account_like_and_count_through_local_post_identifier() throws Exception {
        upstream.expect(
                        requestTo(
                                "https://weibo.com/ajax/statuses/show?id=5316949752945053&locale=zh-CN"))
                .andRespond(
                        withSuccess(
                                """
                                {"ok":1,"idstr":"5316949752945053","attitudes_status":1,"attitudes_count":7,"comments_count":42}
                                """,
                                MediaType.APPLICATION_JSON));

        mvc.perform(get("/post/like").param("mblogId", "local-repost"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.liked").value(true))
                .andExpect(jsonPath("$.count").value(7))
                .andExpect(jsonPath("$.commentsCount").value(42));
        upstream.verify();
    }

    @Test
    void likes_outer_post_without_querying_remote_state_after_write() throws Exception {
        expectWrite("setLike");

        mvc.perform(post("/post/like").param("mblogId", "local-repost").param("liked", "true"))
                .andExpect(status().isNoContent());
        upstream.verify();
    }

    @Test
    void cancels_like_without_querying_remote_state_after_write() throws Exception {
        expectWrite("cancelLike");
        mvc.perform(post("/post/like").param("mblogId", "local-repost").param("liked", "false"))
                .andExpect(status().isNoContent());
        upstream.verify();
    }

    @Test
    void rejects_unknown_local_post_and_missing_or_invalid_target_without_calling_weibo()
            throws Exception {
        mvc.perform(get("/post/like").param("mblogId", "missing")).andExpect(status().isNotFound());
        mvc.perform(post("/post/like").param("mblogId", "local-repost"))
                .andExpect(status().isBadRequest());
        mvc.perform(post("/post/like").param("mblogId", "local-repost").param("liked", "invalid"))
                .andExpect(status().isBadRequest());
        upstream.verify();
    }

    @Test
    void missing_personal_status_is_unknown_rather_than_unliked() throws Exception {
        upstream.expect(
                        requestTo(
                                "https://weibo.com/ajax/statuses/show?id=5316949752945053&locale=zh-CN"))
                .andRespond(
                        withSuccess(
                                """
                                {"ok":1,"idstr":"5316949752945053","attitudes_count":7}
                                """,
                                MediaType.APPLICATION_JSON));
        mvc.perform(get("/post/like").param("mblogId", "local-repost"))
                .andExpect(status().isBadGateway());
        upstream.verify();
    }

    @Test
    void maps_expired_credential_to_login_required() throws Exception {
        upstream.expect(
                        requestTo(
                                "https://weibo.com/ajax/statuses/show?id=5316949752945053&locale=zh-CN"))
                .andRespond(withSuccess("{\"error_code\":21301}", MediaType.APPLICATION_JSON));
        mvc.perform(get("/post/like").param("mblogId", "local-repost"))
                .andExpect(status().isUnauthorized());
        upstream.verify();
    }

    @Test
    void does_not_retry_limited_write_or_report_it_as_success() throws Exception {
        expectBootstrap();
        upstream.expect(requestTo("https://weibo.com/ajax/statuses/setLike"))
                .andRespond(withStatus(HttpStatus.TOO_MANY_REQUESTS));
        mvc.perform(post("/post/like").param("mblogId", "local-repost").param("liked", "true"))
                .andExpect(status().isTooManyRequests());
        upstream.verify();
    }

    @Test
    void reports_weibo_security_challenge_without_retrying_write() throws Exception {
        expectBootstrap();
        upstream.expect(requestTo("https://weibo.com/ajax/statuses/setLike"))
                .andRespond(
                        withSuccess("{\"ok\":0,\"error_code\":20062}", MediaType.APPLICATION_JSON));
        mvc.perform(post("/post/like").param("mblogId", "local-repost").param("liked", "true"))
                .andExpect(status().isBadGateway())
                .andExpect(jsonPath("$.msg").value("微博要求安全验证，请前往微博网页版完成验证后重试。"));
        upstream.verify();
    }

    @Test
    void write_timeout_returns_request_error_without_retrying() throws Exception {
        expectBootstrap();
        upstream.expect(requestTo("https://weibo.com/ajax/statuses/setLike"))
                .andRespond(withException(new SocketTimeoutException("timeout")));
        mvc.perform(post("/post/like").param("mblogId", "local-repost").param("liked", "true"))
                .andExpect(status().isBadGateway())
                .andExpect(jsonPath("$.msg").value("微博请求超时或连接失败，请稍后重试。"));
        upstream.verify();
    }

    @Test
    void missing_xsrf_prevents_sending_a_write() throws Exception {
        upstream.expect(requestTo("https://weibo.com/"))
                .andRespond(withSuccess("<html></html>", MediaType.TEXT_HTML));
        mvc.perform(post("/post/like").param("mblogId", "local-repost").param("liked", "true"))
                .andExpect(status().isBadGateway());
        upstream.verify();
    }

    @Test
    void reuses_existing_xsrf_token_when_homepage_returns_ok_without_set_cookie() throws Exception {
        String expectedCookie =
                "SUB=test-credential; XSRF-TOKEN=saved%2Ftok+1; WBPSESS=saved-session";
        when(credential.get()).thenReturn(expectedCookie);
        upstream.expect(requestTo("https://weibo.com/"))
                .andRespond(withSuccess("<html></html>", MediaType.TEXT_HTML));
        upstream.expect(requestTo("https://weibo.com/ajax/statuses/setLike"))
                .andExpect(method(HttpMethod.POST))
                .andExpect(header("X-XSRF-TOKEN", "saved/tok+1"))
                .andExpect(header(HttpHeaders.COOKIE, expectedCookie))
                .andRespond(withSuccess("{\"ok\":1}", MediaType.APPLICATION_JSON));

        mvc.perform(post("/post/like").param("mblogId", "local-repost").param("liked", "true"))
                .andExpect(status().isNoContent());
        upstream.verify();
    }

    @Test
    void overrides_existing_xsrf_and_wbpsess_cookies_without_duplicating() throws Exception {
        String expectedCookie =
                "SUB=test-credential; XSRF-TOKEN=xsrf%2Ftest+value; WBPSESS=web-session";
        when(credential.get())
                .thenReturn("SUB=test-credential; XSRF-TOKEN=old-tok; WBPSESS=old-session");
        expectBootstrap();
        upstream.expect(requestTo("https://weibo.com/ajax/statuses/setLike"))
                .andExpect(method(HttpMethod.POST))
                .andExpect(header("X-XSRF-TOKEN", "xsrf/test+value"))
                .andExpect(header(HttpHeaders.COOKIE, expectedCookie))
                .andRespond(withSuccess("{\"ok\":1}", MediaType.APPLICATION_JSON));

        mvc.perform(post("/post/like").param("mblogId", "local-repost").param("liked", "true"))
                .andExpect(status().isNoContent());
        upstream.verify();
    }

    private void expectWrite(String endpoint) {
        expectBootstrap();
        upstream.expect(requestTo("https://weibo.com/ajax/statuses/" + endpoint))
                .andExpect(method(HttpMethod.POST))
                .andExpect(content().string("id=5316949752945053"))
                .andExpect(header("X-XSRF-TOKEN", "xsrf/test+value"))
                .andExpect(header(HttpHeaders.COOKIE, containsString("SUB=test-credential")))
                .andExpect(
                        header(HttpHeaders.COOKIE, containsString("XSRF-TOKEN=xsrf%2Ftest+value")))
                .andExpect(header(HttpHeaders.COOKIE, containsString("WBPSESS=web-session")))
                .andRespond(withSuccess("{\"ok\":1}", MediaType.APPLICATION_JSON));
    }

    private void expectBootstrap() {
        upstream.expect(requestTo("https://weibo.com/"))
                .andRespond(
                        withSuccess("<html></html>", MediaType.TEXT_HTML)
                                .header(
                                        HttpHeaders.SET_COOKIE,
                                        "XSRF-TOKEN=xsrf%2Ftest+value; Path=/; Secure",
                                        "WBPSESS=web-session; Path=/; Secure"));
    }
}
