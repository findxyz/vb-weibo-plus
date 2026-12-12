package xyz.fz.weibo.model.request;

import java.util.LinkedHashMap;
import java.util.Map;
import xyz.fz.weibo.client.WeiboConstants;

public record GroupAttitudeRequest(long gid, long mid, String attitude, boolean selected) {

    public Map<String, String> toParams() {
        Map<String, String> params = new LinkedHashMap<>();
        params.put("gid", Long.toString(gid));
        params.put("mid", Long.toString(mid));
        params.put("attitude", attitude);
        params.put("type", selected ? "1" : "2");
        params.put("source", WeiboConstants.SOURCE);
        return params;
    }
}
