package xyz.fz.weibo.model.response;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.databind.JsonNode;
import java.util.List;

public record GroupMessagesResponse(boolean result, List<Message> messages, long ts) {

    public record Message(
            @JsonAlias("idstr") Long id,
            Long gid,
            int type,
            @JsonProperty("from_uid") Long fromUid,
            @JsonProperty("from_user") Sender fromUser,
            String content,
            @JsonProperty("media_type") int mediaType,
            long time,
            List<String> fids,
            String fid,
            Annotations annotations,
            @JsonProperty("media_orig_url") String mediaOrigUrl,
            @JsonProperty("url_objects") JsonNode urlObjects,
            @JsonProperty("pic_infos") JsonNode picInfos,
            String template,
            @JsonProperty("template_data") JsonNode templateData,
            JsonNode data,
            @JsonProperty("recall_mids") JsonNode recallMids,
            @JsonProperty("recall_by") String recallBy,
            @JsonProperty("attitude_info") AttitudeInfo attitudeInfo) {}

    public record AttitudeInfo(@JsonProperty("attitudes") List<Attitude> attitudes) {}

    public record Attitude(String name, int count, int selected) {}

    public record Sender(
            Long id,
            @JsonProperty("screen_name") String screenName,
            @JsonProperty("avatar_large") String avatarLarge) {}

    public record Annotations(@JsonProperty("video_pic_fid") String videoPicFid) {

        @JsonCreator(mode = JsonCreator.Mode.DELEGATING)
        static Annotations fromJson(JsonNode node) {
            if (node == null || node.isNull()) {
                return null;
            }
            if (node.isObject()) {
                return new Annotations(textValue(node.get("video_pic_fid")));
            }
            if (node.isArray()) {
                for (JsonNode item : node) {
                    if (item != null && item.isObject()) {
                        String fid = textValue(item.get("video_pic_fid"));
                        if (fid != null && !fid.isEmpty()) {
                            return new Annotations(fid);
                        }
                    }
                }
            }
            return null;
        }

        private static String textValue(JsonNode value) {
            return value != null && value.isValueNode() && !value.isNull() ? value.asText() : null;
        }
    }
}
