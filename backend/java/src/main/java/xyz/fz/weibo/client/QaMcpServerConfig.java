package xyz.fz.weibo.client;

import java.util.List;

public record QaMcpServerConfig(
        String name, String httpUrl, String stdioCommand, List<String> stdioArgs) {

    public QaMcpServerConfig {
        stdioArgs = stdioArgs == null ? List.of() : List.copyOf(stdioArgs);
    }
}
