package xyz.fz.weibo;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.scheduling.annotation.EnableAsync;
import org.springframework.scheduling.annotation.EnableScheduling;
import xyz.fz.weibo.service.qa.GroupQaMcpStdioBridge;

@SpringBootApplication
@EnableScheduling
@EnableAsync(proxyTargetClass = true)
public class WeiboApplication {

    public static void main(String[] args) {
        if (args != null && args.length >= 2 && "--qa-mcp-stdio".equals(args[0])) {
            GroupQaMcpStdioBridge.run(args[1]);
            return;
        }
        SpringApplication.run(WeiboApplication.class, args);
    }
}
