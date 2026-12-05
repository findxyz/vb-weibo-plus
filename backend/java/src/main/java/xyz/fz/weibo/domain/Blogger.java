package xyz.fz.weibo.domain;

public record Blogger(
        long uid, String screenName, String avatar, String profileUrl, boolean verified) {}
