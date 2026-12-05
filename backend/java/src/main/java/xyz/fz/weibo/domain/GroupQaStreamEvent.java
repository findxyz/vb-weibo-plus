package xyz.fz.weibo.domain;

public record GroupQaStreamEvent(
        String type,
        String sessionId,
        Long turnId,
        String stage,
        String delta,
        String answer,
        String message) {

    public static GroupQaStreamEvent session(String sessionId, Long turnId) {
        return new GroupQaStreamEvent("session", sessionId, turnId, "thinking", "", "", "");
    }

    public static GroupQaStreamEvent stage(String sessionId, Long turnId, String stage) {
        return new GroupQaStreamEvent("stage", sessionId, turnId, stage, "", "", "");
    }

    public static GroupQaStreamEvent delta(String sessionId, Long turnId, String delta) {
        return new GroupQaStreamEvent("delta", sessionId, turnId, "answering", delta, "", "");
    }

    public static GroupQaStreamEvent done(String sessionId, Long turnId, String answer) {
        return new GroupQaStreamEvent("done", sessionId, turnId, "done", "", answer, "");
    }

    public static GroupQaStreamEvent stopped(
            String sessionId, Long turnId, String answer, String message) {
        return new GroupQaStreamEvent("stopped", sessionId, turnId, "stopped", "", answer, message);
    }

    public static GroupQaStreamEvent error(String sessionId, Long turnId, String message) {
        return new GroupQaStreamEvent("error", sessionId, turnId, "failed", "", "", message);
    }
}
