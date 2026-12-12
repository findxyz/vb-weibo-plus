package xyz.fz.weibo.api;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Component;
import xyz.fz.weibo.client.WeiboConstants;
import xyz.fz.weibo.client.WeiboHttpClient;
import xyz.fz.weibo.client.exception.WeiboException;
import xyz.fz.weibo.model.request.GroupAttitudeRequest;
import xyz.fz.weibo.model.request.GroupMessagesRequest;
import xyz.fz.weibo.model.request.GroupSendImageRequest;
import xyz.fz.weibo.model.request.GroupSendMessageRequest;
import xyz.fz.weibo.model.request.GroupSendVideoRequest;
import xyz.fz.weibo.model.response.GroupMessagesResponse;
import xyz.fz.weibo.model.response.GroupSendMessageResponse;

@Component
public class GroupMessagesApi {

    private static final String GROUP_MESSAGES_URL =
            "https://api.weibo.com/webim/groupchat/query_messages.json";
    private static final String SEND_MESSAGE_URL =
            "https://api.weibo.com/webim/groupchat/send_message.json";
    private static final String ATTITUDE_URL =
            "https://api.weibo.com/webim/groupchat/attitude.json";

    private final WeiboHttpClient client;
    private final ObjectMapper objectMapper;

    public GroupMessagesApi(WeiboHttpClient client, ObjectMapper objectMapper) {
        this.client = client;
        this.objectMapper = objectMapper;
    }

    public GroupMessagesResponse messages(GroupMessagesRequest request) {
        ResponseEntity<String> resp =
                client.getForString(
                        GROUP_MESSAGES_URL, request.toParams(), WeiboConstants.HEADERS_WEBIM, true);
        try {
            return objectMapper.readValue(resp.getBody(), GroupMessagesResponse.class);
        } catch (JsonProcessingException e) {
            throw new WeiboException("响应反序列化失败：" + e.getMessage(), e);
        }
    }

    public GroupSendMessageResponse send(GroupSendMessageRequest request) {
        ResponseEntity<String> resp =
                client.postForm(
                        SEND_MESSAGE_URL,
                        request.toParams(),
                        WeiboConstants.HEADERS_WEBIM_SEND,
                        true);
        try {
            return objectMapper.readValue(resp.getBody(), GroupSendMessageResponse.class);
        } catch (JsonProcessingException e) {
            throw new WeiboException("响应反序列化失败：" + e.getMessage(), e);
        }
    }

    public GroupSendMessageResponse sendImage(GroupSendImageRequest request) {
        ResponseEntity<String> resp =
                client.postForm(
                        SEND_MESSAGE_URL,
                        request.toParams(),
                        WeiboConstants.HEADERS_WEBIM_SEND,
                        true);
        try {
            return objectMapper.readValue(resp.getBody(), GroupSendMessageResponse.class);
        } catch (JsonProcessingException e) {
            throw new WeiboException("响应反序列化失败：" + e.getMessage(), e);
        }
    }

    public GroupSendMessageResponse sendVideo(GroupSendVideoRequest request) {
        ResponseEntity<String> resp =
                client.postForm(
                        SEND_MESSAGE_URL,
                        request.toParams(),
                        WeiboConstants.HEADERS_WEBIM_SEND,
                        true);
        try {
            return objectMapper.readValue(resp.getBody(), GroupSendMessageResponse.class);
        } catch (JsonProcessingException e) {
            throw new WeiboException("响应反序列化失败：" + e.getMessage(), e);
        }
    }

    public void setAttitude(GroupAttitudeRequest request) {
        ResponseEntity<String> resp =
                client.postForm(
                        ATTITUDE_URL, request.toParams(), WeiboConstants.HEADERS_WEBIM_SEND, true);
        JsonNode root;
        try {
            root = objectMapper.readTree(resp.getBody());
        } catch (JsonProcessingException e) {
            throw new WeiboException("响应反序列化失败：" + e.getMessage(), e);
        }
        if (root == null || !root.path("result").asBoolean(false)) {
            String upstreamError = root == null ? "" : root.path("error").asText("").trim();
            String fallback = request.selected() ? "表态失败" : "取消表态失败";
            String detail = upstreamError.isEmpty() ? fallback : fallback + "：" + upstreamError;
            throw new WeiboException(detail, -1);
        }
    }
}
