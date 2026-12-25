package com.uwork.server.catalog.controller;

import com.uwork.server.catalog.service.CapabilityAdminService;
import com.uwork.server.catalog.service.CapabilityCategoryService;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 消费面分类字典读面（/api/v1/capability-categories；§3.17 登记，2026-12-25）。
 * 仅 published 分类；kind 非空时按 applies_to 覆盖过滤；响应只含 code/label/sort_order，
 * 不下发管理面字段（reference_count、unpublished 一律不出现在消费面）。
 */
@RestController
@RequestMapping("/api/v1/capability-categories")
public class CapabilityMarketCategoryController {

    private final CapabilityAdminService repository;

    public CapabilityMarketCategoryController(CapabilityAdminService repository) {
        this.repository = repository;
    }

    /** 分类读面：kind 为空返回全部 published 分类，否则按 applies_to 过滤；sort_order/code 升序。 */
    @GetMapping
    Map<String, Object> list(@RequestParam(required = false) String kind) {
        List<Map<String, Object>> categories = repository.listPublishedCategories(kind).stream()
                .map(this::view)
                .toList();
        return Map.of("categories", categories);
    }

    private Map<String, Object> view(CapabilityCategoryService.CategoryRow row) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("code", row.code());
        view.put("label", row.label());
        view.put("sort_order", row.sortOrder());
        return view;
    }
}
