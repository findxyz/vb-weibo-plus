package xyz.fz.weibo.controller;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import xyz.fz.weibo.api.LongTextApi;
import xyz.fz.weibo.api.MyBlogApi;
import xyz.fz.weibo.api.PostCommentApi;
import xyz.fz.weibo.api.PostLikeApi;
import xyz.fz.weibo.api.SearchProfileApi;
import xyz.fz.weibo.client.exception.WeiboCookieExpiredException;
import xyz.fz.weibo.client.exception.WeiboException;
import xyz.fz.weibo.client.exception.WeiboRateLimitException;
import xyz.fz.weibo.client.exception.WeiboUriTooLongException;
import xyz.fz.weibo.domain.PostLikeState;
import xyz.fz.weibo.model.request.LongTextRequest;
import xyz.fz.weibo.model.request.MyBlogRequest;
import xyz.fz.weibo.model.response.LongTextResponse;
import xyz.fz.weibo.model.response.MyBlogResponse;
import xyz.fz.weibo.model.response.SearchProfileResponse;

@WebMvcTest(WeiboBlogController.class)
class WeiboBlogControllerTest {

    @Autowired private MockMvc mockMvc;

    @MockitoBean private MyBlogApi myBlogApi;

    @MockitoBean private LongTextApi longTextApi;

    @MockitoBean private SearchProfileApi searchProfileApi;

    @MockitoBean private PostLikeApi postLikeApi;

    @MockitoBean private PostCommentApi postCommentApi;

    @Test
    void like_test_endpoints_share_api_and_validate_numeric_id() throws Exception {
        when(postLikeApi.query(5316949752945053L)).thenReturn(new PostLikeState(true, 7));
        mockMvc.perform(get("/weibo/blog/like").param("id", "5316949752945053"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.liked").value(true))
                .andExpect(jsonPath("$.count").value(7));
        mockMvc.perform(
                        post("/weibo/blog/like")
                                .param("id", "5316949752945053")
                                .param("liked", "false"))
                .andExpect(status().isNoContent());
        verify(postLikeApi).setLike(5316949752945053L, false);
        mockMvc.perform(get("/weibo/blog/like").param("id", "invalid"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void myblog_returns_200_with_json_fields() throws Exception {
        when(myBlogApi.myBlog(any(MyBlogRequest.class)))
                .thenReturn(
                        new MyBlogResponse(
                                new MyBlogResponse.MyBlogData("5320159715927430kp2", List.of(), 0),
                                1));

        mockMvc.perform(get("/weibo/blog/mymblog").param("uid", "1").param("page", "1"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(1))
                .andExpect(jsonPath("$.data.since_id").value("5320159715927430kp2"));
    }

    @Test
    void myblog_returns_401_when_cookie_expired() throws Exception {
        when(myBlogApi.myBlog(any(MyBlogRequest.class)))
                .thenThrow(new WeiboCookieExpiredException("Cookie 失效"));

        mockMvc.perform(get("/weibo/blog/mymblog").param("uid", "1").param("page", "1"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value(401))
                .andExpect(jsonPath("$.msg").value("Cookie 失效"));
    }

    @Test
    void myblog_returns_429_when_rate_limited() throws Exception {
        when(myBlogApi.myBlog(any(MyBlogRequest.class)))
                .thenThrow(new WeiboRateLimitException("限流重试耗尽"));

        mockMvc.perform(get("/weibo/blog/mymblog").param("uid", "1").param("page", "1"))
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value(429))
                .andExpect(jsonPath("$.msg").value("限流重试耗尽"));
    }

    @Test
    void myblog_returns_414_when_uri_too_long() throws Exception {
        when(myBlogApi.myBlog(any(MyBlogRequest.class)))
                .thenThrow(new WeiboUriTooLongException("URI 过长"));

        mockMvc.perform(get("/weibo/blog/mymblog").param("uid", "1").param("page", "1"))
                .andExpect(status().isUriTooLong())
                .andExpect(jsonPath("$.code").value(414))
                .andExpect(jsonPath("$.msg").value("URI 过长"));
    }

    @Test
    void myblog_returns_502_when_business_error() throws Exception {
        when(myBlogApi.myBlog(any(MyBlogRequest.class)))
                .thenThrow(new WeiboException("业务错误", 10023));

        mockMvc.perform(get("/weibo/blog/mymblog").param("uid", "1").param("page", "1"))
                .andExpect(status().isBadGateway())
                .andExpect(jsonPath("$.code").value(502))
                .andExpect(jsonPath("$.msg").value("业务错误"));
    }

    @Test
    void myblog_returns_500_when_internal_error() throws Exception {
        when(myBlogApi.myBlog(any(MyBlogRequest.class))).thenThrow(new WeiboException("内部错误"));

        mockMvc.perform(get("/weibo/blog/mymblog").param("uid", "1").param("page", "1"))
                .andExpect(status().isInternalServerError())
                .andExpect(jsonPath("$.code").value(500))
                .andExpect(jsonPath("$.msg").value("内部错误"));
    }

    @Test
    void longtext_returns_200() throws Exception {
        when(longTextApi.longText(any()))
                .thenReturn(
                        new LongTextResponse(
                                new LongTextResponse.LongTextData("正文内容", "原文", false, null), 1));

        mockMvc.perform(get("/weibo/blog/longtext").param("id", "R5bs4vcVf"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(1))
                .andExpect(jsonPath("$.data.longTextContent").value("正文内容"));

        verify(longTextApi).longText(new LongTextRequest("R5bs4vcVf"));
    }

    @Test
    void search_profile_returns_200() throws Exception {
        when(searchProfileApi.searchProfile(any()))
                .thenReturn(
                        new SearchProfileResponse(
                                new SearchProfileResponse.SearchProfileData(List.of(), 0, ""), 1));

        mockMvc.perform(
                        get("/weibo/blog/searchProfile")
                                .param("uid", "1")
                                .param("page", "1")
                                .param("startTime", "1000")
                                .param("endTime", "2000"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(1))
                .andExpect(content().contentTypeCompatibleWith("application/json"));
    }
}
