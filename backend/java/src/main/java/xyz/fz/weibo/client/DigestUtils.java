package xyz.fz.weibo.client;

import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import xyz.fz.weibo.client.exception.WeiboException;

public final class DigestUtils {

    private static final HexFormat HEX = HexFormat.of();

    private DigestUtils() {}

    public static String md5Hex(byte[] bytes) {
        try {
            MessageDigest digest = MessageDigest.getInstance("MD5");
            return HEX.formatHex(digest.digest(bytes));
        } catch (NoSuchAlgorithmException e) {
            throw new WeiboException("MD5 算法不可用：" + e.getMessage(), e);
        }
    }
}
