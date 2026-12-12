package xyz.fz.weibo.domain;

public record PostLikeState(boolean liked, int count, Integer commentsCount) {

    public PostLikeState(boolean liked, int count) {
        this(liked, count, null);
    }
}
