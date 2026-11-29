package com.uwork.server.catalog.controller;

import com.uwork.server.catalog.service.ExpertAdminService;
import com.uwork.server.catalog.service.CapabilityAdminService;
import com.uwork.server.catalog.service.DetailRateLimiter;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.SessionResolver;
import com.uwork.server.common.SessionPrincipal;
import com.uwork.server.catalog.model.ExpertDO;
import com.uwork.server.catalog.model.ExpertVersionDO;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 专家消费面五接口（§4.9 原文为准）：列表（鉴权可选）/schema（可缓存带版本）/detail（必须鉴权＋
 * no-store＋频控＋If-None-Match→304，ETag=definition_hash）/bindings（去重规范清单）/version-check（批量轻校验）。
 * 响应字段白名单＝A 级禁止下发（内部成本/未发布计价规则/密钥/评估集不出现）；人设正文仅经鉴权 detail 内存态下发（ADR-014）。
 * 未发布/退役→EXPERT_NOT_FOUND；EXPERT_NOT_PURCHASEABLE 按 Q-11 裁定为契约位、本阶段不实现判定。
 */
@RestController
@RequestMapping("/api/v1/experts")
public class ExpertController {

    private final ExpertAdminService experts;
    private final SessionResolver sessionAuth;
    private final DetailRateLimiter rateLimiter;
    private final ObjectMapper mapper;

    public ExpertController(
            ExpertAdminService experts,
            SessionResolver sessionAuth,
            DetailRateLimiter rateLimiter,
            ObjectMapper mapper) {
        this.experts = experts;
        this.sessionAuth = sessionAuth;
        this.rateLimiter = rateLimiter;
        this.mapper = mapper;
    }

