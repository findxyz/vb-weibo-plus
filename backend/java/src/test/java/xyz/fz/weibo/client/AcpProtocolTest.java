package xyz.fz.weibo.client;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

class AcpProtocolTest {

    private final ObjectMapper objectMapper = new ObjectMapper();

    @Test
    void is_load_session_supported_detects_all_capability_variants() throws Exception {
        assertThat(AcpProtocol.isLoadSessionSupported(null)).isFalse();
        assertThat(AcpProtocol.isLoadSessionSupported(json("{\"agentCapabilities\":{}}")))
                .isFalse();
        assertThat(
                        AcpProtocol.isLoadSessionSupported(
                                json("{\"agentCapabilities\":{\"loadSession\":true}}")))
                .isTrue();
        assertThat(
                        AcpProtocol.isLoadSessionSupported(
                                json("{\"agentCapabilities\":{\"load_session\":true}}")))
                .isTrue();
        assertThat(
                        AcpProtocol.isLoadSessionSupported(
                                json(
                                        """
                                        {"agentCapabilities":{"sessionCapabilities":{"load":{}}}}
                                        """)))
                .isTrue();
        assertThat(
                        AcpProtocol.isLoadSessionSupported(
                                json(
                                        """
                                        {"agentCapabilities":{"session_capabilities":{"load":true}}}
                                        """)))
                .isTrue();

        assertThat(AcpProtocol.isHttpMcpSupported(null)).isFalse();
        assertThat(AcpProtocol.isHttpMcpSupported(json("{\"agentCapabilities\":{}}"))).isFalse();
        assertThat(
                        AcpProtocol.isHttpMcpSupported(
                                json(
                                        """
                                        {"agentCapabilities":{"mcpCapabilities":{"http":true}}}
                                        """)))
                .isTrue();
        assertThat(
                        AcpProtocol.isHttpMcpSupported(
                                json(
                                        """
                                        {"agentCapabilities":{"mcp_capabilities":{"http":true}}}
                                        """)))
                .isTrue();
    }

    @Test
    void extract_options_flattens_nested_groups_and_matches_fallback_ids() throws Exception {
        JsonNode configOptions =
                json(
                        """
                        [
                          {
                            "id": "model",
                            "options": [
                              {
                                "group": "Neon",
                                "options": [
                                  {"value": "neon-m", "name": "Gemini Neon (Medium)"},
                                  {"value": "neon-h", "name": "Gemini Neon (High)"}
                                ]
                              }
                            ]
                          },
                          {
                            "id": "reasoning_effort",
                            "options": [
                              {"value": "low", "name": "Low"},
                              {"value": "high", "name": "High"}
                            ]
                          }
                        ]
                        """);

        QaAgentOptions options = AcpProtocol.extractOptions(configOptions, null);

        assertThat(options.models())
                .extracting(QaAgentOption::value)
                .containsExactly("neon-m", "neon-h");
        assertThat(options.efforts())
                .extracting(QaAgentOption::value)
                .containsExactly("low", "high");

        JsonNode modelNode = AcpProtocol.findConfigOption(configOptions, "model");
        assertThat(AcpProtocol.resolveOptionValue(modelNode, "neon-h")).isEqualTo("neon-h");
        assertThat(AcpProtocol.resolveOptionValue(modelNode, "gemini neon (medium)"))
                .isEqualTo("neon-m");
        assertThat(AcpProtocol.resolveOptionValue(modelNode, "unknown")).isNull();
        assertThat(AcpProtocol.formatAvailableValues(modelNode))
                .isEqualTo("Gemini Neon (Medium) / Gemini Neon (High)");
    }

    @Test
    void extract_options_and_resolve_legacy_models_work_without_config_options() throws Exception {
        JsonNode legacyModels =
                json(
                        """
                        {
                          "currentModelId": "m-1",
                          "availableModels": [
                            {"modelId": "m-1", "name": "Legacy One"},
                            {"modelId": "m-2", "name": "Legacy Two"}
                          ]
                        }
                        """);

        QaAgentOptions options = AcpProtocol.extractOptions(null, legacyModels);

        assertThat(options.models()).extracting(QaAgentOption::value).containsExactly("m-1", "m-2");
        assertThat(options.efforts()).isEmpty();
        assertThat(AcpProtocol.resolveLegacyModelId(legacyModels, "legacy two")).isEqualTo("m-2");
        assertThat(AcpProtocol.resolveLegacyModelId(legacyModels, "custom")).isEqualTo("custom");
    }

