package xyz.fz.weibo.client;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Set;

final class AcpProtocol {

    static final String AUTH_REQUIRED_MESSAGE = "智能体 CLI 尚未登录，请先在终端运行一次该 CLI 完成登录授权后重试。";
    static final String READ_ONLY_MCP_TOOL_NAME = "query_group_messages";
    private static final Set<String> DISALLOWED_TOOL_KINDS =
            Set.of("execute", "edit", "delete", "move");
    private static final Set<String> ALLOWED_MCP_INPUT_KEYS =
            Set.of("start", "end", "senderName", "keyword", "page", "size", "toolSummary");
    private static final Set<String> ALLOWED_DEFERRED_EXEC_KEYS =
            Set.of("toolName", "params", "arguments", "input");
    private static final Set<String> ALLOWED_TOOL_SEARCH_KEYS = Set.of("tool_names", "toolNames");
    private static final List<String> ALLOWED_MCP_TOOL_PREFIXES =
            List.of(
                    "mcp__weibo_group_qa__",
                    "mcp_weibo_group_qa_",
                    "weibo_group_qa__",
                    "weibo_group_qa_",
                    "weibo_group_qa/",
                    "weibo_group_qa:",
                    "weibo_group_qa.");

    private AcpProtocol() {}

    static boolean isLoadSessionSupported(JsonNode initResult) {
        if (initResult == null || initResult.isMissingNode() || initResult.isNull()) {
            return false;
        }
        JsonNode agentCaps = initResult.path("agentCapabilities");
        return agentCaps.path("loadSession").asBoolean(false)
                || agentCaps.path("load_session").asBoolean(false)
                || agentCaps.path("sessionCapabilities").has("load")
                || agentCaps.path("session_capabilities").has("load");
    }

    static boolean isHttpMcpSupported(JsonNode initResult) {
        if (initResult == null || initResult.isMissingNode() || initResult.isNull()) {
            return false;
        }
        JsonNode agentCaps = initResult.path("agentCapabilities");
        return agentCaps.path("mcpCapabilities").path("http").asBoolean(false)
                || agentCaps.path("mcp_capabilities").path("http").asBoolean(false);
    }

    static QaAgentOptions extractOptions(JsonNode configOptions, JsonNode legacyModels) {
        List<QaAgentOption> models = new ArrayList<>();
        List<QaAgentOption> efforts = new ArrayList<>();

        JsonNode modelOption = findConfigOption(configOptions, "model");
        if (modelOption != null) {
            collectSelectOptions(modelOption.path("options"), models);
        } else if (legacyModels != null && legacyModels.path("availableModels").isArray()) {
            for (JsonNode item : legacyModels.path("availableModels")) {
                String id = item.path("modelId").asText("");
                String name = item.path("name").asText(id);
                if (!id.isBlank()) {
                    models.add(new QaAgentOption(id, name));
                }
            }
        }

        JsonNode effortOption = findConfigOption(configOptions, "thought_level");
        if (effortOption != null) {
            collectSelectOptions(effortOption.path("options"), efforts);
        }
        return new QaAgentOptions(models, efforts);
    }

    static JsonNode findConfigOption(JsonNode configOptions, String category) {
        if (configOptions == null || !configOptions.isArray()) {
            return null;
        }
        for (JsonNode item : configOptions) {
            if (category.equals(item.path("category").asText(""))) {
                return item;
            }
        }
        for (JsonNode item : configOptions) {
            String id = item.path("id").asText("").toLowerCase(Locale.ROOT);
            if ("model".equals(category) && "model".equals(id)) {
                return item;
            }
            if ("thought_level".equals(category)
                    && ("effort".equals(id)
                            || "thought_level".equals(id)
                            || "reasoning_effort".equals(id))) {
                return item;
            }
        }
        return null;
    }

    static String resolveOptionValue(JsonNode optionNode, String desired) {
        List<QaAgentOption> options = new ArrayList<>();
        collectSelectOptions(optionNode.path("options"), options);
        for (QaAgentOption option : options) {
            if (option.value().equals(desired)) {
                return option.value();
            }
        }
        for (QaAgentOption option : options) {
            if (option.value().equalsIgnoreCase(desired)
                    || option.name().equalsIgnoreCase(desired)) {
                return option.value();
            }
        }
        return null;
    }

