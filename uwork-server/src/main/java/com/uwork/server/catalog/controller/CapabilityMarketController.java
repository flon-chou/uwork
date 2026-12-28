package com.uwork.server.catalog.controller;

import com.uwork.server.catalog.service.ExpertAdminService;
import com.uwork.server.catalog.service.CapabilityAdminService;
import com.uwork.server.catalog.storage.ArtifactMissingException;
import com.uwork.server.catalog.storage.ArtifactStorage;
import com.uwork.server.catalog.service.CapabilityContentService;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.SessionResolver;
import com.uwork.server.catalog.model.CapabilityDO;
import com.uwork.server.catalog.model.CapabilityListRow;
import com.uwork.server.catalog.model.CapabilityVersionDO;
import java.io.InputStream;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.core.io.InputStreamResource;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** 消费面市场接口（/api/v1/capabilities**；§3.17 登记三端点；仅 published 可见，下载登录态）。 */
@RestController
@RequestMapping("/api/v1/capabilities")
public class CapabilityMarketController {

    private static final Logger LOG = LoggerFactory.getLogger(CapabilityMarketController.class);

    private final CapabilityAdminService repository;
    private final ArtifactStorage storage;
    private final SessionResolver sessionAuth;
    private final tools.jackson.databind.ObjectMapper mapper;
    private final CapabilityContentService contents;

    public CapabilityMarketController(
            CapabilityAdminService repository,
            ArtifactStorage storage,
            SessionResolver sessionAuth,
            tools.jackson.databind.ObjectMapper mapper,
            CapabilityContentService contents) {
        this.repository = repository;
        this.storage = storage;
        this.sessionAuth = sessionAuth;
        this.mapper = mapper;
        this.contents = contents;
    }

