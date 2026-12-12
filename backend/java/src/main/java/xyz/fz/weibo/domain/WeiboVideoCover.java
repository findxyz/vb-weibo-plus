package xyz.fz.weibo.domain;

public record WeiboVideoCover(MediaBinary image, String pageUrl, int duration) {

    public WeiboVideoCover(MediaBinary image, String pageUrl) {
        this(image, pageUrl, 0);
    }
}
