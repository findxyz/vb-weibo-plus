package xyz.fz.weibo.domain;

public record PostCommentUser(
        long uid, String screenName, String avatar, String profileUrl, boolean verified) {}
