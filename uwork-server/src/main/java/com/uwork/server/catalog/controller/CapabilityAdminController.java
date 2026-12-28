package com.uwork.server.catalog.controller;

import com.uwork.server.catalog.service.ExpertAdminService;
import com.uwork.server.catalog.dto.CapabilityDtos;
import com.uwork.server.catalog.service.CapabilityAdminService;
import com.uwork.server.catalog.service.CapabilityContentService;
import com.uwork.server.catalog.service.PluginUploadService;
import com.uwork.server.catalog.model.CapabilityDO;
import com.uwork.server.catalog.model.CapabilityListRow;
import com.uwork.server.catalog.model.CapabilityVersionDO;
import com.uwork.server.catalog.dto.CapabilityDtos.CapabilityCreateRequest;
import jakarta.validation.Valid;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 能力管理面（/api/v1/admin/capabilities**；§3.17 登记五组端点；operator 鉴权由拦截器收口）。 */
@RestController
@RequestMapping("/api/v1/admin")
public class CapabilityAdminController {

    private final CapabilityAdminService service;
    private final CapabilityAdminService repository;
    private final PluginUploadService pluginUpload;
    private final ObjectMapper mapper;
    private final CapabilityContentService contents;

    public CapabilityAdminController(
            CapabilityAdminService service,
            CapabilityAdminService repository,
            PluginUploadService pluginUpload,
            ObjectMapper mapper,
            CapabilityContentService contents) {
        this.service = service;
        this.repository = repository;
        this.pluginUpload = pluginUpload;
        this.mapper = mapper;
        this.contents = contents;
    }

    @PostMapping("/capabilities")
    Map<String, Object> create(@Valid @RequestBody CapabilityCreateRequest request) {
        CapabilityDO row =
                service.create(request.kind(), request.publisher(), request.display_name(), request.summary());
        return capabilityView(row, false);
    }

