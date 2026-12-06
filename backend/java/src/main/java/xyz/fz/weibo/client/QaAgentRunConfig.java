package xyz.fz.weibo.client;

public record QaAgentRunConfig(
        String agentId,
        String provider,
        String commandPath,
        String proxy,
        String model,
        String effort,
        int timeoutSeconds) {

    public static QaAgentRunConfig forProbe(
            String provider, String commandPath, String proxy, int timeoutSeconds) {
        return new QaAgentRunConfig("", provider, commandPath, proxy, "", "", timeoutSeconds);
    }
}