    static String resolveLegacyModelId(JsonNode legacyModels, String desired) {
        JsonNode available = legacyModels.path("availableModels");
        if (!available.isArray()) {
            return desired;
        }
        for (JsonNode item : available) {
            String id = item.path("modelId").asText("");
            String name = item.path("name").asText("");
            if (id.equalsIgnoreCase(desired) || name.equalsIgnoreCase(desired)) {
                return id;
            }
        }
        return desired;
    }

    static String formatAvailableValues(JsonNode optionNode) {
        List<QaAgentOption> options = new ArrayList<>();
        collectSelectOptions(optionNode.path("options"), options);
        List<String> names = new ArrayList<>();
        for (QaAgentOption option : options) {
            names.add(option.name());
        }
        return String.join(" / ", names);
    }

    static String extractTextContent(JsonNode content) {
        if (content == null || content.isMissingNode() || content.isNull()) {
            return "";
        }
        if (content.isTextual()) {
            return content.asText("");
        }
        if (content.isObject()) {
            if ("text".equals(content.path("type").asText("text"))) {
                return content.path("text").asText("");
            }
            return "";
        }
        if (content.isArray()) {
            StringBuilder sb = new StringBuilder();
            for (JsonNode block : content) {
                sb.append(extractTextContent(block));
            }
            return sb.toString();
        }
        return "";
    }

    static String extractFallbackResponse(JsonNode result) {
        if (result == null || result.isMissingNode() || result.isNull()) {
            return "";
        }
        String text = extractTextContent(result.path("content"));
        if (!text.isBlank()) {
            return text;
        }
        return result.path("response").asText("");
    }

    static boolean isAllowedReadOnlyMcpToolCall(JsonNode toolCall) {
        if (toolCall == null || !toolCall.isObject()) {
            return false;
        }
        String kind = toolCall.path("kind").asText("").trim().toLowerCase(Locale.ROOT);
        if (DISALLOWED_TOOL_KINDS.contains(kind)) {
            return false;
        }
        String candidate =
                firstNonBlank(
                        toolCall.path("_meta").path("claudeCode").path("toolName").asText(""),
                        toolCall.path("_meta").path("toolName").asText(""),
                        toolCall.path("_meta").path("codebuddy.ai/toolName").asText(""),
                        toolCall.path("name").asText(""),
                        toolCall.path("title").asText(""));
        String normalized = candidate.trim().toLowerCase(Locale.ROOT);
        if ("deferexecutetool".equals(normalized)) {
            return isAllowedDeferredMcpExecution(toolCall.get("rawInput"));
        }
        if ("toolsearch".equals(normalized)) {
            return isAllowedMcpToolSearch(toolCall.get("rawInput"));
        }
        return matchesReadOnlyMcpToolName(candidate)
                && hasOnlyAllowedQueryInputKeys(toolCall.get("rawInput"));
    }

    private static boolean isAllowedDeferredMcpExecution(JsonNode rawInput) {
        if (rawInput == null || !rawInput.isObject()) {
            return false;
        }
        Iterator<String> names = rawInput.fieldNames();
        while (names.hasNext()) {
            if (!ALLOWED_DEFERRED_EXEC_KEYS.contains(names.next())) {
                return false;
            }
        }
        JsonNode targetName = rawInput.get("toolName");
        if (targetName == null || !targetName.isTextual()) {
            return false;
        }
        if (!matchesReadOnlyMcpToolName(targetName.asText(""))) {
            return false;
        }
        return hasOnlyAllowedQueryInputKeys(rawInput.get("params"))
                && hasOnlyAllowedQueryInputKeys(rawInput.get("arguments"))
                && hasOnlyAllowedQueryInputKeys(rawInput.get("input"));
    }

