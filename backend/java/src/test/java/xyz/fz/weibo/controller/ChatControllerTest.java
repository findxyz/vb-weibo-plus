package xyz.fz.weibo.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.ServletOutputStream;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.io.InputStream;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.client.ClientHttpResponse;
import org.springframework.mock.http.client.MockClientHttpResponse;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.web.client.ResponseExtractor;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;
import xyz.fz.weibo.client.exception.WeiboCookieExpiredException;
import xyz.fz.weibo.client.exception.WeiboException;
import xyz.fz.weibo.client.exception.WeiboRateLimitException;
import xyz.fz.weibo.domain.Group;
import xyz.fz.weibo.domain.GroupAutoCaptureState;
import xyz.fz.weibo.domain.GroupListView;
import xyz.fz.weibo.domain.MediaBinary;
import xyz.fz.weibo.domain.MessageBrief;
import xyz.fz.weibo.domain.MessageBriefResult;
import xyz.fz.weibo.domain.MessageCursorResult;
import xyz.fz.weibo.domain.MessageQueryResult;
import xyz.fz.weibo.domain.MessageView;
import xyz.fz.weibo.domain.SaveResult;
import xyz.fz.weibo.domain.WeiboVideoCover;
import xyz.fz.weibo.exception.InvalidRequestException;
import xyz.fz.weibo.model.response.GroupMessagesResponse;
import xyz.fz.weibo.service.chat.ChatService;
import xyz.fz.weibo.service.chat.ImageProxyService;
import xyz.fz.weibo.service.exception.MediaProcessingException;
import xyz.fz.weibo.service.exception.MessageSentButSyncFailedException;
import xyz.fz.weibo.service.exception.ResourceNotFoundException;

@WebMvcTest(ChatController.class)
class ChatControllerTest {

    @Autowired private MockMvc mockMvc;

    @Autowired private ObjectMapper objectMapper;

    @Autowired private ChatController chatController;

    @MockitoBean private ChatService chatService;

    @MockitoBean private ImageProxyService imageProxyService;