    @Test
    void extract_text_content_and_fallback_response_handle_all_shapes() throws Exception {
        assertThat(AcpProtocol.extractTextContent(null)).isEmpty();
        assertThat(AcpProtocol.extractTextContent(json("\"plain\""))).isEqualTo("plain");
        assertThat(AcpProtocol.extractTextContent(json("{\"type\":\"text\",\"text\":\"hello\"}")))
                .isEqualTo("hello");
        assertThat(AcpProtocol.extractTextContent(json("{\"type\":\"image\",\"data\":\"abc\"}")))
                .isEmpty();
        assertThat(
                        AcpProtocol.extractTextContent(
                                json(
                                        """
                                        [{"type":"text","text":"A"},{"type":"image"},"B"]
                                        """)))
                .isEqualTo("AB");

        assertThat(
                        AcpProtocol.extractFallbackResponse(
                                json(
                                        """
                                        {"content":{"type":"text","text":"from-content"}}
                                        """)))
                .isEqualTo("from-content");
        assertThat(AcpProtocol.extractFallbackResponse(json("{\"response\":\"from-response\"}")))
                .isEqualTo("from-response");
    }

    @Test
    void permission_policy_allows_only_read_only_mcp_tool_and_rejects_everything_else()
            throws Exception {
        assertThat(
                        AcpProtocol.isAllowedReadOnlyMcpToolCall(
                                json(
                                        """
                                        {
                                          "kind": "read",
                                          "title": "mcp__weibo_group_qa__query_group_messages",
                                          "rawInput": {"start": "2026-12-01 00:00:00", "page": 1, "size": 50}
                                        }
                                        """)))
                .isTrue();
        assertThat(
                        AcpProtocol.isAllowedReadOnlyMcpToolCall(
                                json(
                                        """
                                        {
                                          "kind": "other",
                                          "title": "weibo_group_qa/query_group_messages(keyword=发布)"
                                        }
                                        """)))
                .isTrue();
        assertThat(
                        AcpProtocol.isAllowedReadOnlyMcpToolCall(
                                json(
                                        """
                                        {
                                          "_meta": {"claudeCode": {"toolName": "weibo_group_qa:query_group_messages"}},
                                          "rawInput": {"senderName": "张三"}
                                        }
                                        """)))
                .isTrue();
        assertThat(
                        AcpProtocol.isAllowedReadOnlyMcpToolCall(
                                json(
                                        """
                                        {
                                          "name": "mcp_weibo_group_qa_query_group_messages",
                                          "title": "Run mcp_weibo_group_qa_query_group_messages",
                                          "kind": "other",
                                          "rawInput": {
                                            "page": 1,
                                            "size": 50,
                                            "toolSummary": "Query recent group messages"
                                          }
                                        }
                                        """)))
                .isTrue();
        assertThat(
                        AcpProtocol.isAllowedReadOnlyMcpToolCall(
                                json(
                                        """
                                        {
                                          "_meta": {"codebuddy.ai/toolName": "DeferExecuteTool"},
                                          "rawInput": {
                                            "toolName": "mcp__weibo_group_qa__query_group_messages",
                                            "params": {"start": "2026-12-20 00:00:00", "page": 1}
                                          }
                                        }
                                        """)))
                .isTrue();
        assertThat(
                        AcpProtocol.isAllowedReadOnlyMcpToolCall(
                                json(
                                        """
                                        {
                                          "_meta": {"codebuddy.ai/toolName": "ToolSearch"},
                                          "rawInput": {
                                            "tool_names": ["mcp__weibo_group_qa__query_group_messages"]
                                          }
                                        }
                                        """)))
                .isTrue();
        assertThat(
                        AcpProtocol.isAllowedReadOnlyMcpToolCall(
                                json(
                                        """
                                        {
                                          "_meta": {"codebuddy.ai/toolName": "DeferExecuteTool"},
                                          "rawInput": {
                                            "toolName": "Bash",
                                            "params": {"command": "whoami"}
                                          }
                                        }
                                        """)))
                .isFalse();
        assertThat(
                        AcpProtocol.isAllowedReadOnlyMcpToolCall(
                                json(
                                        """
                                        {
                                          "_meta": {"codebuddy.ai/toolName": "DeferExecuteTool"},
                                          "rawInput": {
                                            "toolName": "mcp__weibo_group_qa__query_group_messages",
                                            "params": {"gid": 200}
                                          }
                                        }
                                        """)))
                .isFalse();

        assertThat(
                        AcpProtocol.isAllowedReadOnlyMcpToolCall(
                                json(
                                        """
                                        {
                                          "kind": "execute",
                                          "title": "query_group_messages",
                                          "rawInput": {"command": "whoami"}
                                        }
                                        """)))
                .isFalse();
        assertThat(
                        AcpProtocol.isAllowedReadOnlyMcpToolCall(
                                json(
                                        """
                                        {
                                          "kind": "read",
                                          "title": "bash -c echo query_group_messages"
                                        }
                                        """)))
                .isFalse();
        assertThat(
                        AcpProtocol.isAllowedReadOnlyMcpToolCall(
                                json(
                                        """
                                        {
                                          "kind": "read",
                                          "title": "query_group_messages",
                                          "rawInput": {"gid": 200}
                                        }
                                        """)))
                .isFalse();
        assertThat(
                        AcpProtocol.isAllowedReadOnlyMcpToolCall(
                                json(
                                        """
                                        {
                                          "_meta": {"future-vendor/tool_name": "mcp/weibo_group_qa/query_group_messages"},
                                          "rawInput": {"page": 1, "reasoning": "check messages"}
                                        }
                                        """)))
                .isTrue();
        assertThat(
                        AcpProtocol.isAllowedReadOnlyMcpToolCall(
                                json(
                                        """
                                        {
                                          "name": "call_mcp_tool",
                                          "rawInput": {
                                            "serverName": "weibo_group_qa",
                                            "toolName": "query_group_messages",
                                            "arguments": {"page": 1, "size": 20}
                                          }
                                        }
                                        """)))
                .isTrue();
        assertThat(
                        AcpProtocol.isAllowedReadOnlyMcpToolCall(
                                json(
                                        """
                                        {
                                          "name": "call_mcp_tool",
                                          "rawInput": {
                                            "serverName": "other_server",
                                            "toolName": "query_group_messages"
                                          }
                                        }
                                        """)))
                .isFalse();
        assertThat(
                        AcpProtocol.isAllowedReadOnlyMcpToolCall(
                                json(
                                        """
                                        {
                                          "name": "wrapper",
                                          "rawInput": {"toolName": "query_group_messages"}
                                        }
                                        """)))
                .isFalse();
        assertThat(
                        AcpProtocol.isAllowedReadOnlyMcpToolCall(
                                json(
                                        """
                                        {
                                          "kind": "read",
                                          "title": "mcp__weibo_group_qa__query_group_messages",
                                          "locations": [{"path": "cookie.txt"}]
                                        }
                                        """)))
                .isFalse();
        assertThat(
                        AcpProtocol.isAllowedReadOnlyMcpToolCall(
                                json(
                                        """
                                        {
                                          "kind": "edit",
                                          "title": "write_file"
                                        }
                                        """)))
                .isFalse();

        JsonNode mixedOptions =
                json(
                        """
                        [
                          {"optionId": "deny-always", "kind": "reject_always"},
                          {"optionId": "deny-once", "kind": "reject_once"},
                          {"optionId": "allow-always", "kind": "allow_always"},
                          {"optionId": "allow-once", "kind": "allow_once"}
                        ]
                        """);
        assertThat(AcpProtocol.pickAllowOptionId(mixedOptions)).isEqualTo("allow-once");
        assertThat(AcpProtocol.pickRejectOptionId(mixedOptions)).isEqualTo("deny-once");

        JsonNode unknownOnly = json("[{\"optionId\":\"first\",\"kind\":\"custom\"}]");
        assertThat(AcpProtocol.pickAllowOptionId(unknownOnly)).isNull();
        assertThat(AcpProtocol.pickRejectOptionId(unknownOnly)).isNull();
        assertThat(AcpProtocol.pickAllowOptionId(json("{}"))).isNull();

        assertThat(AcpProtocol.isAuthErrorMessage("Authentication required for CLI")).isTrue();
        assertThat(AcpProtocol.isAuthErrorMessage("Please sign in first")).isTrue();
        assertThat(AcpProtocol.isAuthErrorMessage("User not authenticated")).isTrue();
        assertThat(AcpProtocol.isAuthErrorMessage(AcpProtocol.AUTH_REQUIRED_MESSAGE)).isTrue();
        assertThat(AcpProtocol.isAuthErrorMessage("syntax error")).isFalse();

        assertThat(AcpProtocol.formatRpcError(json("{\"message\":\"boom\",\"data\":\"detail\"}")))
                .isEqualTo("boom detail");
        assertThat(AcpProtocol.formatRpcError(json("{\"message\":\"boom\",\"data\":{\"k\":1}}")))
                .isEqualTo("boom {\"k\":1}");
        assertThat(AcpProtocol.formatRpcError(json("{\"message\":\"boom\"}"))).isEqualTo("boom");
    }

    private JsonNode json(String raw) throws Exception {
        return objectMapper.readTree(raw);
    }
}
