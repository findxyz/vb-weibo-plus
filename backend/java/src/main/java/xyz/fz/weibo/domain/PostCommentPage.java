package xyz.fz.weibo.domain;

import java.util.List;

public record PostCommentPage(
        List<PostCommentView> items, int total, String nextMaxId, boolean hasMore) {}
