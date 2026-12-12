package xyz.fz.weibo.controller;

import java.util.Map;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import xyz.fz.weibo.domain.ReleaseStatus;
import xyz.fz.weibo.service.release.ReleaseService;

@RestController
@RequestMapping("/weibo/release")
public class WeiboReleaseController {

    private final ReleaseService releaseService;

    public WeiboReleaseController(ReleaseService releaseService) {
        this.releaseService = releaseService;
    }

    @GetMapping("/current")
    public ResponseEntity<Map<String, String>> current() {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(Map.of("currentVersion", releaseService.currentVersion()));
    }

    @GetMapping("/latest")
    public ResponseEntity<ReleaseStatus> latest(
            @RequestParam(defaultValue = "false") boolean refresh) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(releaseService.queryLatest(refresh));
    }
}
