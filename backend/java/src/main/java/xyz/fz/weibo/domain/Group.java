package xyz.fz.weibo.domain;

import java.util.List;

public record Group(
        long gid,
        String name,
        String avatar,
        int memberCount,
        int maxMember,
        long ownerId,
        List<Long> admins,
        String summary,
        int groupType) {}
