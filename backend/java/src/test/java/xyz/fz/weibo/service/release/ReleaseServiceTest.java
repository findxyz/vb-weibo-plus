package xyz.fz.weibo.service.release;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.header;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withStatus;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestTemplate;
import xyz.fz.weibo.config.NoOpResponseErrorHandler;
import xyz.fz.weibo.domain.ReleaseStatus;

class ReleaseServiceTest {

    private static final String LATEST_URL =
            "https://api.github.com/repos/findxyz/vb-weibo-plus/releases/latest";

    private MockRestServiceServer upstream;
    private RestTemplate restTemplate;
    private ObjectMapper mapper;
    private Clock clock;

    @BeforeEach
    void set_up() {
        mapper = new ObjectMapper();
        restTemplate = new RestTemplate();
        restTemplate.setErrorHandler(new NoOpResponseErrorHandler());
        upstream = MockRestServiceServer.bindTo(restTemplate).build();
        clock = Clock.fixed(Instant.parse("2026-12-12T10:00:00Z"), ZoneOffset.UTC);
    }

    @Test
    void compares_release_versions_with_date_and_optional_patch() {
        assertThat(ReleaseService.isNewer("weibo-plus-20261212", "weibo-plus-20261210")).isTrue();
        assertThat(ReleaseService.isNewer("weibo-plus-20261209.02", "weibo-plus-20261209.01"))
                .isTrue();
        assertThat(ReleaseService.isNewer("weibo-plus-20261209.01", "weibo-plus-20261209"))
                .isTrue();
        assertThat(ReleaseService.isNewer("weibo-plus-20261212", "weibo-plus-20261212")).isFalse();
        assertThat(ReleaseService.isNewer("weibo-plus-20261210", "weibo-plus-20261212")).isFalse();
        assertThat(ReleaseService.isNewer("weibo-plus-20261212", "dev")).isFalse();
    }

    @Test
    void detects_update_picks_java_asset_and_caches_until_refresh() {
        upstream.expect(requestTo(LATEST_URL))
                .andExpect(header(HttpHeaders.USER_AGENT, "vb-weibo-plus"))
                .andRespond(
                        withSuccess(
                                """
                                {
                                  "tag_name": "weibo-plus-20261215",
                                  "html_url": "https://github.com/findxyz/vb-weibo-plus/releases/tag/weibo-plus-20261215",
                                  "published_at": "2026-12-15T04:00:00Z",
                                  "body": "### 更新内容\\n\\n- 新增版本检查",
                                  "assets": [
                                    {
                                      "name": "weibo-plus-rust.7z",
                                      "browser_download_url": "https://github.com/findxyz/vb-weibo-plus/releases/download/weibo-plus-20261215/weibo-plus-rust.7z"
                                    },
                                    {
                                      "name": "weibo-plus-java.7z",
                                      "browser_download_url": "https://github.com/findxyz/vb-weibo-plus/releases/download/weibo-plus-20261215/weibo-plus-java.7z"
                                    }
                                  ]
                                }
                                """,
                                MediaType.APPLICATION_JSON));
        ReleaseService service =
                new ReleaseService(restTemplate, mapper, "weibo-plus-20261212", LATEST_URL, clock);

        ReleaseStatus first = service.queryLatest(false);
        ReleaseStatus cached = service.queryLatest(false);

        assertThat(first.hasUpdate()).isTrue();
        assertThat(first.currentVersion()).isEqualTo("weibo-plus-20261212");
        assertThat(first.latestVersion()).isEqualTo("weibo-plus-20261215");
        assertThat(first.assetName()).isEqualTo("weibo-plus-java.7z");
        assertThat(first.downloadUrl()).endsWith("/weibo-plus-java.7z");
        assertThat(cached).isEqualTo(first);
        upstream.verify();
    }

    @Test
    void degrades_silently_when_github_is_unavailable() {
        upstream.expect(requestTo(LATEST_URL))
                .andRespond(withStatus(HttpStatus.INTERNAL_SERVER_ERROR));
        ReleaseService service =
                new ReleaseService(restTemplate, mapper, "weibo-plus-20261212", LATEST_URL, clock);

        ReleaseStatus status = service.queryLatest(false);

        assertThat(status.hasUpdate()).isFalse();
        assertThat(status.latestVersion()).isNull();
        assertThat(status.releaseUrl()).isEqualTo(ReleaseService.DEFAULT_RELEASES_URL);
        upstream.verify();
    }
}
