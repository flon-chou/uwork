package com.uwork.server.catalog.controller;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.catalog.model.CapabilityDO;
import com.uwork.server.catalog.model.CapabilityListRow;
import com.uwork.server.catalog.service.CapabilityAdminService;
import com.uwork.server.catalog.service.CapabilityCategoryService;
import com.uwork.server.catalog.storage.ArtifactStorage;
import com.uwork.server.common.GlobalExceptionHandler;
import com.uwork.server.common.SessionResolver;
import com.uwork.server.common.TraceIdFilter;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import tools.jackson.databind.ObjectMapper;

/**
 * 消费面分类下发（§3.17，2026-12-25）：市场列表与详情下发 category_code/requires_credential；
 * 分类字典读面只出 published 与 code/label/sort_order，不带管理面字段。
 */
class CapabilityMarketCategoryTest {

    private static final String ID = "skabcdefghij";

    private final CapabilityAdminService admin = mock(CapabilityAdminService.class);
    private MockMvc marketMvc;
    private MockMvc categoryMvc;

    @BeforeEach
    void setUp() {
        marketMvc = MockMvcBuilders.standaloneSetup(new CapabilityMarketController(
                        admin,
                        mock(ArtifactStorage.class),
                        mock(SessionResolver.class),
                        new ObjectMapper(),
                        mock(com.uwork.server.catalog.service.CapabilityContentService.class)))
                .setControllerAdvice(new GlobalExceptionHandler())
                .addFilters(new TraceIdFilter())
                .build();
        categoryMvc = MockMvcBuilders.standaloneSetup(
                        new CapabilityMarketCategoryController(admin))
                .setControllerAdvice(new GlobalExceptionHandler())
                .addFilters(new TraceIdFilter())
                .build();
    }

    private static CapabilityDO capability(String status) {
        return new CapabilityDO(
                ID, "skill", "政务整理组", "公文著录技能", "按著录规则整理扫描件", status,
                "manual", null, null, null, null, null, null, null);
    }

    @Test
    void 市场列表与详情下发分类与需授权标记() throws Exception {
        when(admin.listMarketCapabilities("skill"))
                .thenReturn(List.of(new CapabilityListRow(capability("published"), "product-design", true)));
        when(admin.findMarketCapability(ID))
                .thenReturn(Optional.of(new CapabilityListRow(capability("published"), "product-design", true)));

        marketMvc.perform(get("/api/v1/capabilities").param("kind", "skill"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].category_code").value("product-design"))
                .andExpect(jsonPath("$.items[0].requires_credential").value(true));
        marketMvc.perform(get("/api/v1/capabilities/" + ID))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.category_code").value("product-design"));
    }

    @Test
    void 未发布能力不可见且不泄露分类() throws Exception {
        when(admin.findMarketCapability(ID))
                .thenReturn(Optional.of(new CapabilityListRow(capability("draft"), "product-design", false)));
        marketMvc.perform(get("/api/v1/capabilities/" + ID))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("CAPABILITY_NOT_FOUND"));
    }

    @Test
    void 分类读面只出已发布分类与展示字段() throws Exception {
        when(admin.listPublishedCategories("skill")).thenReturn(List.of(
                new CapabilityCategoryService.CategoryRow(
                        "product-design", "产品设计", null, List.of("skill"), 1, "published", null)));

        var result = categoryMvc.perform(get("/api/v1/capability-categories").param("kind", "skill"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.categories[0].code").value("product-design"))
                .andExpect(jsonPath("$.categories[0].label").value("产品设计"))
                .andExpect(jsonPath("$.categories[0].sort_order").value(1))
                .andReturn();
        String body = result.getResponse().getContentAsString();
        assertEquals(false, body.contains("reference_count"));
        assertEquals(false, body.contains("unpublished"));
    }
}
