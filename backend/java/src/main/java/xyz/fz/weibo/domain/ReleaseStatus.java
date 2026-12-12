package xyz.fz.weibo.domain;

public record ReleaseStatus(
        String currentVersion,
        String latestVersion,
        boolean hasUpdate,
        String releaseUrl,
        String downloadUrl,
        String assetName,
        String publishedAt,
        String notes) {}
