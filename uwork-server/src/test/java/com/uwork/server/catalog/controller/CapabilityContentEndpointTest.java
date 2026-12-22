package com.uwork.server.catalog.controller;

import static org.hamcrest.Matchers.matchesPattern;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.catalog.storage.ArtifactStorage;
import com.uwork.server.catalog.service.CapabilityAdminService;
import com.uwork.server.catalog.service.CapabilityContentService;
import com.uwork.server.catalog.service.PluginUploadService;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.GlobalExceptionHandler;
import com.uwork.server.common.SessionResolver;
import com.uwork.server.common.TraceContext;
import com.uwork.server.common.TraceIdFilter;
import java.util.LinkedHashMap;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import tools.jackson.databind.ObjectMapper;

/**
 * 内容读端点形态（§3.17 C1/C2）：消费面公开无凭证、管理面路径映射、
 * 未发布/不存在经全局处理器落 RFC 9457 体；多余 path 参数不改变读取目标（D3）。
 */
class CapabilityContentEndpointTest {

    private static final String ID = "skabcdefghij";
    private static final String VERSION = "1.0.0";

    private final CapabilityContentService content = mock(CapabilityContentService.class);
    private MockMvc marketMvc;
    private MockMvc adminMvc;

    @BeforeEach
    void setUp() {
        CapabilityMarketController market = new CapabilityMarketController(
                mock(CapabilityAdminService.class),
                mock(ArtifactStorage.class),
                mock(SessionResolver.class),
                new ObjectMapper(),
                content);
        marketMvc = MockMvcBuilders.standaloneSetup(market)
                .setControllerAdvice(new GlobalExceptionHandler())
                .addFilters(new TraceIdFilter())
                .build();
        CapabilityAdminController admin = new CapabilityAdminController(
                mock(CapabilityAdminService.class),
                mock(CapabilityAdminService.class),
                mock(PluginUploadService.class),
                new ObjectMapper(),
                content);
        adminMvc = MockMvcBuilders.standaloneSetup(admin)
                .setControllerAdvice(new GlobalExceptionHandler())
                .addFilters(new TraceIdFilter())
                .build();
    }

    @Test
    void 消费面公开返回入口文件内容() throws Exception {
        when(content.readPublished(ID, VERSION)).thenReturn(view());

        marketMvc.perform(get("/api/v1/capabilities/" + ID + "/versions/" + VERSION + "/content"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.capability_id").value(ID))
                .andExpect(jsonPath("$.version").value(VERSION))
                .andExpect(jsonPath("$.kind").value("skill"))
                .andExpect(jsonPath("$.entry_file").value("SKILL.md"))
                .andExpect(jsonPath("$.content").value("# 正文"))
                .andExpect(jsonPath("$.size").value(7))
                .andExpect(jsonPath("$.truncated").value(false));
    }

    @Test
    void 管理面返回入口文件内容() throws Exception {
        when(content.readAdmin(ID, VERSION)).thenReturn(view());

        adminMvc.perform(get("/api/v1/admin/capabilities/" + ID + "/versions/" + VERSION + "/content"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.entry_file").value("SKILL.md"));
    }

    @Test
    void 未发布或不存在按RFC9457返回NOT_FOUND() throws Exception {
        when(content.readPublished(ID, VERSION)).thenThrow(new ApiException(
                ApiError.CAPABILITY_NOT_FOUND, HttpStatus.NOT_FOUND, "能力或版本不存在/未发布"));

        MvcResult result = marketMvc.perform(
                        get("/api/v1/capabilities/" + ID + "/versions/" + VERSION + "/content"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.type").value("about:blank"))
                .andExpect(jsonPath("$.title").value("Not Found"))
                .andExpect(jsonPath("$.status").value(404))
                .andExpect(jsonPath("$.code").value(ApiError.CAPABILITY_NOT_FOUND))
                .andExpect(jsonPath("$.trace_id").value(matchesPattern("tr[a-z2-7]{10}")))
                .andReturn();
        String header = result.getResponse().getHeader(TraceContext.HEADER);
        String bodyTraceId = new ObjectMapper()
                .readTree(result.getResponse().getContentAsString())
                .path("trace_id")
                .asText();
        assertEquals(header, bodyTraceId, "响应头与错误体 trace_id 须同源");
    }

    @Test
    void 多余path参数被忽略仍读固定入口() throws Exception {
        when(content.readPublished(ID, VERSION)).thenReturn(view());

        marketMvc.perform(get("/api/v1/capabilities/" + ID + "/versions/" + VERSION + "/content")
                        .param("path", "../secret.txt"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.entry_file").value("SKILL.md"));

        verify(content).readPublished(ID, VERSION);
    }

    private static Map<String, Object> view() {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("capability_id", ID);
        view.put("version", VERSION);
        view.put("kind", "skill");
        view.put("entry_file", "SKILL.md");
        view.put("content", "# 正文");
        view.put("size", 7L);
        view.put("truncated", false);
        return view;
    }
}