    /** ① 市场列表（元数据分页，鉴权可选；不含人设与运营元数据）。 */
    @GetMapping
    Map<String, Object> list(
            @RequestParam(required = false) String kind,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "20") int size) {
        int capped = Math.min(Math.max(1, size), 100);
        List<ExpertDO> rows = experts.listExperts(kind, true);
        List<Map<String, Object>> items = rows.stream()
                .skip((long) Math.max(0, page) * capped)
                .limit(capped)
                .map(this::marketView)
                .toList();
        return Map.of("items", items, "page", page, "size", capped, "total", rows.size());
    }

    /** ② 基本 schema（可缓存，带 definition_version；无人设）。 */
    @GetMapping("/{id}/schema")
    ResponseEntity<Map<String, Object>> schema(@PathVariable("id") String id) {
        ExpertDO expert = requirePublished(id);
        ExpertVersionDO version = experts.findLatestPublished(id).orElseThrow(this::notFound);
        return ResponseEntity.ok()
                .header(HttpHeaders.CACHE_CONTROL, "public, max-age=300")
                .body(schemaView(expert, version));
    }

    /** ③ detail：必须鉴权＋no-store＋频控＋If-None-Match→304（ETag=definition_hash）。 */
    @GetMapping("/{id}/detail")
    ResponseEntity<Map<String, Object>> detail(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @RequestHeader(value = "If-None-Match", required = false) String ifNoneMatch,
            @PathVariable("id") String id) {
        SessionPrincipal principal = sessionAuth.resolve(authorization);
        rateLimiter.check(principal.accountId());
        ExpertDO expert = requirePublished(id);
        ExpertVersionDO version = experts.findLatestPublished(id).orElseThrow(this::notFound);
        String etag = '"' + version.definitionHash() + '"';
        if (ifNoneMatch != null && ifNoneMatch.contains(version.definitionHash())) {
            return ResponseEntity.status(HttpStatus.NOT_MODIFIED)
                    .header(HttpHeaders.ETAG, etag)
                    .header(HttpHeaders.CACHE_CONTROL, "no-store")
                    .build();
        }
        Map<String, Object> body = schemaView(expert, version);
        // 人设正文与完整团队配置仅经鉴权 detail 内存态下发（ADR-014；T04 F11 同一资产边界）
        body.put("persona", version.persona());
        body.put("team_config", teamFull(version.teamConfigJson()));
        return ResponseEntity.ok()
                .header(HttpHeaders.ETAG, etag)
                .header(HttpHeaders.CACHE_CONTROL, "no-store")
                .body(body);
    }

    /** ④ 规范化绑定清单（已去重，含兼容区间）。 */
    @GetMapping("/{id}/bindings")
    Map<String, Object> bindings(@PathVariable("id") String id) {
        requirePublished(id);
        ExpertVersionDO version = experts.findLatestPublished(id).orElseThrow(this::notFound);
        List<Map<String, Object>> normalized = new ArrayList<>();
        Set<String> seen = new LinkedHashSet<>();
        try {
            JsonNode list = mapper.readTree(version.bindingsJson());
            if (list.isArray()) {
                list.forEach(item -> {
                    String key = item.path("capability_id").asString("")
                            + "|" + item.path("kind").asString("");
                    if (!key.equals("|") && seen.add(key)) {
                        Map<String, Object> binding = new LinkedHashMap<>();
                        binding.put("capability_id", item.path("capability_id").asString());
                        binding.put("kind", item.path("kind").asString());
                        if (item.path("version_range").isTextual()) {
                            binding.put("version_range", item.path("version_range").asString());
                        }
                        normalized.add(binding);
                    }
                });
            }
        } catch (Exception e) {
            // 绑定清单损坏按空清单返回，不泄露内部细节
        }
        return Map.of("bindings", normalized);
    }

    /** ⑤ 批量轻校验：[{expert_id, definition_version}] → [{expert_id, changed, latest_version}]。 */
    @PostMapping("/version-check")
    List<Map<String, Object>> versionCheck(@RequestBody JsonNode body) {
        List<Map<String, Object>> results = new ArrayList<>();
        for (JsonNode item : body.path("items").isArray() ? asList(body.path("items")) : List.<JsonNode>of()) {
            String expertId = item.path("expert_id").asString();
            int local = item.path("definition_version").asInt(0);
            ExpertDO expert = experts.findExpert(expertId).orElse(null);
            if (expert == null || !"published".equals(expert.status())) {
                // 未发布/退役：无新更新（§4.4 表），latest 为 null
                Map<String, Object> result = new LinkedHashMap<>();
                result.put("expert_id", expertId);
                result.put("changed", false);
                result.put("latest_version", null);
                results.add(result);
                continue;
            }
            int latest = experts.findLatestPublished(expertId)
                    .map(ExpertVersionDO::definitionVersion)
                    .orElse(0);
            if (local > latest) {
                throw new ApiException(
                        ApiError.EXPERT_DEFINITION_CONFLICT,
                        HttpStatus.CONFLICT,
                        "本地版本高于云端（服务端数据异常）：" + expertId + " local=" + local + " cloud=" + latest);
            }
            Map<String, Object> result = new LinkedHashMap<>();
            result.put("expert_id", expertId);
            result.put("changed", local != latest);
            result.put("latest_version", latest);
            results.add(result);
        }
        return results;
    }

    private static List<JsonNode> asList(JsonNode array) {
        List<JsonNode> items = new ArrayList<>();
        array.forEach(items::add);
        return items;
    }

    private ExpertDO requirePublished(String id) {
        return experts.findExpert(id)
                .filter(row -> "published".equals(row.status()))
                .orElseThrow(this::notFound);
    }

    private ApiException notFound() {
        return new ApiException(ApiError.EXPERT_NOT_FOUND, HttpStatus.NOT_FOUND, "专家不存在或未发布");
    }

    /** 市场列表视图（元数据，无人设/无运营元数据/无评估集）。 */
    private Map<String, Object> marketView(ExpertDO expert) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("expert_id", expert.expertId());
        view.put("kind", expert.kind());
        view.put("display_name", expert.displayName());
        view.put("summary", expert.summary());
        view.put("publisher", expert.publisher());
        view.put("icon_url", expert.iconUrl());
        experts.findLatestPublished(expert.expertId())
                .ifPresent(version -> view.put("definition_version", version.definitionVersion()));
        return view;
    }

    /** schema 视图（§4.2 基本 schema 字段；无人设正文；团队配置仅成员/角色摘要——T04 F11）。 */
    private Map<String, Object> schemaView(ExpertDO expert, ExpertVersionDO version) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("expert_id", expert.expertId());
        view.put("kind", expert.kind());
        view.put("display_name", expert.displayName());
        view.put("summary", expert.summary());
        view.put("icon_url", expert.iconUrl());
        view.put("definition_version", version.definitionVersion());
        view.put("definition_hash", version.definitionHash());
        view.put("bindings", readTree(version.bindingsJson()));
        view.put("permissions", readTree(version.permissionsJson()));
        view.put("authorization_requirements", readTree(version.authorizationRequirementsJson()));
        view.put("team_config", teamSummary(version.teamConfigJson()));
        return view;
    }

    /** 团队配置匿名摘要：仅成员/角色清单；委派规则等正文仅在鉴权 detail（§3.5 F11）。 */
    private Map<String, Object> teamSummary(String teamConfigJson) {
        Map<String, Object> summary = new LinkedHashMap<>();
        JsonNode full = readTree(teamConfigJson);
        if (!full.isObject()) {
            return summary;
        }
        JsonNode members = full.path("members");
        if (members.isArray()) {
            summary.put("members", members);
        }
        JsonNode roles = full.path("roles");
        if (roles.isArray()) {
            summary.put("roles", roles);
        }
        return summary;
    }

    /** 团队配置完整视图（鉴权 detail 用）。 */
    private JsonNode teamFull(String teamConfigJson) {
        return readTree(teamConfigJson);
    }

    private JsonNode readTree(String json) {
        try {
            return mapper.readTree(json);
        } catch (Exception e) {
            return mapper.createObjectNode();
        }
    }
}
