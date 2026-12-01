package com.uwork.server.catalog.controller;

import com.uwork.server.catalog.service.CapabilityCategoryService;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotEmpty;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 能力分类字典维护面（/api/v1/admin/capability-categories；§3.17 登记，2026-12-02）。
 * operator 鉴权与写审计口径由 admin 拦截器与审计端口统一收口；成功响应直接返回资源 JSON（ADR-022）。
 */
@RestController
@RequestMapping("/api/v1/admin/capability-categories")
public class CapabilityCategoryController {

    private final CapabilityCategoryService service;

    public CapabilityCategoryController(CapabilityCategoryService service) {
        this.service = service;
    }

    /** 字典读面：仅 published；?appliesTo=plugin|skill|connector 可选过滤（侧栏与选择器消费）。 */
    @GetMapping
    List<Map<String, Object>> list(@RequestParam(required = false) String appliesTo) {
        return service.listPublished(appliesTo).stream().map(this::view).toList();
    }

    /** 维护面读面：全量含 unpublished＋referenceCount（平台运营专属）。 */
    @GetMapping("/manage")
    List<Map<String, Object>> manage() {
        return service.manage().stream().map(this::view).toList();
    }

    @PostMapping
    Map<String, Object> create(@Valid @RequestBody CategoryRequest request) {
        return view(
                service.create(
                        request.code(),
                        request.label(),
                        request.description(),
                        request.applies_to(),
                        request.sort_order()));
    }

    /** 编辑展示元数据：code 以路径为准不可改。 */
    @PutMapping("/{code}")
    Map<String, Object> update(
            @PathVariable("code") String code, @Valid @RequestBody CategoryRequest request) {
        if (request.code() != null && !code.equals(request.code().trim())) {
            throw new ApiException(
                    ApiError.CAPABILITY_CATEGORY_INVALID, HttpStatus.BAD_REQUEST, "code 不可修改");
        }
        return view(
                service.update(
                        code,
                        request.label(),
                        request.description(),
                        request.applies_to(),
                        request.sort_order()));
    }

    /** 逻辑下架（禁硬删；存量持有 code 仍可解名与豁免校验）。 */
    @DeleteMapping("/{code}")
    Map<String, Object> delist(@PathVariable("code") String code) {
        return view(service.delist(code));
    }

    @PostMapping("/{code}/restore")
    Map<String, Object> restore(@PathVariable("code") String code) {
        return view(service.restore(code));
    }

    private Map<String, Object> view(CapabilityCategoryService.CategoryRow row) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("code", row.code());
        view.put("label", row.label());
        view.put("description", row.description());
        view.put("applies_to", row.appliesTo());
        view.put("sort_order", row.sortOrder());
        view.put("status", row.status());
        if (row.referenceCount() != null) {
            view.put("reference_count", row.referenceCount());
        }
        return view;
    }

    /** 新建/编辑请求（code 仅新建必填；编辑以路径为准且不可改）。 */
    public record CategoryRequest(
            String code,
            @NotBlank String label,
            String description,
            @NotEmpty List<String> applies_to,
            Integer sort_order) {}
}