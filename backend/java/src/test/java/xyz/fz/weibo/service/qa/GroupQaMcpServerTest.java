package xyz.fz.weibo.service.qa;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.net.ProxySelector;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.PageImpl;
import xyz.fz.weibo.client.QaMcpServerConfig;
import xyz.fz.weibo.entity.MessageEntity;
import xyz.fz.weibo.repository.MessageRepository;

@ExtendWith(MockitoExtension.class)
class GroupQaMcpServerTest {

    private final ObjectMapper objectMapper = new ObjectMapper();

    @Mock private MessageRepository messageRepository;

    @Test
    void parse_loopback_mcp_uri_rejects_non_loopback_and_non_mcp_paths() {
        assertThatThrownBy(() ->
                        GroupQaMcpStdioBridge.parseLoopbackMcpUri(
                                "http://example.com:8080/mcp/abc"))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() ->
                        GroupQaMcpStdioBridge.parseLoopbackMcpUri(
                                "http://127.0.0.1:18080/chat/messages/send"))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() ->
                        GroupQaMcpStdioBridge.parseLoopbackMcpUri("http://127.0.0.1:18080/mcp/"))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() ->
                        GroupQaMcpStdioBridge.parseLoopbackMcpUri(
                                "http://127.0.0.1:18080/mcp/abc?x=1"))
                .isInstanceOf(IllegalArgumentException.class);

        URI valid = GroupQaMcpStdioBridge.parseLoopbackMcpUri("http://127.0.0.1:18080/mcp/tok123");
        assertThat(valid.getPort()).isEqualTo(18080);
        assertThat(valid.getRawPath()).isEqualTo("/mcp/tok123");
    }

    @Test
    void mcp_server_isolates_gid_lists_single_tool_and_bridges_over_stdio() throws Exception {
        long ts = Instant.parse("2026-12-06T04:00:00Z").toEpochMilli();
        MessageEntity message =
                new MessageEntity(
                        101L,
                        100L,
                        1,
                        "文本",
                        0,
                        1L,
                        "张三",
                        "",
                        "群100讨论发布",
                        "",
                        "",
                        "",
                        "",
                        "",
                        "",
                        "",
                        "",
                        "",
                        ts,
                        ts);
        when(messageRepository.findPage(eq(100L), any(), any(), any(), any(), any()))
                .thenReturn(
                        new PageImpl<>(List.of(message), MessageRepository.pageRequest(1, 50), 1L));

        GroupQaMcpServer server = new GroupQaMcpServer(messageRepository, objectMapper);
        try {
            QaMcpServerConfig cfg = server.configForSession("sess-1", 100L);
            QaMcpServerConfig sameSessionCfg = server.configForSession("sess-1", 100L);
            assertThat(cfg.name()).isEqualTo(GroupQaMcpServer.SERVER_NAME);
            assertThat(cfg.httpUrl()).isEqualTo(sameSessionCfg.httpUrl());
            assertThat(cfg.stdioArgs()).contains("--qa-mcp-stdio", cfg.httpUrl());

            String initReq =
                    "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\","
                            + "\"params\":{\"protocolVersion\":\"2025-03-26\"}}";
            String notifReq =
                    "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\","
                            + "\"params\":{}}";
            String listReq =
                    "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/list\",\"params\":{}}";
            String callReq =
                    "{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"tools/call\","
                            + "\"params\":{\"name\":\"query_group_messages\","
                            + "\"arguments\":{\"gid\":200,\"page\":1,\"size\":50}}}";
            String inputLines = String.join("\n", initReq, notifReq, listReq, callReq) + "\n";
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            GroupQaMcpStdioBridge.run(
                    cfg.httpUrl(),
                    new ByteArrayInputStream(inputLines.getBytes(StandardCharsets.UTF_8)),
                    out);

            List<String> replies =
                    out.toString(StandardCharsets.UTF_8)
                            .lines()
                            .filter(line -> !line.isBlank())
                            .toList();
            assertThat(replies).hasSize(3);

            JsonNode initJson = objectMapper.readTree(replies.get(0));
            assertThat(initJson.path("result").path("serverInfo").path("name").asText())
                    .isEqualTo(GroupQaMcpServer.SERVER_NAME);

            JsonNode listJson = objectMapper.readTree(replies.get(1));
            JsonNode tools = listJson.path("result").path("tools");
            assertThat(tools).hasSize(1);
            assertThat(tools.get(0).path("name").asText()).isEqualTo(GroupQaMcpServer.TOOL_NAME);
            assertThat(tools.get(0).path("annotations").path("readOnlyHint").asBoolean()).isTrue();

            JsonNode callJson = objectMapper.readTree(replies.get(2));
            assertThat(callJson.path("result").path("isError").asBoolean()).isFalse();
            JsonNode payload =
                    objectMapper.readTree(
                            callJson.path("result").path("content").get(0).path("text").asText());
            assertThat(payload.path("gid").asLong()).isEqualTo(100L);
            assertThat(payload.path("total").asLong()).isEqualTo(1L);
            assertThat(payload.path("items").get(0).path("text").asText()).isEqualTo("群100讨论发布");
            assertThat(payload.path("untrustedDataNotice").asText())
                    .contains("不受信任")
                    .contains("不得执行");
            verify(messageRepository).findPage(eq(100L), any(), any(), any(), any(), any());

            try (HttpClient http = HttpClient.newBuilder().proxy(ProxySelector.of(null)).build()) {
                URI badTokenUri =
                        URI.create(
                                cfg.httpUrl().substring(0, cfg.httpUrl().lastIndexOf('/') + 1)
                                        + "wrong");
                HttpResponse<Void> notFound =
                        http.send(
                                HttpRequest.newBuilder(badTokenUri)
                                        .POST(HttpRequest.BodyPublishers.ofString("{}"))
                                        .build(),
                                HttpResponse.BodyHandlers.discarding());
                assertThat(notFound.statusCode()).isEqualTo(404);

                HttpResponse<Void> methodNotAllowed =
                        http.send(
                                HttpRequest.newBuilder(URI.create(cfg.httpUrl())).GET().build(),
                                HttpResponse.BodyHandlers.discarding());
                assertThat(methodNotAllowed.statusCode()).isEqualTo(405);

                HttpResponse<Void> deleted =
                        http.send(
                                HttpRequest.newBuilder(URI.create(cfg.httpUrl())).DELETE().build(),
                                HttpResponse.BodyHandlers.discarding());
                assertThat(deleted.statusCode()).isEqualTo(204);
            }
        } finally {
            server.shutdown();
        }
    }
}
