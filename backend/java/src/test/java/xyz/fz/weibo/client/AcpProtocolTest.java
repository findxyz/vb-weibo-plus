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
    void pick_allow_option_auth_detection_and_rpc_error_formatting_work() throws Exception {
        JsonNode preferred =
                json(
                        """
                        [
                          {"optionId": "deny", "kind": "reject_once"},
                          {"optionId": "allow-1", "kind": "allow_once"}
                        ]
                        """);
        assertThat(AcpProtocol.pickAllowOptionId(preferred)).isEqualTo("allow-1");

        JsonNode fallback = json("[{\"optionId\":\"first\",\"kind\":\"custom\"}]");
        assertThat(AcpProtocol.pickAllowOptionId(fallback)).isEqualTo("first");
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
