package xyz.fz.weibo.service.qa;

import java.io.BufferedReader;
import java.io.BufferedWriter;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.OutputStreamWriter;
import java.net.InetAddress;
import java.net.ProxySelector;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import xyz.fz.weibo.VisibleForTesting;

public final class GroupQaMcpStdioBridge {

    private static final String LOOPBACK_HOST = InetAddress.getLoopbackAddress().getHostAddress();
    private static final String MCP_PATH_PREFIX = "/mcp/";
    private static final Duration CONNECT_TIMEOUT = Duration.ofSeconds(5);
    private static final Duration REQUEST_TIMEOUT = Duration.ofSeconds(30);

    private GroupQaMcpStdioBridge() {}

    public static void run(String endpointUrl) {
        try {
            run(endpointUrl, System.in, System.out);
        } catch (IllegalArgumentException | IOException e) {
            writeErrorLine(System.err, e.getMessage());
        }
    }

    @VisibleForTesting
    static void run(String endpointUrl, InputStream in, OutputStream out) throws IOException {
        URI target = parseLoopbackMcpUri(endpointUrl);
        try (HttpClient client =
                        HttpClient.newBuilder()
                                .proxy(ProxySelector.of(null))
                                .connectTimeout(CONNECT_TIMEOUT)
                                .build();
                BufferedReader reader =
                        new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
                BufferedWriter writer =
                        new BufferedWriter(new OutputStreamWriter(out, StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                String trimmed = line.trim();
                if (trimmed.isEmpty()) {
                    continue;
                }
                String reply = postJson(client, target, trimmed);
                if (reply != null && !reply.isEmpty()) {
                    writer.write(reply);
                    writer.newLine();
                    writer.flush();
                }
            }
        }
    }

    private static void writeErrorLine(OutputStream err, String message) {
        String text = (message == null || message.isBlank() ? "MCP 桥接执行失败。" : message) + "\n";
        try {
            err.write(text.getBytes(StandardCharsets.UTF_8));
            err.flush();
        } catch (IOException ignored) {
            return;
        }
    }

    static URI parseLoopbackMcpUri(String rawUrl) {
        if (rawUrl == null || rawUrl.isBlank()) {
            throw new IllegalArgumentException("MCP 桥接地址不能为空。");
        }
        URI uri;
        try {
            uri = new URI(rawUrl.trim());
        } catch (URISyntaxException e) {
            throw new IllegalArgumentException("MCP 桥接地址格式无效。", e);
        }
        if (!"http".equals(uri.getScheme())
                || !LOOPBACK_HOST.equals(uri.getHost())
                || uri.getPort() <= 0
                || uri.getRawUserInfo() != null
                || uri.getRawQuery() != null
                || uri.getRawFragment() != null) {
            throw new IllegalArgumentException("MCP 桥接仅允许访问本地 127.0.0.1 只读服务。");
        }
        String path = uri.getRawPath();
        if (path == null
                || !path.startsWith(MCP_PATH_PREFIX)
                || path.length() <= MCP_PATH_PREFIX.length()
                || path.indexOf('/', MCP_PATH_PREFIX.length()) >= 0) {
            throw new IllegalArgumentException("MCP 桥接路径无效。");
        }
        return uri;
    }

    private static String postJson(HttpClient client, URI target, String body) throws IOException {
        HttpRequest request =
                HttpRequest.newBuilder(target)
                        .timeout(REQUEST_TIMEOUT)
                        .header("Content-Type", "application/json")
                        .header("Accept", "application/json")
                        .POST(HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8))
                        .build();
        HttpResponse<String> response;
        try {
            response =
                    client.send(
                            request, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IOException("等待本地只读 MCP 服务响应被中断。", e);
        }
        int status = response.statusCode();
        if (status == 202 || status == 204) {
            return null;
        }
        if (status < 200 || status >= 300) {
            throw new IOException("本地只读 MCP 服务返回异常状态码：" + status);
        }
        String text = response.body() == null ? "" : response.body().trim();
        if (text.isEmpty()) {
            return null;
        }
        return text.replace("\r", " ").replace("\n", " ");
    }
}
