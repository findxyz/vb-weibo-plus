package xyz.fz.weibo.controller;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import xyz.fz.weibo.domain.GroupQaAgent;
import xyz.fz.weibo.domain.GroupQaAgentOptions;
import xyz.fz.weibo.domain.GroupQaOption;
import xyz.fz.weibo.domain.GroupQaSession;
import xyz.fz.weibo.domain.GroupQaSessionPage;
import xyz.fz.weibo.domain.GroupQaSessionSummary;
import xyz.fz.weibo.domain.GroupQaTurn;
import xyz.fz.weibo.service.GroupQaService;

@WebMvcTest(GroupQaController.class)
class GroupQaControllerTest {

    @Autowired private MockMvc mockMvc;

    @MockitoBean private GroupQaService groupQaService;

    @Test
    void agent_config_crud_endpoints_work() throws Exception {
        GroupQaAgent agent =
                new GroupQaAgent(
                        "a-1",
                        "本地 ACP 主力",
                        "acp",
                        "C:/tools/agent.exe acp",
                        "",
                        "",
                        "medium",
                        1L,
                        2L);
        when(groupQaService.listAgents()).thenReturn(List.of(agent));
        when(groupQaService.createAgent(any())).thenReturn(agent);
        when(groupQaService.updateAgent(eq("a-1"), any())).thenReturn(agent);

        mockMvc.perform(get("/chat/qa/agents"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].id").value("a-1"))
                .andExpect(jsonPath("$[0].effort").value("medium"));

        mockMvc.perform(
                        post("/chat/qa/agents")
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(
                                        """
                                        {"name":"本地 ACP 主力","provider":"acp","commandPath":"C:/tools/agent.exe acp","proxy":"","model":"","effort":"medium"}
                                        """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.name").value("本地 ACP 主力"));

        mockMvc.perform(
                        put("/chat/qa/agents/a-1")
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(
                                        """
                                        {"name":"本地 ACP 主力","provider":"acp","commandPath":"C:/tools/agent.exe acp","proxy":"","model":"","effort":"high"}
                                        """))
                .andExpect(status().isOk());

        GroupQaAgentOptions options =
                new GroupQaAgentOptions(
                        List.of(new GroupQaOption("neon-m", "Gemini 4 Neon (Medium)")),
                        List.of(new GroupQaOption("medium", "Medium")));
        when(groupQaService.discoverAgentOptions("a-1")).thenReturn(options);
        when(groupQaService.probeAgentOptions(any())).thenReturn(options);

        mockMvc.perform(get("/chat/qa/agents/a-1/models"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.models[0].value").value("neon-m"))
                .andExpect(jsonPath("$.efforts[0].value").value("medium"));

        mockMvc.perform(
                        post("/chat/qa/agents/models")
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(
                                        """
                                        {"commandPath":"C:/tools/agent.exe acp","proxy":""}
                                        """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.models[0].value").value("neon-m"));

        mockMvc.perform(delete("/chat/qa/agents/a-1")).andExpect(status().isNoContent());
        verify(groupQaService).deleteAgent("a-1");
    }

    @Test
    void session_list_get_stream_and_stop_work() throws Exception {
        when(groupQaService.listSessions(100L, "history", 1, 5))
                .thenReturn(
                        new GroupQaSessionPage(
                                List.of(
                                        new GroupQaSessionSummary(
                                                "s-1",
                                                100L,
                                                "最近三天发生了啥",
                                                "a-1",
                                                "acp",
                                                "",
                                                "medium",
                                                1L,
                                                2L)),
                                1,
                                5,
                                1L,
                                false));
        when(groupQaService.getSession(100L, "s-1"))
                .thenReturn(
                        new GroupQaSession(
                                "s-1",
                                100L,
                                "最近三天发生了啥",
                                "a-1",
                                "acp",
                                "",
                                "medium",
                                1L,
                                2L,
                                List.of(new GroupQaTurn(1L, "问", "答", "", "medium", "DONE", 1L))));

        mockMvc.perform(get("/chat/qa/sessions").param("gid", "100").param("scope", "history"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].id").value("s-1"))
                .andExpect(jsonPath("$.hasMore").value(false));

        mockMvc.perform(get("/chat/qa/sessions/s-1").param("gid", "100"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.turns[0].answer").value("答"));

        SseEmitter emitter = new SseEmitter();
        emitter.complete();
        when(groupQaService.ask(100L, null, "a-1", "最近三天？")).thenReturn(emitter);

        mockMvc.perform(
                        post("/chat/qa/stream")
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(
                                        "{\"gid\":100,\"agentId\":\"a-1\",\"question\":\"最近三天？\"}"))
                .andExpect(status().isOk());
        verify(groupQaService).ask(100L, null, "a-1", "最近三天？");

        mockMvc.perform(
                        post("/chat/qa/stop")
                                .contentType(MediaType.APPLICATION_JSON)
                                .content("{\"gid\":100,\"sessionId\":\"s-1\"}"))
                .andExpect(status().isNoContent());
        verify(groupQaService).stop(100L, "s-1");
    }
}