    private static boolean isAllowedMcpToolSearch(JsonNode rawInput) {
        if (rawInput == null || !rawInput.isObject()) {
            return false;
        }
        Iterator<String> names = rawInput.fieldNames();
        while (names.hasNext()) {
            if (!ALLOWED_TOOL_SEARCH_KEYS.contains(names.next())) {
                return false;
            }
        }
        JsonNode toolNames =
                rawInput.has("tool_names") ? rawInput.get("tool_names") : rawInput.get("toolNames");
        if (toolNames == null || !toolNames.isArray() || toolNames.isEmpty()) {
            return false;
        }
        for (JsonNode item : toolNames) {
            if (!item.isTextual() || !matchesReadOnlyMcpToolName(item.asText(""))) {
                return false;
            }
        }
        return true;
    }

    private static boolean hasOnlyAllowedQueryInputKeys(JsonNode rawInput) {
        if (rawInput == null || rawInput.isNull()) {
            return true;
        }
        if (!rawInput.isObject()) {
            return false;
        }
        Iterator<String> names = rawInput.fieldNames();
        while (names.hasNext()) {
            if (!ALLOWED_MCP_INPUT_KEYS.contains(names.next())) {
                return false;
            }
        }
        return true;
    }

    static boolean matchesReadOnlyMcpToolName(String raw) {
        if (raw == null || raw.isBlank()) {
            return false;
        }
        String normalized = raw.trim().toLowerCase(Locale.ROOT);
        for (String prefix : ALLOWED_MCP_TOOL_PREFIXES) {
            if (normalized.startsWith(prefix)) {
                normalized = normalized.substring(prefix.length()).stripLeading();
                break;
            }
        }
        if (READ_ONLY_MCP_TOOL_NAME.equals(normalized)) {
            return true;
        }
        return normalized.startsWith(READ_ONLY_MCP_TOOL_NAME + "(");
    }

    static String pickAllowOptionId(JsonNode options) {
        if (options == null || !options.isArray()) {
            return null;
        }
        String alwaysId = null;
        for (JsonNode option : options) {
            String id = option.path("optionId").asText("");
            if (id.isBlank()) {
                continue;
            }
            String kind = option.path("kind").asText("");
            if ("allow_once".equals(kind)) {
                return id;
            }
            if ("allow_always".equals(kind) && alwaysId == null) {
                alwaysId = id;
            }
        }
        return alwaysId;
    }

    static String pickRejectOptionId(JsonNode options) {
        if (options == null || !options.isArray()) {
            return null;
        }
        String alwaysId = null;
        for (JsonNode option : options) {
            String id = option.path("optionId").asText("");
            if (id.isBlank()) {
                continue;
            }
            String kind = option.path("kind").asText("");
            if ("reject_once".equals(kind)) {
                return id;
            }
            if ("reject_always".equals(kind) && alwaysId == null) {
                alwaysId = id;
            }
        }
        return alwaysId;
    }

    private static String firstNonBlank(String... values) {
        for (String value : values) {
            if (value != null && !value.isBlank()) {
                return value;
            }
        }
        return "";
    }

    static boolean isAuthErrorMessage(String message) {
        if (message == null || message.isBlank()) {
            return false;
        }
        if (message.contains("尚未登录")) {
            return true;
        }
        String lower = message.toLowerCase(Locale.ROOT);
        return lower.contains("authentication required")
                || lower.contains("please sign in")
                || lower.contains("not authenticated");
    }

    static String formatRpcError(JsonNode errorNode) {
        String errMsg = errorNode.path("message").asText("");
        JsonNode data = errorNode.path("data");
        if (data.isMissingNode() || data.isNull()) {
            return errMsg;
        }
        return errMsg + " " + (data.isTextual() ? data.asText() : data.toString());
    }

    static String truncate(String text, int maxChars) {
        String trimmed = text == null ? "" : text.trim();
        if (trimmed.length() <= maxChars) {
            return trimmed;
        }
        return trimmed.substring(0, maxChars);
    }

    private static void collectSelectOptions(JsonNode optionsNode, List<QaAgentOption> out) {
        if (optionsNode == null || !optionsNode.isArray()) {
            return;
        }
        for (JsonNode item : optionsNode) {
            if (item.has("options") && item.path("options").isArray()) {
                collectSelectOptions(item.path("options"), out);
            } else {
                String value = item.path("value").asText("");
                String name = item.path("name").asText(value);
                if (!value.isBlank()) {
                    out.add(new QaAgentOption(value, name));
                }
            }
        }
    }
}
