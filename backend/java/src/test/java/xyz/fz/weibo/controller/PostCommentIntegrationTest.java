package xyz.fz.weibo.controller;

import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.nullValue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.content;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.header;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withStatus;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.result.MockMvcResultMatchers;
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

class PostCommentIntegrationTest {

    private MockRestServiceServer upstream;
    private MockMvc mvc;

    @BeforeEach
    void set_up() {
        final ObjectMapper mapper = new ObjectMapper();
        RestTemplate restTemplate = new RestTemplate();
        restTemplate.setErrorHandler(new NoOpResponseErrorHandler());
        upstream = MockRestServiceServer.bindTo(restTemplate).build();
        WeiboCookieHolder credential = mock(WeiboCookieHolder.class);
        when(credential.get()).thenReturn("SUB=test-credential; SUBP=test-profile");
        WeiboHttpClient client = new WeiboHttpClient(restTemplate, credential, mapper);
        PostRepository posts = mock(PostRepository.class);
        when(posts.findById("local-post"))
                .thenReturn(
                        Optional.of(
                                new PostEntity(
                                        "local-post",
                                        5316949752945053L,
                                        1401527553L,
                                        "captured",
                                        "",
                                        "",
                                        "",
                                        "[]",
                                        "",
                                        "",
                                        "",
                                        0,
                                        5,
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
    void queries_root_comments_with_preview_replies_deduplicated_pics_and_badges()
            throws Exception {
        upstream.expect(
                        requestTo(
                                "https://weibo.com/ajax/statuses/buildComments?flow=0&is_reload=1&id=5316949752945053&is_show_bulletin=2&is_mix=0&count=20&uid=1401527553&fetch_level=0&locale=zh-CN"))
                .andRespond(
                        withSuccess(
                                """
                                {
                                  "ok": 1,
                                  "total_number": 52,
                                  "max_id": 207616128982982,
                                  "data": [
                                    {
                                      "idstr": "5375291369456401",
                                      "rootidstr": "5375291369456401",
                                      "created_at": "Sat Dec 12 10:54:42 +0800 2026",
                                      "text": "第一条热评<img alt=\\"[允悲]\\" src=\\"https://face.t.sinajs.cn/emoji.png\\">",
                                      "text_raw": "第一条热评[允悲]",
                                      "source": "四川",
                                      "liked": true,
                                      "like_counts": 57,
                                      "isLikedByMblogAuthor": true,
                                      "total_number": 3,
                                      "user": {
                                        "id": 3256752651,
                                        "screen_name": "热评用户",
                                        "avatar_large": "https://tvax2.sinaimg.cn/avatar.jpg",
                                        "profile_url": "/u/3256752651",
                                        "verified": true
                                      },
                                      "url_struct": [
                                        {
                                          "pic_ids": ["pid1", "pid2"],
                                          "pic_infos": {
                                            "pid1": {
                                              "bmiddle": {"url": "https://wx2.sinaimg.cn/bmiddle/pid1.jpg", "width": 440, "height": 661},
                                              "woriginal": {"url": "https://wx2.sinaimg.cn/woriginal/pid1.jpg", "width": "1290", "height": "1940"}
                                            },
                                            "pid2": {
                                              "thumbnail": {"url": "https://wx4.sinaimg.cn/thumbnail/pid2.jpg", "width": 100, "height": 120},
                                              "large": {"url": "https://wx4.sinaimg.cn/large/pid2.jpg", "width": 1080, "height": 1278}
                                            }
                                          }
                                        },
                                        {
                                          "pic_ids": ["pid1"],
                                          "pic_infos": {
                                            "pid1": {
                                              "bmiddle": {"url": "https://wx2.sinaimg.cn/bmiddle/pid1.jpg", "width": 440, "height": 661}
                                            }
                                          }
                                        }
                                      ],
                                      "comments": [
                                        {
                                          "idstr": "5375332557262127",
                                          "rootidstr": "5375291369456401",
                                          "created_at": "Sat Dec 12 11:00:00 +0800 2026",
                                          "text": "博主回复",
                                          "text_raw": "博主回复",
                                          "source": "北京",
                                          "liked": false,
                                          "like_count": 9,
                                          "user": {
                                            "id": 1401527553,
                                            "screen_name": "博主本人",
                                            "profile_image_url": "https://tvax1.sinaimg.cn/author.jpg",
                                            "profile_url": "/u/1401527553",
                                            "verified": false
                                          },
                                          "reply_comment": {
                                            "idstr": "5375291369456401",
                                            "user": {"id": 3256752651, "screen_name": "热评用户"}
                                          }
                                        }
                                      ]
                                    }
                                  ]
                                }
                                """,
                                MediaType.APPLICATION_JSON));

        String expectedThumb = "/chat/image?url=https%3A%2F%2Fwx2.sinaimg.cn%2Fbmiddle%2Fpid1.jpg";
        mvc.perform(get("/post/comments").param("mblogId", "local-post"))
                .andExpect(status().isOk())
                .andExpect(
                        MockMvcResultMatchers.header()
                                .string(HttpHeaders.CACHE_CONTROL, "no-store"))
                .andExpect(jsonPath("$.total").value(52))
                .andExpect(jsonPath("$.nextMaxId").value("207616128982982"))
                .andExpect(jsonPath("$.hasMore").value(true))
                .andExpect(jsonPath("$.items[0].id").value("5375291369456401"))
                .andExpect(jsonPath("$.items[0].liked").value(true))
                .andExpect(jsonPath("$.items[0].likeCount").value(57))
                .andExpect(jsonPath("$.items[0].author").value(false))
                .andExpect(jsonPath("$.items[0].likedByAuthor").value(true))
                .andExpect(jsonPath("$.items[0].region").value("四川"))
                .andExpect(jsonPath("$.items[0].replyCount").value(3))
                .andExpect(jsonPath("$.items[0].pics.length()").value(2))
                .andExpect(jsonPath("$.items[0].pics[0].thumbnailUrl").value(expectedThumb))
                .andExpect(jsonPath("$.items[0].pics[0].originalWidth").value(1290))
                .andExpect(jsonPath("$.items[0].replies[0].id").value("5375332557262127"))
                .andExpect(jsonPath("$.items[0].replies[0].author").value(true))
                .andExpect(jsonPath("$.items[0].replies[0].likeCount").value(9))
                .andExpect(jsonPath("$.items[0].replies[0].replyTo.screenName").value("热评用户"));
        upstream.verify();
    }

    @Test
    void queries_comment_replies_with_cursor_and_handles_end_of_list() throws Exception {
        upstream.expect(
                        requestTo(
                                "https://weibo.com/ajax/statuses/buildComments?flow=0&is_reload=1&id=5375291369456401&is_show_bulletin=2&is_mix=1&fetch_level=1&max_id=12345&count=10&uid=1401527553&locale=zh-CN"))
                .andRespond(
                        withSuccess(
                                """
                                {
                                  "ok": 1,
                                  "total_number": 2,
                                  "max_id": 0,
                                  "data": [
                                    {
                                      "idstr": "5375332557262999",
                                      "rootidstr": "5375291369456401",
                                      "created_at": "Sat Dec 12 11:10:00 +0800 2026",
                                      "text": "楼中楼回复",
                                      "text_raw": "楼中楼回复",
                                      "source": "广东",
                                      "liked": false,
                                      "like_counts": 4,
                                      "user": {"id": 999, "screen_name": "路人", "profile_image_url": "", "profile_url": "", "verified": false}
                                    }
                                  ]
                                }
                                """,
                                MediaType.APPLICATION_JSON));

        mvc.perform(
                        get("/post/commentReplies")
                                .param("mblogId", "local-post")
                                .param("rootCommentId", "5375291369456401")
                                .param("maxId", "12345")
                                .param("count", "10"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(2))
                .andExpect(jsonPath("$.hasMore").value(false))
                .andExpect(jsonPath("$.nextMaxId").value(nullValue()))
                .andExpect(jsonPath("$.items[0].id").value("5375332557262999"))
                .andExpect(jsonPath("$.items[0].likeCount").value(4));
        upstream.verify();
    }

    @Test
    void clears_has_more_on_first_page_when_all_comments_and_replies_match_total()
            throws Exception {
        upstream.expect(
                        requestTo(
                                "https://weibo.com/ajax/statuses/buildComments?flow=0&is_reload=1&id=5316949752945053&is_show_bulletin=2&is_mix=0&count=20&uid=1401527553&fetch_level=0&locale=zh-CN"))
                .andRespond(
                        withSuccess(
                                """
                                {
                                  "ok": 1,
                                  "total_number": 5,
                                  "max_id": 5375639815195355,
                                  "data": [
                                    {
                                      "idstr": "5375291369456401",
                                      "rootidstr": "5375291369456401",
                                      "created_at": "Sat Dec 12 10:54:42 +0800 2026",
                                      "text": "第一条",
                                      "text_raw": "第一条",
                                      "total_number": 2,
                                      "user": {"id": 201, "screen_name": "用户甲", "verified": false}
                                    },
                                    {
                                      "idstr": "5375291369456402",
                                      "rootidstr": "5375291369456402",
                                      "created_at": "Sat Dec 12 10:55:42 +0800 2026",
                                      "text": "第二条",
                                      "text_raw": "第二条",
                                      "total_number": 1,
                                      "user": {"id": 202, "screen_name": "用户乙", "verified": false}
                                    }
                                  ]
                                }
                                """,
                                MediaType.APPLICATION_JSON));

        mvc.perform(get("/post/comments").param("mblogId", "local-post"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(5))
                .andExpect(jsonPath("$.items.length()").value(2))
                .andExpect(jsonPath("$.hasMore").value(false))
                .andExpect(jsonPath("$.nextMaxId").value(nullValue()));
        upstream.verify();
    }

    @Test
    void ignores_parent_url_struct_pics_leaked_onto_replies_while_keeping_reply_own_pics()
            throws Exception {
        upstream.expect(
                        requestTo(
                                "https://weibo.com/ajax/statuses/buildComments?flow=0&is_reload=1&id=5375291369456401&is_show_bulletin=2&is_mix=1&fetch_level=1&max_id=0&count=20&uid=1401527553&locale=zh-CN"))
                .andRespond(
                        withSuccess(
                                """
                                {
                                  "ok": 1,
                                  "total_number": 2,
                                  "max_id": 0,
                                  "data": [
                                    {
                                      "idstr": "5375332557262127",
                                      "rootidstr": "5375291369456401",
                                      "created_at": "Sat Dec 12 11:00:00 +0800 2026",
                                      "text": "好图",
                                      "text_raw": "好图",
                                      "pic_num": 0,
                                      "user": {"id": 1401527553, "screen_name": "博主本人", "verified": true},
                                      "url_struct": [
                                        {
                                          "short_url": "http://t.cn/AXQPn5nW",
                                          "pic_ids": ["parent-pid"],
                                          "pic_infos": {
                                            "parent-pid": {
                                              "bmiddle": {"url": "https://wx3.sinaimg.cn/bmiddle/parent-pid.jpg", "width": 440, "height": 146}
                                            }
                                          },
                                          "vip_gif": {"comment_id": 5375291369456401}
                                        }
                                      ]
                                    },
                                    {
                                      "idstr": "5375332557262128",
                                      "rootidstr": "5375291369456401",
                                      "created_at": "Sat Dec 12 11:05:00 +0800 2026",
                                      "text": "我也发一张 ",
                                      "text_raw": "我也发一张 http://t.cn/AXOwnPic",
                                      "pic_num": 1,
                                      "mix_media_ids": ["http://t.cn/AXOwnPic"],
                                      "user": {"id": 202, "screen_name": "带图回复", "verified": false},
                                      "url_struct": [
                                        {
                                          "short_url": "http://t.cn/AXQPn5nW",
                                          "pic_ids": ["parent-pid"],
                                          "pic_infos": {
                                            "parent-pid": {
                                              "bmiddle": {"url": "https://wx3.sinaimg.cn/bmiddle/parent-pid.jpg", "width": 440, "height": 146}
                                            }
                                          },
                                          "vip_gif": {"comment_id": 5375291369456401}
                                        },
                                        {
                                          "short_url": "http://t.cn/AXOwnPic",
                                          "pic_ids": ["own-pid"],
                                          "pic_infos": {
                                            "own-pid": {
                                              "bmiddle": {"url": "https://wx4.sinaimg.cn/bmiddle/own-pid.jpg", "width": 440, "height": 440}
                                            }
                                          },
                                          "vip_gif": {"comment_id": 5375332557262128}
                                        }
                                      ]
                                    }
                                  ]
                                }
                                """,
                                MediaType.APPLICATION_JSON));

        mvc.perform(
                        get("/post/commentReplies")
                                .param("mblogId", "local-post")
                                .param("rootCommentId", "5375291369456401"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].id").value("5375332557262127"))
                .andExpect(jsonPath("$.items[0].pics.length()").value(0))
                .andExpect(jsonPath("$.items[1].id").value("5375332557262128"))
                .andExpect(jsonPath("$.items[1].pics.length()").value(1))
                .andExpect(jsonPath("$.items[1].pics[0].pid").value("own-pid"));
        upstream.verify();
    }

    @Test
    void likes_and_cancels_comment_like_through_weibo_comment_endpoints() throws Exception {
        expectCommentLikeWrite("updateLike", "5375291369456401");
        mvc.perform(
                        post("/post/commentLike")
                                .param("commentId", "5375291369456401")
                                .param("liked", "true"))
                .andExpect(status().isNoContent());
        upstream.verify();

        upstream.reset();
        expectCommentLikeWrite("destroyLike", "5375332557262127");
        mvc.perform(
                        post("/post/commentLike")
                                .param("commentId", "5375332557262127")
                                .param("liked", "false"))
                .andExpect(status().isNoContent());
        upstream.verify();
    }

    @Test
    void rejects_invalid_comment_parameters_and_unknown_posts_without_calling_weibo()
            throws Exception {
        mvc.perform(get("/post/comments").param("mblogId", "missing"))
                .andExpect(status().isNotFound());
        mvc.perform(get("/post/comments").param("mblogId", "local-post").param("maxId", "abc"))
                .andExpect(status().isBadRequest());
        mvc.perform(get("/post/comments").param("mblogId", "local-post").param("count", "0"))
                .andExpect(status().isBadRequest());
        mvc.perform(
                        get("/post/commentReplies")
                                .param("mblogId", "local-post")
                                .param("rootCommentId", "0"))
                .andExpect(status().isBadRequest());
        mvc.perform(post("/post/commentLike").param("commentId", "-1").param("liked", "true"))
                .andExpect(status().isBadRequest());
        upstream.verify();
    }

    @Test
    void propagates_rate_limit_and_security_challenge_on_comment_like() throws Exception {
        expectBootstrap();
        upstream.expect(requestTo("https://weibo.com/ajax/statuses/updateLike"))
                .andRespond(withStatus(HttpStatus.TOO_MANY_REQUESTS));
        mvc.perform(
                        post("/post/commentLike")
                                .param("commentId", "5375291369456401")
                                .param("liked", "true"))
                .andExpect(status().isTooManyRequests());
        upstream.verify();

        upstream.reset();
        expectBootstrap();
        upstream.expect(requestTo("https://weibo.com/ajax/statuses/updateLike"))
                .andRespond(
                        withSuccess("{\"ok\":0,\"error_code\":20067}", MediaType.APPLICATION_JSON));
        mvc.perform(
                        post("/post/commentLike")
                                .param("commentId", "5375291369456401")
                                .param("liked", "true"))
                .andExpect(status().isBadGateway())
                .andExpect(jsonPath("$.msg").value("微博要求安全验证，请前往微博网页版完成验证后重试。"));
        upstream.verify();
    }

    private void expectCommentLikeWrite(String endpoint, String commentId) {
        expectBootstrap();
        upstream.expect(requestTo("https://weibo.com/ajax/statuses/" + endpoint))
                .andExpect(method(HttpMethod.POST))
                .andExpect(content().string("object_id=" + commentId + "&object_type=comment"))
                .andExpect(header("X-XSRF-TOKEN", "xsrf/test+value"))
                .andExpect(header(HttpHeaders.COOKIE, containsString("SUB=test-credential")))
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
