package xyz.fz.weibo.client;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

final class AcpProtocol {

    static final String AUTH_REQUIRED_MESSAGE = "智能体 CLI 尚未登录，请先在终端运行一次该 CLI 完成登录授权后重试。";
    static final String READ_ONLY_MCP_SERVER_NAME = "weibo_group_qa";
    static final String READ_ONLY_MCP_TOOL_NAME = "query_group_messages";
    private static final Set<String> DISALLOWED_TOOL_KINDS =
            Set.of("execute", "edit", "delete", "move");
    private static final Set<String> DISALLOWED_INPUT_KEYS =
            Set.of(
                    "gid",
                    "groupid",
                    "command",
                    "commands",
                    "cmd",
                    "script",
                    "code",
                    "shell",
                    "args",
                    "argv",
                    "cwd",
                    "workdir",
                    "workingdirectory",
                    "env",
                    "path",
                    "filepath",
                    "file",
                    "files",
                    "dir",
                    "directory",
                    "content",
                    "contents",
                    "patch",
                    "diff",
                    "url",
                    "uri",
                    "endpoint",
                    "host",
                    "hostname",
                    "headers",
                    "method",
                    "body");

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
        JsonNode locations = toolCall.get("locations");
        if (locations != null && locations.isArray() && !locations.isEmpty()) {
            return false;
        }
        JsonNode rawInput = toolCall.get("rawInput");
        List<String> candidates = extractToolNameCandidates(toolCall);
        for (String name : candidates) {
            if (matchesReadOnlyMcpToolName(name, false) && hasSafeQueryArgs(rawInput)) {
                return true;
            }
        }
        return isAllowedWrappedMcpCall(rawInput);
    }

    static String summarizeToolCallForLog(JsonNode toolCall) {
        if (toolCall == null || !toolCall.isObject()) {
            return "kind = ，toolNames = []，inputKeys = []";
        }
        String kind = toolCall.path("kind").asText("").trim();
        String names = String.join(", ", extractToolNameCandidates(toolCall));
        List<String> keys = new ArrayList<>();
        JsonNode rawInput = toolCall.get("rawInput");
        if (rawInput != null && rawInput.isObject()) {
            Iterator<String> namesIter = rawInput.fieldNames();
            while (namesIter.hasNext()) {
                keys.add(namesIter.next());
            }
        }
        return "kind = "
                + kind
                + "，toolNames = ["
                + names
                + "]，inputKeys = ["
                + String.join(", ", keys)
                + "]";
    }

    private static List<String> extractToolNameCandidates(JsonNode toolCall) {
        List<String> names = new ArrayList<>();
        JsonNode meta = toolCall.get("_meta");
        if (meta != null && meta.isObject()) {
            collectMetaToolNames(meta, 0, names);
        }
        String directName = toolCall.path("name").asText("").trim();
        if (!directName.isEmpty()) {
            names.add(directName);
        }
        if (names.isEmpty()) {
            String title = toolCall.path("title").asText("").trim();
            if (!title.isEmpty()) {
                names.add(title);
            }
        }
        return names;
    }

    private static void collectMetaToolNames(JsonNode node, int depth, List<String> out) {
        for (Map.Entry<String, JsonNode> entry : node.properties()) {
            JsonNode value = entry.getValue();
            if (isToolNameMetaKey(entry.getKey()) && value.isTextual()) {
                String text = value.asText("").trim();
                if (!text.isEmpty()) {
                    out.add(text);
                }
            } else if (depth == 0 && value.isObject()) {
                collectMetaToolNames(value, depth + 1, out);
            }
        }
    }

    private static boolean isToolNameMetaKey(String key) {
        String lower = key == null ? "" : key.trim().toLowerCase(Locale.ROOT);
        return "toolname".equals(lower)
                || "tool_name".equals(lower)
                || lower.endsWith("/toolname")
                || lower.endsWith("/tool_name")
                || lower.endsWith(".toolname")
                || lower.endsWith(".tool_name")
                || lower.endsWith(":toolname")
                || lower.endsWith(":tool_name");
    }

    private static boolean isAllowedWrappedMcpCall(JsonNode rawInput) {
        if (rawInput == null || !rawInput.isObject()) {
            return false;
        }
        boolean hasServerField = false;
        boolean serverMatched = false;
        String singleTarget = null;
        JsonNode multiTargets = null;

        for (Map.Entry<String, JsonNode> entry : rawInput.properties()) {
            JsonNode value = entry.getValue();
            switch (normalizeKey(entry.getKey())) {
                case "server", "servername" -> {
                    hasServerField = true;
                    if (!value.isTextual() || !matchesMcpServerName(value.asText(""))) {
                        return false;
                    }
                    serverMatched = true;
                }
                case "tool", "toolname" -> {
                    if (!value.isTextual()) {
                        return false;
                    }
                    singleTarget = value.asText("");
                }
                case "tools", "toolnames" -> {
                    if (!value.isArray() || value.isEmpty()) {
                        return false;
                    }
                    multiTargets = value;
                }
                case "params", "arguments", "input" -> {
                    if (!hasSafeQueryArgs(value)) {
                        return false;
                    }
                }
                default -> {
                    return false;
                }
            }
        }

        if (singleTarget == null && multiTargets == null) {
            return false;
        }
        boolean requireServer = !(hasServerField && serverMatched);
        if (singleTarget != null && !matchesReadOnlyMcpToolName(singleTarget, requireServer)) {
            return false;
        }
        if (multiTargets != null) {
            for (JsonNode item : multiTargets) {
                if (!item.isTextual()
                        || !matchesReadOnlyMcpToolName(item.asText(""), requireServer)) {
                    return false;
                }
            }
        }
        return true;
    }

    private static boolean hasSafeQueryArgs(JsonNode rawInput) {
        if (rawInput == null || rawInput.isNull()) {
            return true;
        }
        if (!rawInput.isObject()) {
            return false;
        }
        Iterator<String> names = rawInput.fieldNames();
        while (names.hasNext()) {
            if (DISALLOWED_INPUT_KEYS.contains(normalizeKey(names.next()))) {
                return false;
            }
        }
        return true;
    }

    private static String normalizeKey(String key) {
        if (key == null) {
            return "";
        }
        String trimmed = key.trim();
        StringBuilder out = new StringBuilder(trimmed.length());
        for (int i = 0; i < trimmed.length(); i++) {
            char ch = trimmed.charAt(i);
            if (ch != '_' && ch != '-') {
                out.append(Character.toLowerCase(ch));
            }
        }
        return out.toString();
    }

    private static String stripLeadingSeparators(String text) {
        int i = 0;
        while (i < text.length() && !isAsciiAlphaNum(text.charAt(i))) {
            i++;
        }
        return i > 0 ? text.substring(i) : null;
    }

    private static boolean isAsciiAlphaNum(char ch) {
        return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9');
    }

    private static boolean matchesMcpServerName(String raw) {
        if (raw == null) {
            return false;
        }
        String lower = raw.trim().toLowerCase(Locale.ROOT);
        String candidate = lower;
        if (lower.startsWith("mcp")) {
            String rest = stripLeadingSeparators(lower.substring(3));
            if (rest != null) {
                candidate = rest;
            }
        }
        return READ_ONLY_MCP_SERVER_NAME.equals(candidate);
    }

    static boolean matchesReadOnlyMcpToolName(String raw, boolean requireServerQualifier) {
        if (raw == null || raw.isBlank()) {
            return false;
        }
        String lower = raw.trim().toLowerCase(Locale.ROOT);
        String afterMcp = lower;
        if (lower.startsWith("mcp")) {
            String rest = stripLeadingSeparators(lower.substring(3));
            if (rest != null) {
                afterMcp = rest;
            }
        }
        boolean hasServer = false;
        String toolPart = afterMcp;
        if (afterMcp.startsWith(READ_ONLY_MCP_SERVER_NAME)) {
            String rest =
                    stripLeadingSeparators(afterMcp.substring(READ_ONLY_MCP_SERVER_NAME.length()));
            if (rest != null) {
                hasServer = true;
                toolPart = rest;
            }
        }
        if (requireServerQualifier && !hasServer) {
            return false;
        }
        return READ_ONLY_MCP_TOOL_NAME.equals(toolPart)
                || toolPart.startsWith(READ_ONLY_MCP_TOOL_NAME + "(");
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
