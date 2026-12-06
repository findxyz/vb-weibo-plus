package xyz.fz.weibo.controller;

import java.util.List;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import xyz.fz.weibo.domain.GroupQaAgent;
import xyz.fz.weibo.domain.GroupQaAgentOptions;
import xyz.fz.weibo.domain.GroupQaSession;
import xyz.fz.weibo.domain.GroupQaSessionPage;
import xyz.fz.weibo.model.request.GroupQaAgentProbeRequest;
import xyz.fz.weibo.model.request.GroupQaAgentRequest;
import xyz.fz.weibo.model.request.GroupQaAskRequest;
import xyz.fz.weibo.model.request.GroupQaStopRequest;
import xyz.fz.weibo.service.qa.GroupQaAgentService;
import xyz.fz.weibo.service.qa.GroupQaService;

@RestController
@RequestMapping("/chat/qa")
public class GroupQaController {

    private final GroupQaAgentService groupQaAgentService;
    private final GroupQaService groupQaService;

    public GroupQaController(
            GroupQaAgentService groupQaAgentService, GroupQaService groupQaService) {
        this.groupQaAgentService = groupQaAgentService;
        this.groupQaService = groupQaService;
    }

    @GetMapping("/agents")
    public List<GroupQaAgent> listAgents() {
        return groupQaAgentService.listAgents();
    }

    @PostMapping("/agents")
    public GroupQaAgent createAgent(@RequestBody GroupQaAgentRequest request) {
        return groupQaAgentService.createAgent(request);
    }

    @PutMapping("/agents/{id}")
    public GroupQaAgent updateAgent(
            @PathVariable String id, @RequestBody GroupQaAgentRequest request) {
        return groupQaAgentService.updateAgent(id, request);
    }

    @DeleteMapping("/agents/{id}")
    public ResponseEntity<Void> deleteAgent(@PathVariable String id) {
        groupQaAgentService.deleteAgent(id);
        return ResponseEntity.noContent().build();
    }

    @PostMapping("/agents/models")
    public GroupQaAgentOptions probeAgentOptions(@RequestBody GroupQaAgentProbeRequest request) {
        return groupQaAgentService.probeAgentOptions(request);
    }

    @GetMapping("/agents/{id}/models")
    public GroupQaAgentOptions discoverAgentOptions(@PathVariable String id) {
        return groupQaAgentService.discoverAgentOptions(id);
    }

    @GetMapping("/sessions")
    public GroupQaSessionPage listSessions(
            @RequestParam long gid,
            @RequestParam(defaultValue = "recent") String scope,
            @RequestParam(defaultValue = "1") int page,
            @RequestParam(defaultValue = "5") int size) {
        return groupQaService.listSessions(gid, scope, page, size);
    }

    @GetMapping("/sessions/{id}")
    public GroupQaSession getSession(@PathVariable String id, @RequestParam long gid) {
        return groupQaService.getSession(gid, id);
    }

    @PostMapping(value = "/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public SseEmitter stream(@RequestBody GroupQaAskRequest request) {
        GroupQaSseAdapter adapter = new GroupQaSseAdapter(groupQaService.streamTimeoutMillis());
        Runnable cancelHandle =
                groupQaService.ask(
                        request.gid(),
                        request.sessionId(),
                        request.agentId(),
                        request.question(),
                        adapter);
        adapter.bindTimeout(cancelHandle);
        return adapter.emitter();
    }

    @PostMapping("/stop")
    public ResponseEntity<Void> stop(@RequestBody GroupQaStopRequest request) {
        groupQaService.stop(request.gid(), request.sessionId());
        return ResponseEntity.noContent().build();
    }
}