    /**
     * 市场列表（仅 published 能力＋其 published 版本，元数据分页；2026-12-25 起同源下发分类与需授权标记）。
     */
    @GetMapping
    Map<String, Object> list(
            @RequestParam(required = false) String kind,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "20") int size) {
        int capped = Math.min(Math.max(1, size), 100);
        List<CapabilityListRow> rows = repository.listMarketCapabilities(kind);
        List<Map<String, Object>> items = rows.stream()
                .skip((long) Math.max(0, page) * capped)
                .limit(capped)
                .map(this::detailView)
                .toList();
        return Map.of("items", items, "page", page, "size", capped, "total", rows.size());
    }

    @GetMapping("/{id}")
    Map<String, Object> detail(@PathVariable("id") String id) {
        CapabilityListRow row = repository.findMarketCapability(id)
                .filter(item -> "published".equals(item.capability().status()))
                .orElseThrow(() -> new ApiException(
                        ApiError.CAPABILITY_NOT_FOUND, HttpStatus.NOT_FOUND,
                        "能力不存在或未发布：" + id));
        return detailView(row);
    }

    /** 制品下载（登录态流式返回；响应头含 Content-Length 与 sha256）。 */
    @GetMapping("/{id}/versions/{v}/archive")
    ResponseEntity<InputStreamResource> archive(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("id") String id,
            @PathVariable("v") String version) {
        sessionAuth.resolve(authorization);
        CapabilityDO capability = requirePublished(id);
        CapabilityVersionDO row = repository.findVersion(id, version)
                .filter(v -> "published".equals(v.status()))
                .orElseThrow(() -> new ApiException(
                        ApiError.CAPABILITY_NOT_FOUND, HttpStatus.NOT_FOUND,
                        "能力版本不存在或未发布：" + id + "@" + version));
        String key = row.archiveUrl();
        long length;
        InputStream stream;
        try {
            if (!storage.exists(key)) {
                throw new ArtifactMissingException(key);
            }
            length = storage.size(key);
            stream = storage.open(key);
        } catch (ArtifactMissingException | IllegalArgumentException e) {
            LOG.warn("制品对象缺失：capability={} version={} key={}", id, version, key);
            throw new ApiException(ApiError.CAPABILITY_ARTIFACT_MISSING, HttpStatus.INTERNAL_SERVER_ERROR,
                    "制品文件缺失：" + id + "@" + version);
        }
        return ResponseEntity.ok()
                .header(HttpHeaders.CONTENT_LENGTH, String.valueOf(length))
                .header("X-UWork-Archive-Sha256", row.archiveSha256())
                // 签名随制品一并下发（H-2 云端半边）：内核凭 signature＋archive_sha256 做
                // Ed25519 验签（§3.3.1 verifying 口径），客户端主进程下载编排须原样转交
                .header("X-UWork-Signature", row.signature())
                .contentType(MediaType.parseMediaType("application/zip"))
                .body(new InputStreamResource(stream));
    }

    /** 版本入口内容读（§3.17 C2，D3）：公开、仅 published 能力与版本；固定入口文件，不接受 path。 */
    @GetMapping("/{id}/versions/{v}/content")
    Map<String, Object> versionContent(
            @PathVariable("id") String id, @PathVariable("v") String version) {
        return contents.readPublished(id, version);
    }

    private CapabilityDO requirePublished(String id) {
        return repository.findCapability(id)
                .filter(row -> "published".equals(row.status()))
                .orElseThrow(() -> new ApiException(
                        ApiError.CAPABILITY_NOT_FOUND, HttpStatus.NOT_FOUND, "能力不存在或未发布：" + id));
    }

    /**
     * 消费面能力视图（§3.17）：能力级元数据＋分类单值＋需授权标记＋版本列表。
     */
    private Map<String, Object> detailView(CapabilityListRow row) {
        CapabilityDO capability = row.capability();
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("capability_id", capability.capabilityId());
        view.put("kind", capability.kind());
        view.put("publisher", capability.publisher());
        // 声明名（V38；仅管理面与消费面详情下发，列表卡片仍用 display_name）
        view.put("name", capability.name());
        view.put("display_name", capability.displayName());
        view.put("summary", capability.effectiveSummary());
        // 分类单值（未分类为 null）与需授权标记：消费面分组筛选与授权入口用（2026-12-25）
        view.put("category_code", row.categoryCode());
        view.put("requires_credential", row.requiresCredential());
        // 能力级图标键（V15；消费面同口径下发，展示解析优先本列）
        view.put("icon_key", capability.iconKey());
        // 能力级来源真源（§3.17「图标与来源」；消费面同口径下发）
        view.put("source_type", capability.sourceType());
        view.put("source_external_id", capability.sourceExternalId());
        view.put("source_url", capability.sourceUrl());
        view.put("source_license", capability.sourceLicense());
        view.put("upstream_version", capability.upstreamVersion());
        view.put("last_synced_at",
                capability.lastSyncedAt() == null ? null : capability.lastSyncedAt().toInstant());
        List<Map<String, Object>> versions = repository.listVersions(capability.capabilityId(), true).stream()
                .map(this::versionSummary)
                .toList();
        view.put("versions", versions);
        return view;
    }

    private Map<String, Object> versionSummary(CapabilityVersionDO row) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("version", row.version());
        view.put("archive_sha256", row.archiveSha256());
        // 版本元数据同源下发签名（H-2 云端半边）：与下载响应头一致，供客户端装配验签参数
        view.put("signature", row.signature());
        // 根清单唯一为 capability.json（§3.17 能力包唯一契约；DB 列 manifest 保留存规范化 JSON）
        view.put("capability_json", readTree(row.manifestJson()));
        view.put("published_at", row.publishedAt() == null ? null : row.publishedAt().toInstant());
        return view;
    }

    private tools.jackson.databind.JsonNode readTree(String json) {
        try {
            return mapper.readTree(json);
        } catch (Exception e) {
            return mapper.createObjectNode();
        }
    }
}