    @GetMapping("/capabilities")
    Map<String, Object> list(
            @RequestParam(required = false) String kind,
            @RequestParam(required = false) String status,
            @RequestParam(required = false) String keyword,
            @RequestParam(required = false) String source,
            @RequestParam(required = false) String category,
            @RequestParam(required = false, defaultValue = "latest") String sort,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "20") int size) {
        service.requireStatus(status);
        int capped = Math.min(Math.max(1, size), 100);
        List<CapabilityListRow> rows = repository.listCapabilities(kind, status, keyword, source, category, sort);
        List<Map<String, Object>> items = rows.stream()
                .skip((long) Math.max(0, page) * capped)
                .limit(capped)
                .map(this::listItemView)
                .toList();
        return Map.of("items", items, "page", page, "size", capped, "total", rows.size());
    }

    private Map<String, Object> listItemView(CapabilityListRow row) {
        Map<String, Object> view = capabilityView(row.capability(), true);
        view.put("category_code", row.categoryCode());
        view.put("requires_credential", row.requiresCredential());
        return view;
    }

    @PostMapping(value = "/capabilities/{id}/versions", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    Map<String, Object> uploadVersion(
            @PathVariable("id") String id,
            @RequestParam("version") String version,
            @RequestParam("file") MultipartFile file) {
        CapabilityVersionDO row = service.uploadVersion(id, version, file);
        return versionView(row);
    }

    /** 插件两阶段之一（§3.17）：zip 扫描解析预览＋暂存，不落库。 */
    @PostMapping(value = "/capabilities/plugins/upload", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    Map<String, Object> uploadPlugin(@RequestParam("file") MultipartFile file) {
        return pluginUpload.upload(file);
    }

    /** 插件两阶段之二（§3.17）：消费暂存建能力＋draft 版本。 */
    @PostMapping("/capabilities/plugins/confirm")
    Map<String, Object> confirmPlugin(@RequestBody Map<String, Object> body) {
        return pluginUpload.confirm(new PluginUploadService.ConfirmInput(
                stringValue(body.get("staging_key")),
                stringValue(body.get("publisher")),
                stringValue(body.get("category_code")),
                stringValue(body.get("display_name")),
                stringValue(body.get("summary")),
                // 图标（R4）：未携带＝不改（沿用既有），空串＝清除，非空＝注册表键
                body.containsKey("icon_key") ? stringValue(body.get("icon_key")) : null));
    }

    /** 版本入口内容读（§3.17 C1，D3）：管理面可读任意当前版本；固定入口文件，不接受 path。 */
    @GetMapping("/capabilities/{id}/versions/{v}/content")
    Map<String, Object> versionContent(
            @PathVariable("id") String id, @PathVariable("v") String version) {
        return contents.readAdmin(id, version);
    }

    /** 编辑信息（§3.17 PUT info；D5）：能力级展示字段含 icon_key，身份锚点禁改（服务层强制）。 */
    @PutMapping("/capabilities/{id}/info")
    Map<String, Object> updateInfo(
            @PathVariable("id") String id, @RequestBody Map<String, Object> body) {
        return capabilityView(service.updateInfo(
                id,
                stringValue(body.get("display_name")),
                stringValue(body.get("summary")),
                stringValue(body.get("category_code")),
                body.containsKey("icon_key"),
                stringValue(body.get("icon_key"))), false);
    }

    private static String stringValue(Object value) {
        return value == null ? null : String.valueOf(value);
    }

    @PostMapping("/capabilities/{id}/versions/{v}/publish")
    Map<String, Object> publishVersion(@PathVariable("id") String id, @PathVariable("v") String version) {
        return versionView(service.publish(id, version));
    }

    @PostMapping("/capabilities/{id}/versions/{v}/retire")
    Map<String, Object> retireVersion(@PathVariable("id") String id, @PathVariable("v") String version) {
        return versionView(service.retireVersion(id, version));
    }

    @PostMapping("/capabilities/{id}/retire")
    Map<String, Object> retireCapability(@PathVariable("id") String id) {
        return capabilityView(service.retireCapability(id), true);
    }

    /** 能力删除（§3.17 D3）：纯草稿/已下架物理删；含已发布版本须先下架（409）。 */
    @DeleteMapping("/capabilities/{id}")
    Map<String, Object> deleteCapability(@PathVariable("id") String id) {
        return service.deleteCapability(id);
    }

    private Map<String, Object> capabilityView(CapabilityDO row, boolean withVersions) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("capability_id", row.capabilityId());
        view.put("kind", row.kind());
        view.put("publisher", row.publisher());
        // 声明名与运营展示/覆盖（V38）：名称只读展示 name；summary 回有效值 COALESCE(override, 派生)
        view.put("name", row.name());
        view.put("display_name", row.displayName());
        view.put("summary", row.summaryOverride() != null ? row.summaryOverride() : row.summary());
        view.put("summary_override", row.summaryOverride());
        view.put("status", row.status());
        // 能力级图标键（V15；展示解析优先本列，回退版本 capability_json.icon_key）
        view.put("icon_key", row.iconKey());
        // 能力级来源真源（§3.17「图标与来源」；手工创建为 manual＋空）
        view.put("source_type", row.sourceType());
        view.put("source_external_id", row.sourceExternalId());
        view.put("source_url", row.sourceUrl());
        view.put("source_license", row.sourceLicense());
        view.put("upstream_version", row.upstreamVersion());
        view.put("last_synced_at", row.lastSyncedAt() == null ? null : row.lastSyncedAt().toInstant());
        view.put("created_at", row.createdAt() == null ? null : row.createdAt().toInstant());
        if (withVersions) {
            List<Map<String, Object>> versions = repository.listVersions(row.capabilityId(), false).stream()
                    .map(this::versionView)
                    .toList();
            view.put("versions", versions);
        }
        return view;
    }

    private Map<String, Object> versionView(CapabilityVersionDO row) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("id", row.id());
        view.put("capability_id", row.capabilityId());
        view.put("version", row.version());
        view.put("archive_sha256", row.archiveSha256());
        view.put("archive_url", row.archiveUrl());
        view.put("signature", row.signature());
        view.put("permissions", readTree(row.permissionsJson()));
        // 根清单唯一为 capability.json（§3.17 能力包唯一契约；DB 列 manifest 保留存规范化 JSON）
        view.put("capability_json", readTree(row.manifestJson()));
        view.put("status", row.status());
        view.put("published_at", row.publishedAt() == null ? null : row.publishedAt().toInstant());
        view.put("created_at", row.createdAt() == null ? null : row.createdAt().toInstant());
        return view;
    }

    private JsonNode readTree(String json) {
        try {
            return mapper.readTree(json);
        } catch (Exception e) {
            return mapper.createObjectNode();
        }
    }
}