    @Test
    void shared_weibo_text_uses_the_group_message_reference_and_returns_business_json()
            throws Exception {
        when(chatService.queryMessageWeiboText(1, 100, false)).thenReturn("完整正文。\n\n结尾。");

        mockMvc.perform(get("/chat/messages/weiboText").param("gid", "1").param("mid", "100"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.text").value("完整正文。\n\n结尾。"))
                .andExpect(jsonPath("$.data").doesNotExist())
                .andExpect(jsonPath("$.ok").doesNotExist());
        verify(chatService).queryMessageWeiboText(1, 100, false);
    }

    @Test
    void shared_weibo_cover_returns_the_original_image_as_media() throws Exception {
        when(chatService.queryMessageWeiboCover(1, 100, true, 1))
                .thenReturn(
                        new WeiboVideoCover(
                                new MediaBinary(new byte[] {1, 2}, "image/jpeg"),
                                "https://weibo.com/tv/show/1034:123",
                                9));

        mockMvc.perform(
                        get("/chat/media")
                                .param("gid", "1")
                                .param("mid", "100")
                                .param("variant", "weiboCover")
                                .param("retweeted", "true")
                                .param("videoIndex", "1"))
                .andExpect(status().isOk())
                .andExpect(
                        header().string("X-Weibo-Video-Url", "https://weibo.com/tv/show/1034:123"))
                .andExpect(header().string("X-Weibo-Video-Duration", "9"))
                .andExpect(content().contentType("image/jpeg"))
                .andExpect(content().bytes(new byte[] {1, 2}));
    }

    @Test
    void shared_weibo_video_stream_preserves_the_range_and_does_not_redirect() throws Exception {
        when(chatService.streamMessageWeiboVideo(
                        eq(1L), eq(100L), eq(true), eq(1), eq("bytes=1-2"), any()))
                .thenAnswer(invocation -> {
                    ResponseExtractor<Void> extractor = invocation.getArgument(5);
                    var upstream =
                            new MockClientHttpResponse(
                                    new byte[] {1, 2}, HttpStatus.PARTIAL_CONTENT);
                    upstream.getHeaders().set(HttpHeaders.CONTENT_TYPE, "video/mp4");
                    upstream.getHeaders().set(HttpHeaders.CONTENT_RANGE, "bytes 1-2/20");
                    return extractor.extractData(upstream);
                });

        mockMvc.perform(
                        get("/chat/media")
                                .param("gid", "1")
                                .param("mid", "100")
                                .param("variant", "weiboVideo")
                                .param("retweeted", "true")
                                .param("videoIndex", "1")
                                .header(HttpHeaders.RANGE, "bytes=1-2"))
                .andExpect(status().isPartialContent())
                .andExpect(header().string(HttpHeaders.CONTENT_RANGE, "bytes 1-2/20"))
                .andExpect(header().doesNotExist(HttpHeaders.LOCATION))
                .andExpect(content().contentType("video/mp4"))
                .andExpect(content().bytes(new byte[] {1, 2}));
    }

    @Test
    void sync_has_no_request_arguments_and_returns_the_full_local_group_list() throws Exception {
        when(chatService.syncGroups()).thenReturn(List.of(group(2), group(1)));

        assertThat(ChatController.class.getMethod("syncGroups").getParameterCount()).isZero();
        mockMvc.perform(post("/chat/groups/sync"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].gid").value(2))
                .andExpect(jsonPath("$[0].admins[0]").value(10))
                .andExpect(jsonPath("$[1].gid").value(1));

        verify(chatService).syncGroups();
    }

    @Test
    void lists_local_groups_including_gid_only_placeholders() throws Exception {
        when(chatService.queryGroupList())
                .thenReturn(
                        List.of(
                                new GroupListView(
                                        3, "", "", 0, 500, 0, List.of(), "", 0, true, "发送者", "最新消息",
                                        0)));

        mockMvc.perform(get("/chat/groups"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].gid").value(3))
                .andExpect(jsonPath("$[0].name").value(""))
                .andExpect(jsonPath("$[0].maxMember").value(500))
                .andExpect(jsonPath("$[0].admins").isEmpty())
                .andExpect(jsonPath("$[0].autoCapture").value(true))
                .andExpect(jsonPath("$[0].latestSenderName").value("发送者"))
                .andExpect(jsonPath("$[0].latestMessage").value("最新消息"));

        verify(chatService).queryGroupList();
    }

    @Test
    void toggles_group_auto_capture_and_maps_missing_group_to_not_found() throws Exception {
        when(chatService.setGroupAutoCapture(101, true))
                .thenReturn(new GroupAutoCaptureState(101, true));
        when(chatService.setGroupAutoCapture(404, false))
                .thenThrow(new ResourceNotFoundException("本地群聊不存在。"));

        mockMvc.perform(
                        post("/chat/groups/autoCapture")
                                .contentType(MediaType.APPLICATION_FORM_URLENCODED)
                                .param("gid", "101")
                                .param("enabled", "true"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.gid").value(101))
                .andExpect(jsonPath("$.autoCapture").value(true));

        mockMvc.perform(
                        post("/chat/groups/autoCapture")
                                .param("gid", "404")
                                .param("enabled", "false"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value(404));

        verify(chatService).setGroupAutoCapture(101, true);
        verify(chatService).setGroupAutoCapture(404, false);
    }

    @Test
    void maps_missing_upstream_contacts_to_bad_gateway() throws Exception {
        when(chatService.syncGroups()).thenThrow(new WeiboException("群列表响应缺少 contacts。", -1));

        mockMvc.perform(post("/chat/groups/sync"))
                .andExpect(status().isBadGateway())
                .andExpect(jsonPath("$.code").value(502));
    }

    @Test
    void incremental_binds_only_the_required_gid_query_parameter() throws Exception {
        when(chatService.saveIncremental(101)).thenReturn(new SaveResult(3, 2, 1));

        mockMvc.perform(post("/chat/incremental").param("gid", "101"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.fetchedCount").value(3))
                .andExpect(jsonPath("$.insertedCount").value(2))
                .andExpect(jsonPath("$.ignoredCount").value(1));

        verify(chatService).saveIncremental(101);
    }

    @Test
    void attitudes_maps_upstream_snapshots_by_mid_and_rejects_malformed_mids() throws Exception {
        when(chatService.queryAttitudes(101L, List.of(100L, 200L)))
                .thenReturn(
                        Map.of(200L, List.of(new GroupMessagesResponse.Attitude("good", 5, 1))));

        mockMvc.perform(get("/chat/attitudes").param("gid", "101").param("mids", "100, 200"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$['200'][0].name").value("good"))
                .andExpect(jsonPath("$['200'][0].count").value(5))
                .andExpect(jsonPath("$['200'][0].selected").value(1));

        mockMvc.perform(get("/chat/attitudes").param("gid", "101").param("mids", "100,x"))
                .andExpect(status().isBadRequest());

        verify(chatService).queryAttitudes(101L, List.of(100L, 200L));
    }

    @Test
    void post_attitudes_delegates_and_returns_no_content() throws Exception {
        mockMvc.perform(
                        post("/chat/attitudes")
                                .param("gid", "101")
                                .param("mid", "200")
                                .param("attitude", "鼓掌")
                                .param("selected", "true"))
                .andExpect(status().isNoContent());

        verify(chatService).setAttitude(101L, 200L, "鼓掌", true);
    }

    @Test
    void messages_binds_inclusive_shanghai_times_filters_and_pagination() throws Exception {
        MessageView view =
                new MessageView(
                        100,
                        101,
                        321,
                        "普通消息",
                        0,
                        9,
                        "发送者",
                        "",
                        "消息",
                        List.of(),
                        List.of(),
                        "",
                        Map.of(),
                        List.of(),
                        "",
                        1_000,
                        2_000,
                        "",
                        "",
                        "/chat/media?gid=101&mid=100&variant=video",
                        "");
        when(chatService.queryMessages(
                        101, 1_783_652_523_000L, 1_783_656_184_000L, "发送者", "消息", 2, 20))
                .thenReturn(new MessageQueryResult(group(101), List.of(view), 2, 20, 1));

        mockMvc.perform(
                        get("/chat/messages")
                                .param("gid", "101")
                                .param("start", "2026-07-10 11:02:03")
                                .param("end", "2026-07-10 12:03:04")
                                .param("senderName", "发送者")
                                .param("keyword", "消息")
                                .param("page", "2")
                                .param("size", "20"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.group.gid").value(101))
                .andExpect(jsonPath("$.items[0].mid").value(100))
                .andExpect(
                        jsonPath("$.items[0].videoUrl")
                                .value("/chat/media?gid=101&mid=100&variant=video"))
                .andExpect(jsonPath("$.items[0].group").doesNotExist())
                .andExpect(jsonPath("$.page").value(2))
                .andExpect(jsonPath("$.size").value(20))
                .andExpect(jsonPath("$.total").value(1));
    }

    @Test
    void messages_returns_sender_avatar() throws Exception {
        MessageView view =
                objectMapper.readValue(
                        """
                        {"mid": 100, "gid": 101, "senderAvatar": "https://example.test/avatar.jpg"}
                        """,
                        MessageView.class);
        when(chatService.queryMessages(101, null, null, null, null, 1, 100))
                .thenReturn(new MessageQueryResult(group(101), List.of(view), 1, 100, 1));

        mockMvc.perform(
                        get("/chat/messages")
                                .param("gid", "101")
                                .param("page", "1")
                                .param("size", "100"))
                .andExpect(status().isOk())
                .andExpect(
                        jsonPath("$.items[0].senderAvatar")
                                .value("https://example.test/avatar.jpg"));
    }

    @Test
    void messages_requires_gid() throws Exception {
        mockMvc.perform(get("/chat/messages")).andExpect(status().isBadRequest());
    }

    @Test
    void messages_requires_explicit_page_and_size() throws Exception {
        mockMvc.perform(get("/chat/messages").param("gid", "101").param("size", "100"))
                .andExpect(status().isBadRequest());
        mockMvc.perform(get("/chat/messages").param("gid", "101").param("page", "1"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void messages_treats_blank_optional_filters_as_absent() throws Exception {
        when(chatService.queryMessages(101, null, null, " ", "\t", 1, 100))
                .thenReturn(new MessageQueryResult(group(101), List.of(), 1, 100, 0));

        mockMvc.perform(
                        get("/chat/messages")
                                .param("gid", "101")
                                .param("start", " ")
                                .param("end", "\t")
                                .param("senderName", " ")
                                .param("keyword", "\t")
                                .param("page", "1")
                                .param("size", "100"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(0));
    }

    @Test
    void cursor_messages_bind_the_composite_cursor_and_return_the_next_cursor() throws Exception {
        MessageView view =
                objectMapper.readValue(
                        """
                        {"mid": 100, "gid": 101, "createdAt": 1000}
                        """,
                        MessageView.class);
        when(chatService.queryMessagesByCursor(101, 2_000L, 200L, null, null, 20))
                .thenReturn(
                        new MessageCursorResult(
                                group(101), List.of(view), 20, true, 1_000L, 100L, null, null));

        mockMvc.perform(
                        get("/chat/messages/cursor")
                                .param("gid", "101")
                                .param("beforeCreatedAt", "2000")
                                .param("beforeMid", "200")
                                .param("size", "20"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.group.gid").value(101))
                .andExpect(jsonPath("$.items[0].mid").value(100))
                .andExpect(jsonPath("$.size").value(20))
                .andExpect(jsonPath("$.hasMore").value(true))
                .andExpect(jsonPath("$.nextBeforeCreatedAt").value(1_000))
                .andExpect(jsonPath("$.nextBeforeMid").value(100))
                .andExpect(jsonPath("$.nextAfterCreatedAt").isEmpty())
                .andExpect(jsonPath("$.nextAfterMid").isEmpty());

        verify(chatService).queryMessagesByCursor(101, 2_000L, 200L, null, null, 20);
    }

    @Test
    void cursor_messages_bind_the_after_cursor_for_newer_messages() throws Exception {
        MessageView view =
                objectMapper.readValue(
                        """
                        {"mid": 300, "gid": 101, "createdAt": 3000}
                        """,
                        MessageView.class);
        when(chatService.queryMessagesByCursor(101, null, null, 2_000L, 200L, 20))
                .thenReturn(
                        new MessageCursorResult(
                                group(101), List.of(view), 20, true, null, null, 3_000L, 300L));

        mockMvc.perform(
                        get("/chat/messages/cursor")
                                .param("gid", "101")
                                .param("afterCreatedAt", "2000")
                                .param("afterMid", "200")
                                .param("size", "20"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].mid").value(300))
                .andExpect(jsonPath("$.hasMore").value(true))
                .andExpect(jsonPath("$.nextBeforeCreatedAt").isEmpty())
                .andExpect(jsonPath("$.nextBeforeMid").isEmpty())
                .andExpect(jsonPath("$.nextAfterCreatedAt").value(3_000))
                .andExpect(jsonPath("$.nextAfterMid").value(300));

        verify(chatService).queryMessagesByCursor(101, null, null, 2_000L, 200L, 20);
    }

    @Test
    void since_binds_shanghai_time_and_optional_starting_mid_from_query_parameters()
            throws Exception {
        mockMvc.perform(
                        post("/chat/since")
                                .param("gid", "101")
                                .param("sinceTime", "2026-07-10 11:02:03")
                                .param("beforeMid", "50"))
                .andExpect(status().isNoContent());

        verify(chatService).saveBySince(101, 1_783_652_523_000L, 50L);
    }

    @Test
    void since_requires_gid_and_time_but_allows_omitting_before_mid() throws Exception {
        mockMvc.perform(
                        post("/chat/since")
                                .param("gid", "101")
                                .param("sinceTime", "2026-07-10 11:02:03"))
                .andExpect(status().isNoContent());
        mockMvc.perform(post("/chat/since").param("gid", "101")).andExpect(status().isBadRequest());

        verify(chatService).saveBySince(101, 1_783_652_523_000L, null);
    }

    @Test
    void media_returns_only_mapped_bytes_and_content_type() throws Exception {
        when(chatService.queryMessageMedia(101, 100, "preview"))
                .thenReturn(new MediaBinary(new byte[] {1, 2, 3}, "image/jpeg"));

        mockMvc.perform(
                        get("/chat/media")
                                .param("gid", "101")
                                .param("mid", "100")
                                .param("variant", "preview"))
                .andExpect(status().isOk())
                .andExpect(header().string("Content-Type", "image/jpeg"))
                .andExpect(header().string("Cache-Control", "max-age=86400, private"))
                .andExpect(header().doesNotExist("Content-Disposition"))
                .andExpect(header().doesNotExist("Set-Cookie"))
                .andExpect(content().bytes(new byte[] {1, 2, 3}));
    }

    @Test
    void video_streams_the_full_response_with_playback_headers() throws Exception {
        MockClientHttpResponse upstream =
                new MockClientHttpResponse(new byte[] {4, 5, 6}, HttpStatus.OK);
        upstream.getHeaders().setContentType(MediaType.valueOf("video/mp4"));
        upstream.getHeaders().setContentLength(3);
        doAnswer(
                        invocation -> {
                            ResponseExtractor<Void> extractor = invocation.getArgument(2);
                            return extractor.extractData(upstream);
                        })
                .when(chatService)
                .streamMessageVideo(eq(101L), eq(100L), any());

        mockMvc.perform(
                        get("/chat/media")
                                .param("gid", "101")
                                .param("mid", "100")
                                .param("variant", "video"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CONTENT_TYPE, "video/mp4"))
                .andExpect(header().longValue(HttpHeaders.CONTENT_LENGTH, 3))
                .andExpect(header().string(HttpHeaders.ACCEPT_RANGES, "bytes"))
                .andExpect(content().bytes(new byte[] {4, 5, 6}));
    }

    @Test
    void video_normalizes_a_valid_upstream_range_to_partial_content() throws Exception {
        MockClientHttpResponse upstream =
                new MockClientHttpResponse(new byte[] {5, 6}, HttpStatus.OK);
        upstream.getHeaders().setContentType(MediaType.valueOf("video/mp4"));
        upstream.getHeaders().setContentLength(2);
        upstream.getHeaders().set(HttpHeaders.CONTENT_RANGE, "bytes 1-2/4");
        upstream.getHeaders().set(HttpHeaders.ACCEPT_RANGES, "bytes");
        doAnswer(
                        invocation -> {
                            ResponseExtractor<Void> extractor = invocation.getArgument(3);
                            return extractor.extractData(upstream);
                        })
                .when(chatService)
                .streamMessageVideo(
                        eq(101L),
                        eq(100L),
                        argThat(headers -> "bytes=1-2".equals(headers.getFirst(HttpHeaders.RANGE))),
                        any());

        mockMvc.perform(
                        get("/chat/media")
                                .param("gid", "101")
                                .param("mid", "100")
                                .param("variant", "video")
                                .header(HttpHeaders.RANGE, "bytes=1-2"))
                .andExpect(status().isPartialContent())
                .andExpect(header().string(HttpHeaders.CONTENT_TYPE, "video/mp4"))
                .andExpect(header().longValue(HttpHeaders.CONTENT_LENGTH, 2))
                .andExpect(header().string(HttpHeaders.CONTENT_RANGE, "bytes 1-2/4"))
                .andExpect(header().string(HttpHeaders.ACCEPT_RANGES, "bytes"))
                .andExpect(content().bytes(new byte[] {5, 6}));
    }

    @Test
    void video_supports_an_open_ended_range() throws Exception {
        MockClientHttpResponse upstream =
                new MockClientHttpResponse(new byte[] {3, 4}, HttpStatus.OK);
        upstream.getHeaders().setContentType(MediaType.valueOf("video/mp4"));
        upstream.getHeaders().setContentLength(2);
        upstream.getHeaders().set(HttpHeaders.CONTENT_RANGE, "bytes 2-3/4");
        doAnswer(
                        invocation -> {
                            ResponseExtractor<Void> extractor = invocation.getArgument(3);
                            return extractor.extractData(upstream);
                        })
                .when(chatService)
                .streamMessageVideo(
                        eq(101L),
                        eq(100L),
                        argThat(headers -> "bytes=2-".equals(headers.getFirst(HttpHeaders.RANGE))),
                        any());

        mockMvc.perform(
                        get("/chat/media")
                                .param("gid", "101")
                                .param("mid", "100")
                                .param("variant", "video")
                                .header(HttpHeaders.RANGE, "bytes=2-"))
                .andExpect(status().isPartialContent())
                .andExpect(header().string(HttpHeaders.CONTENT_RANGE, "bytes 2-3/4"))
                .andExpect(content().bytes(new byte[] {3, 4}));
    }

    @Test
    void video_rejects_an_upstream_range_that_does_not_match_the_request() throws Exception {
        MockClientHttpResponse upstream =
                new MockClientHttpResponse(new byte[] {1, 2}, HttpStatus.OK);
        upstream.getHeaders().setContentType(MediaType.valueOf("video/mp4"));
        upstream.getHeaders().setContentLength(2);
        upstream.getHeaders().set(HttpHeaders.CONTENT_RANGE, "bytes 0-1/4");
        doAnswer(
                        invocation -> {
                            ResponseExtractor<Void> extractor = invocation.getArgument(3);
                            return extractor.extractData(upstream);
                        })
                .when(chatService)
                .streamMessageVideo(eq(101L), eq(100L), any(HttpHeaders.class), any());

        mockMvc.perform(
                        get("/chat/media")
                                .param("gid", "101")
                                .param("mid", "100")
                                .param("variant", "video")
                                .header(HttpHeaders.RANGE, "bytes=1-2"))
                .andExpect(status().isBadGateway());
    }

    @Test
    void video_returns_range_not_satisfiable_when_upstream_ignores_an_out_of_bounds_range()
            throws Exception {
        MockClientHttpResponse upstream =
                new MockClientHttpResponse(new byte[] {1, 2, 3, 4}, HttpStatus.OK);
        upstream.getHeaders().setContentType(MediaType.valueOf("video/mp4"));
        upstream.getHeaders().setContentLength(4);
        doAnswer(
                        invocation -> {
                            ResponseExtractor<Void> extractor = invocation.getArgument(3);
                            return extractor.extractData(upstream);
                        })
                .when(chatService)
                .streamMessageVideo(
                        eq(101L),
                        eq(100L),
                        argThat(headers -> "bytes=10-".equals(headers.getFirst(HttpHeaders.RANGE))),
                        any());

        mockMvc.perform(
                        get("/chat/media")
                                .param("gid", "101")
                                .param("mid", "100")
                                .param("variant", "video")
                                .header(HttpHeaders.RANGE, "bytes=10-"))
                .andExpect(status().isRequestedRangeNotSatisfiable())
                .andExpect(header().string(HttpHeaders.CONTENT_RANGE, "bytes */4"))
                .andExpect(header().string(HttpHeaders.ACCEPT_RANGES, "bytes"))
                .andExpect(content().bytes(new byte[0]));
    }

    @Test
    void video_preserves_a_standard_upstream_range_not_satisfiable_response() throws Exception {
        MockClientHttpResponse upstream =
                new MockClientHttpResponse(new byte[0], HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE);
        upstream.getHeaders().set(HttpHeaders.CONTENT_RANGE, "bytes */4");
        doAnswer(
                        invocation -> {
                            ResponseExtractor<Void> extractor = invocation.getArgument(3);
                            return extractor.extractData(upstream);
                        })
                .when(chatService)
                .streamMessageVideo(eq(101L), eq(100L), any(HttpHeaders.class), any());

        mockMvc.perform(
                        get("/chat/media")
                                .param("gid", "101")
                                .param("mid", "100")
                                .param("variant", "video")
                                .header(HttpHeaders.RANGE, "bytes=10-"))
                .andExpect(status().isRequestedRangeNotSatisfiable())
                .andExpect(header().string(HttpHeaders.CONTENT_RANGE, "bytes */4"))
                .andExpect(header().string(HttpHeaders.ACCEPT_RANGES, "bytes"))
                .andExpect(content().bytes(new byte[0]));
    }

    @Test
    void video_stops_normally_when_the_client_disconnects_during_streaming() throws Exception {
        MockClientHttpResponse upstream =
                new MockClientHttpResponse(new byte[] {1, 2}, HttpStatus.OK);
        upstream.getHeaders().setContentType(MediaType.valueOf("video/mp4"));
        upstream.getHeaders().setContentLength(2);
        upstream.getHeaders().set(HttpHeaders.CONTENT_RANGE, "bytes 0-1/4");
        doAnswer(
                        invocation -> {
                            ResponseExtractor<Void> extractor = invocation.getArgument(3);
                            return extractor.extractData(upstream);
                        })
                .when(chatService)
                .streamMessageVideo(eq(101L), eq(100L), any(HttpHeaders.class), any());
        ServletOutputStream output = mock(ServletOutputStream.class);
        doThrow(new IOException("客户端已断开。"))
                .when(output)
                .write(any(byte[].class), anyInt(), anyInt());
        HttpServletResponse response = mock(HttpServletResponse.class);
        when(response.getOutputStream()).thenReturn(output);

        assertThatCode(() ->
                        chatController.queryMessageMedia(
                                101, 100, "video", false, 0, "bytes=0-1", response))
                .doesNotThrowAnyException();
    }

    @Test
    void video_stops_normally_when_the_upstream_disconnects_during_streaming() throws Exception {
        ClientHttpResponse upstream = mock(ClientHttpResponse.class);
        when(upstream.getStatusCode()).thenReturn(HttpStatus.OK);
        @SuppressWarnings("PMD.LooseCoupling")
        HttpHeaders upstreamHeaders = new HttpHeaders();
        upstreamHeaders.setContentType(MediaType.valueOf("video/mp4"));
        upstreamHeaders.setContentLength(4);
        upstreamHeaders.set(HttpHeaders.CONTENT_RANGE, "bytes 0-3/4");
        when(upstream.getHeaders()).thenReturn(upstreamHeaders);
        when(upstream.getBody())
                .thenReturn(
                        new InputStream() {
                            @Override
                            public int read() {
                                return 0;
                            }

                            @Override
                            public int read(byte[] b) throws IOException {
                                throw new IOException(
                                        "Premature end of Content-Length delimited message body");
                            }
                        });
        doAnswer(
                        invocation -> {
                            ResponseExtractor<Void> extractor = invocation.getArgument(3);
                            return extractor.extractData(upstream);
                        })
                .when(chatService)
                .streamMessageVideo(eq(101L), eq(100L), any(HttpHeaders.class), any());
        ServletOutputStream output = mock(ServletOutputStream.class);
        HttpServletResponse response = mock(HttpServletResponse.class);
        when(response.getOutputStream()).thenReturn(output);

        assertThatCode(() ->
                        chatController.queryMessageMedia(
                                101, 100, "video", false, 0, "bytes=0-3", response))
                .doesNotThrowAnyException();
    }

    @Test
    void video_rejects_malformed_and_multiple_ranges_before_requesting_upstream() throws Exception {
        mockMvc.perform(
                        get("/chat/media")
                                .param("gid", "101")
                                .param("mid", "100")
                                .param("variant", "video")
                                .header(HttpHeaders.RANGE, "bytes=bad"))
                .andExpect(status().isBadRequest());
        mockMvc.perform(
                        get("/chat/media")
                                .param("gid", "101")
                                .param("mid", "100")
                                .param("variant", "video")
                                .header(HttpHeaders.RANGE, "bytes=0-1,2-3"))
                .andExpect(status().isBadRequest());

        verifyNoInteractions(chatService);
    }

    @Test
    void video_translates_a_suffix_range_after_probing_the_complete_length() throws Exception {
        MockClientHttpResponse probe = new MockClientHttpResponse(new byte[] {1}, HttpStatus.OK);
        probe.getHeaders().setContentType(MediaType.valueOf("video/mp4"));
        probe.getHeaders().setContentLength(1);
        probe.getHeaders().set(HttpHeaders.CONTENT_RANGE, "bytes 0-0/4");
        MockClientHttpResponse suffix =
                new MockClientHttpResponse(new byte[] {3, 4}, HttpStatus.OK);
        suffix.getHeaders().setContentType(MediaType.valueOf("video/mp4"));
        suffix.getHeaders().setContentLength(2);
        suffix.getHeaders().set(HttpHeaders.CONTENT_RANGE, "bytes 2-3/4");
        doAnswer(
                        invocation -> {
                            ResponseExtractor<Long> extractor = invocation.getArgument(3);
                            return extractor.extractData(probe);
                        })
                .when(chatService)
                .streamMessageVideo(
                        eq(101L),
                        eq(100L),
                        argThat(headers -> "bytes=0-0".equals(headers.getFirst(HttpHeaders.RANGE))),
                        any());
        doAnswer(
                        invocation -> {
                            ResponseExtractor<Void> extractor = invocation.getArgument(3);
                            return extractor.extractData(suffix);
                        })
                .when(chatService)
                .streamMessageVideo(
                        eq(101L),
                        eq(100L),
                        argThat(headers -> "bytes=2-3".equals(headers.getFirst(HttpHeaders.RANGE))),
                        any());

        mockMvc.perform(
                        get("/chat/media")
                                .param("gid", "101")
                                .param("mid", "100")
                                .param("variant", "video")
                                .header(HttpHeaders.RANGE, "bytes=-2"))
                .andExpect(status().isPartialContent())
                .andExpect(header().string(HttpHeaders.CONTENT_RANGE, "bytes 2-3/4"))
                .andExpect(header().longValue(HttpHeaders.CONTENT_LENGTH, 2))
                .andExpect(content().bytes(new byte[] {3, 4}));
    }

    @Test
    void video_rejects_an_upstream_response_without_content_length() throws Exception {
        MockClientHttpResponse upstream =
                new MockClientHttpResponse(new byte[] {4, 5, 6}, HttpStatus.OK);
        upstream.getHeaders().setContentType(MediaType.valueOf("video/mp4"));
        doAnswer(
                        invocation -> {
                            ResponseExtractor<Void> extractor = invocation.getArgument(2);
                            return extractor.extractData(upstream);
                        })
                .when(chatService)
                .streamMessageVideo(eq(101L), eq(101L), any());

        mockMvc.perform(
                        get("/chat/media")
                                .param("gid", "101")
                                .param("mid", "101")
                                .param("variant", "video"))
                .andExpect(status().isBadGateway());
    }

    @Test
    void image_proxies_bytes_and_content_type() throws Exception {
        when(imageProxyService.fetch("https://example.test/avatar.jpg"))
                .thenReturn(new MediaBinary(new byte[] {4, 5, 6}, "image/jpeg"));

        mockMvc.perform(get("/chat/image").param("url", "https://example.test/avatar.jpg"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CONTENT_TYPE, "image/jpeg"))
                .andExpect(content().bytes(new byte[] {4, 5, 6}));

        verify(imageProxyService).fetch("https://example.test/avatar.jpg");
    }

    @Test
    void image_maps_upstream_failure_to_bad_gateway() throws Exception {
        when(imageProxyService.fetch("https://example.test/avatar.jpg"))
                .thenThrow(new ResponseStatusException(HttpStatus.BAD_GATEWAY));

        mockMvc.perform(get("/chat/image").param("url", "https://example.test/avatar.jpg"))
                .andExpect(status().isBadGateway());
    }

    @Test
    void media_maps_local_and_upstream_errors() throws Exception {
        when(chatService.queryMessageMedia(101, 100, "bad"))
                .thenThrow(new InvalidRequestException("不支持。"));
        when(chatService.queryMessageMedia(101, 101, "preview"))
                .thenThrow(new ResourceNotFoundException("不存在。"));
        when(chatService.queryMessageMedia(101, 102, "preview"))
                .thenThrow(new WeiboCookieExpiredException("Credential 失效。"));
        when(chatService.queryMessageMedia(101, 103, "preview"))
                .thenThrow(new WeiboRateLimitException("限流。"));
        when(chatService.queryMessageMedia(101, 104, "preview"))
                .thenThrow(new WeiboException("下载失败。", -1));

        mockMvc.perform(
                        get("/chat/media")
                                .param("gid", "101")
                                .param("mid", "100")
                                .param("variant", "bad"))
                .andExpect(status().isBadRequest());
        mockMvc.perform(
                        get("/chat/media")
                                .param("gid", "101")
                                .param("mid", "101")
                                .param("variant", "preview"))
                .andExpect(status().isNotFound());
        mockMvc.perform(
                        get("/chat/media")
                                .param("gid", "101")
                                .param("mid", "102")
                                .param("variant", "preview"))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(
                        get("/chat/media")
                                .param("gid", "101")
                                .param("mid", "103")
                                .param("variant", "preview"))
                .andExpect(status().isTooManyRequests());
        mockMvc.perform(
                        get("/chat/media")
                                .param("gid", "101")
                                .param("mid", "104")
                                .param("variant", "preview"))
                .andExpect(status().isBadGateway());
    }

    @Test
    void send_text_binds_gid_and_content_and_returns_the_incremental_capture_result()
            throws Exception {
        when(chatService.sendText(101, "hello")).thenReturn(new SaveResult(3, 2, 1));

        mockMvc.perform(post("/chat/messages/send").param("gid", "101").param("content", "hello"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.fetchedCount").value(3))
                .andExpect(jsonPath("$.insertedCount").value(2))
                .andExpect(jsonPath("$.ignoredCount").value(1));

        verify(chatService).sendText(101, "hello");
    }

    @Test
    void send_text_requires_gid_and_content() throws Exception {
        mockMvc.perform(post("/chat/messages/send").param("content", "hello"))
                .andExpect(status().isBadRequest());
        mockMvc.perform(post("/chat/messages/send").param("gid", "101"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void send_text_maps_upstream_failure_to_bad_gateway() throws Exception {
        when(chatService.sendText(101, "hello"))
                .thenThrow(new WeiboException("消息发送失败：result != true。", -1));

        mockMvc.perform(post("/chat/messages/send").param("gid", "101").param("content", "hello"))
                .andExpect(status().isBadGateway())
                .andExpect(jsonPath("$.code").value(502));
    }

    @Test
    void send_text_maps_sync_failure_to_conflict() throws Exception {
        when(chatService.sendText(101, "hello"))
                .thenThrow(
                        new MessageSentButSyncFailedException(
                                "消息已发出，但本地同步失败，稍后会自动补全。", new RuntimeException()));

        mockMvc.perform(post("/chat/messages/send").param("gid", "101").param("content", "hello"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value(409));
    }

    @Test
    void send_image_binds_gid_and_file_and_returns_the_incremental_capture_result()
            throws Exception {
        MockMultipartFile file =
                new MockMultipartFile("file", "test.png", "image/png", new byte[] {1, 2, 3});
        when(chatService.sendImage(eq(101L), any(MultipartFile.class)))
                .thenReturn(new SaveResult(3, 2, 1));

        mockMvc.perform(multipart("/chat/messages/sendImage").file(file).param("gid", "101"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.fetchedCount").value(3))
                .andExpect(jsonPath("$.insertedCount").value(2))
                .andExpect(jsonPath("$.ignoredCount").value(1));

        verify(chatService).sendImage(eq(101L), any(MultipartFile.class));
    }

    @Test
    void send_image_requires_gid_and_file() throws Exception {
        MockMultipartFile file =
                new MockMultipartFile("file", "test.png", "image/png", new byte[] {1, 2, 3});
        mockMvc.perform(multipart("/chat/messages/sendImage").file(file))
                .andExpect(status().isBadRequest());
        mockMvc.perform(multipart("/chat/messages/sendImage").param("gid", "101"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void send_image_maps_upstream_failure_to_bad_gateway() throws Exception {
        MockMultipartFile file =
                new MockMultipartFile("file", "test.png", "image/png", new byte[] {1, 2, 3});
        when(chatService.sendImage(eq(101L), any(MultipartFile.class)))
                .thenThrow(new WeiboException("图片消息发送失败：result != true。", -1));

        mockMvc.perform(multipart("/chat/messages/sendImage").file(file).param("gid", "101"))
                .andExpect(status().isBadGateway())
                .andExpect(jsonPath("$.code").value(502));
    }

    @Test
    void send_image_maps_sync_failure_to_conflict() throws Exception {
        MockMultipartFile file =
                new MockMultipartFile("file", "test.png", "image/png", new byte[] {1, 2, 3});
        when(chatService.sendImage(eq(101L), any(MultipartFile.class)))
                .thenThrow(
                        new MessageSentButSyncFailedException(
                                "消息已发出，但本地同步失败，稍后会自动补全。", new RuntimeException()));

        mockMvc.perform(multipart("/chat/messages/sendImage").file(file).param("gid", "101"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value(409));
    }

    @Test
    void send_video_binds_gid_and_file_and_returns_the_incremental_capture_result()
            throws Exception {
        MockMultipartFile file =
                new MockMultipartFile("file", "test.mp4", "video/mp4", new byte[] {1, 2, 3});
        when(chatService.sendVideo(eq(101L), any(MultipartFile.class)))
                .thenReturn(new SaveResult(3, 2, 1));

        mockMvc.perform(multipart("/chat/messages/sendVideo").file(file).param("gid", "101"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.fetchedCount").value(3))
                .andExpect(jsonPath("$.insertedCount").value(2))
                .andExpect(jsonPath("$.ignoredCount").value(1));

        verify(chatService).sendVideo(eq(101L), any(MultipartFile.class));
    }

    @Test
    void send_video_returns_original_media_processing_error_as_bad_gateway() throws Exception {
        MockMultipartFile file =
                new MockMultipartFile("file", "test.mp4", "video/mp4", new byte[] {1, 2, 3});
        String message = "未检测到 ffmpeg，无法发送视频。";
        when(chatService.sendVideo(eq(101L), any(MultipartFile.class)))
                .thenThrow(new MediaProcessingException(message));

        mockMvc.perform(multipart("/chat/messages/sendVideo").file(file).param("gid", "101"))
                .andExpect(status().isBadGateway())
                .andExpect(jsonPath("$.code").value(502))
                .andExpect(jsonPath("$.msg").value(message));
    }

    @Test
    void send_video_requires_gid_and_file() throws Exception {
        MockMultipartFile file =
                new MockMultipartFile("file", "test.mp4", "video/mp4", new byte[] {1, 2, 3});
        mockMvc.perform(multipart("/chat/messages/sendVideo").file(file))
                .andExpect(status().isBadRequest());
        mockMvc.perform(multipart("/chat/messages/sendVideo").param("gid", "101"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void query_messages_brief_returns_compact_fields() throws Exception {
        when(chatService.queryMessagesBrief(101L, null, null, null, "热搜", 1, 50))
                .thenReturn(
                        new MessageBriefResult(
                                101L,
                                1L,
                                1,
                                50,
                                List.of(
                                        new MessageBrief(
                                                999L, "小明", "今天热搜第一", "2026-12-05 12:00:00"))));

        mockMvc.perform(
                        get("/chat/messages/brief")
                                .param("gid", "101")
                                .param("keyword", "热搜")
                                .param("page", "1")
                                .param("size", "50"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.gid").value(101))
                .andExpect(jsonPath("$.total").value(1))
                .andExpect(jsonPath("$.items[0].mid").value(999))
                .andExpect(jsonPath("$.items[0].senderName").value("小明"))
                .andExpect(jsonPath("$.items[0].text").value("今天热搜第一"))
                .andExpect(jsonPath("$.items[0].senderAvatar").doesNotExist());
    }

    private Group group(long gid) {
        return new Group(gid, "群", "", 1, 500, 10, List.of(10L), "简介", 1);
    }
}
