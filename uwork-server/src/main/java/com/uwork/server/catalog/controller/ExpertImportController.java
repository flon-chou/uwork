package com.uwork.server.catalog.controller;

import com.uwork.server.catalog.dao.CapabilityRepository;
import com.uwork.server.catalog.dao.ExpertRepository;
import com.uwork.server.catalog.service.ExpertAdminService;
import com.uwork.server.catalog.service.LegacyDefinitionConverter;
import com.uwork.server.platform.audit.OperatorAuditWriter;
import com.uwork.server.catalog.service.LegacyDefinitionConverter.Converted;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;
import tools.jackson.databind.JsonNode;

/** 旧智能体定义转换导入（§4.9 登记口径；US-PLT-13；operator 鉴权由拦截器收口；全程审计）。 */
@RestController
@RequestMapping("/api/v1/admin/experts")
public class ExpertImportController {

    private final LegacyDefinitionConverter converter;
    private final ExpertAdminService experts;
    private final ExpertRepository expertRepository;
    private final com.uwork.server.catalog.dao.CapabilityRepository capabilities;
    private final OperatorAuditWriter audit;
    private final tools.jackson.databind.ObjectMapper mapper;

    public ExpertImportController(
            LegacyDefinitionConverter converter,
            ExpertAdminService experts,
            ExpertRepository expertRepository,
            com.uwork.server.catalog.dao.CapabilityRepository capabilities,
            OperatorAuditWriter audit,
            tools.jackson.databind.ObjectMapper mapper) {
        this.converter = converter;
        this.experts = experts;
        this.expertRepository = expertRepository;
        this.capabilities = capabilities;
        this.audit = audit;
        this.mapper = mapper;
    }

    /** 上传旧导出 → 解析映射 → 预览（展示摘要＋完整转换定义＋缺件清单；缺件不阻塞导入）。
     * 完整转换定义（definition）供确认导入原样回传——不从摘要回造原文（§4.9 登记口径）。 */
    @PostMapping(value = "/import-preview", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public Map<String, Object> preview(@RequestParam("file") MultipartFile file) throws Exception {
        byte[] content = file == null ? new byte[0] : file.getBytes();
        if (content.length == 0) {
            throw new IllegalArgumentException("导出文件不能为空");
        }
        List<Converted> converted = converter.convert(content);
        Set<String> publishedCapabilityIds = marketPublishedIds();
        List<Map<String, Object>> items = new ArrayList<>();
        for (Converted item : converted) {
            Map<String, Object> view = new LinkedHashMap<>();
            view.put("display_name", item.displayName());
            view.put("summary", item.summary());
            view.put("persona_excerpt",
                    item.persona().length() > 120 ? item.persona().substring(0, 120) + "…" : item.persona());
            List<Map<String, Object>> bindings = new ArrayList<>();
            List<Map<String, Object>> missing = new ArrayList<>();
            for (Map<String, Object> binding : item.bindings()) {
                String capabilityId = String.valueOf(binding.get("capability_id"));
                Map<String, Object> bindingView = new LinkedHashMap<>(binding);
                if (capabilityId == null || "null".equals(capabilityId) || capabilityId.isBlank()) {
                    bindingView.put("missing", true);
                    Map<String, Object> note = new LinkedHashMap<>();
                    note.put("capability_id", capabilityId);
                    note.put("reason", "旧绑定缺标识");
                    missing.add(note);
                } else if (!publishedCapabilityIds.contains(capabilityId)) {
                    bindingView.put("missing", true);
                    Map<String, Object> note = new LinkedHashMap<>();
                    note.put("capability_id", capabilityId);
                    note.put("reason", "引用的 capability_id 不在市场 published 集");
                    missing.add(note);
                } else {
                    bindingView.put("missing", false);
                }
                bindings.add(bindingView);
            }
            view.put("bindings", bindings);
            view.put("missing_bindings", missing);
            view.put("unmapped_sections", item.unmappedSections());
            view.put("team_config", item.teamConfigJson());
            view.put("definition", fullDefinition(item));
            items.add(view);
        }
        audit.write(
                "admin.expert.import-previewed", "expert_import", "preview",
                null, Map.of("items", items.size()));
        return Map.of("items", items);
    }

    /** 完整转换定义：与确认导入请求体的 definition 字段同形，原样回传使用。 */
    private Map<String, Object> fullDefinition(Converted item) throws Exception {
        Map<String, Object> definition = new LinkedHashMap<>();
        definition.put("display_name", item.displayName());
        definition.put("summary", item.summary());
        definition.put("persona", item.persona());
        definition.put("bindings", item.bindings());
        definition.put("permissions", List.of());
        definition.put("authorization_requirements", List.of());
        definition.put("team_config",
                item.teamConfigJson() == null ? null : mapper.readTree(item.teamConfigJson()));
        return definition;
    }

    /** 确认导入：按预览载荷建 draft 专家＋首版定义（复用 T5 版本化发布流）。 */
    @PostMapping("/import")
    public Map<String, Object> importOne(@RequestBody JsonNode body) throws Exception {
        JsonNode definition = body.path("definition");
        Map<String, Object> created = experts.create(
                body.path("kind").asString("expert"),
                body.path("display_name").asString(null) != null
                        ? body.path("display_name").asString()
                        : definition.path("display_name").asString(null),
                definition.path("summary").asString("旧智能体定义导入"),
                "legacy-import",
                null,
                definition.path("persona").asString(null),
                definition.path("bindings"),
                definition.path("permissions"),
                definition.path("authorization_requirements"),
                definition.path("team_config"));
        audit.write(
                "admin.expert.imported", "expert", String.valueOf(created.get("expert_id")),
                null, Map.of("source", "legacy", "display_name", created.get("display_name")));
        return created;
    }

    private Set<String> marketPublishedIds() {
        return capabilities.listCapabilities(null).stream()
                .filter(row -> "published".equals(row.status()))
                .map(row -> row.capabilityId())
                .collect(java.util.stream.Collectors.toSet());
    }
}
