package xyz.fz.weibo.domain;

import java.util.List;

public record PostCommentView(
        String id,
        String rootId,
        String content,
        String contentRaw,
        long createdAt,
        String region,
        boolean liked,
        int likeCount,
        boolean author,
        boolean likedByAuthor,
        PostCommentUser user,
        List<PostImageView> pics,
        int replyCount,
        List<PostCommentView> replies,
        PostCommentReplyTarget replyTo) {}
