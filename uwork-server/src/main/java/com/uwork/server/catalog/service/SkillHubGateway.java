package com.uwork.server.catalog.service;

import com.uwork.server.catalog.dto.CapabilityExternalDtos;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * SkillHub 技能网关（§3.17 目标契约；SkillHub 固定每页 20 条、page 从 1 起始）。
 * 上游响应契约（部署侧固定）：GET {base}/v1/skills?keyword=&page= →
 * {"total":N,"items":[{"slug","name","publisher","latest_version","summary","license"}]}；
 * GET {base}/v1/skills/{slug} → 同上＋"skill_md"；GET {base}/v1/skills/{slug}/archive → zip 字节。
 * 标识 slug 仅 ^[a-z0-9][a-z0-9-]{0,63}$；URL 由固定路径＋白名单标识拼接。
 */
@Component
public class SkillHubGateway implements SkillMarketGateway.Gateway {

    static final int PAGE_SIZE = 20;
    static final Pattern SLUG = Pattern.compile("[a-z0-9][a-z0-9-]{0,63}");

    private final CapabilitySourceProperties properties;
    private final SourceHttpClient http;
    private final ObjectMapper mapper;

    public SkillHubGateway(
            CapabilitySourceProperties properties, SourceHttpClient http, ObjectMapper mapper) {
        this.properties = properties;
        this.http = http;
        this.mapper = mapper;
    }

    public String source() {
        return "skillhub";
    }

    public CapabilityExternalDtos.ExternalSearchResult search(String keyword, int page) {
        int safePage = Math.max(1, page);
        String url = properties.skillHubBaseUrl() + "/v1/skills?keyword="
                + urlEncode(keyword) + "&page=" + safePage;
        JsonNode root = parseJson(mapper, http.getText(url), "搜索响应");
        JsonNode items = requireArray(root, "items");
        List<CapabilityExternalDtos.ExternalSkillItem> result = new ArrayList<>();
        for (JsonNode item : items) {
            String slug = requireText(item, "slug");
            requireValid(slug, SLUG, "slug");
            result.add(new CapabilityExternalDtos.ExternalSkillItem(
                    source(),
                    slug,
                    requireText(item, "name"),
                    requireText(item, "publisher"),
                    textOrNull(item, "latest_version"),
                    textOrNull(item, "summary"),
                    textOrNull(item, "license"),
                    "skillhub",
                    false));
        }
        return new CapabilityExternalDtos.ExternalSearchResult(
                source(), keyword == null ? "" : keyword, safePage,
                root.path("total").asLong(0), result);
    }

    public CapabilityExternalDtos.ExternalSkillPreview preview(String externalId) {
        requireValid(externalId, SLUG, "slug");
        JsonNode root = parseJson(mapper,
                http.getText(properties.skillHubBaseUrl() + "/v1/skills/" + externalId),
                "预览响应");
        return new CapabilityExternalDtos.ExternalSkillPreview(
                source(),
                externalId,
                requireText(root, "name"),
                requireText(root, "publisher"),
                textOrNull(root, "latest_version"),
                textOrNull(root, "license"),
                "skillhub",
                root.path("skill_md").asString(""),
                Map.of("slug", externalId));
    }

    public CapabilityExternalDtos.SkillPackage download(String externalId) {
        requireValid(externalId, SLUG, "slug");
        JsonNode root = parseJson(mapper,
                http.getText(properties.skillHubBaseUrl() + "/v1/skills/" + externalId),
                "元数据响应");
        byte[] archive = http.getBytes(
                properties.skillHubBaseUrl() + "/v1/skills/" + externalId + "/archive");
        return new CapabilityExternalDtos.SkillPackage(
                externalId,
                requireText(root, "name"),
                textOrNull(root, "latest_version"),
                textOrNull(root, "license"),
                "skillhub",
                root.path("skill_md").asString(""),
                Map.of("type", "skillhub", "external_id", externalId,
                        "url", properties.skillHubBaseUrl() + "/v1/skills/" + externalId),
                archive);
    }

    // ---- 共用解析与校验（脱敏：失败不回显上游响应体）----

    static JsonNode parseJson(ObjectMapper mapper, String body, String what) {
        try {
            JsonNode root = mapper.readTree(body);
            if (!root.isObject()) {
                throw unavailable(what + "结构非法");
            }
            return root;
        } catch (ApiException e) {
            throw e;
        } catch (Exception e) {
            throw unavailable(what + "不是合法 JSON");
        }
    }

    static JsonNode requireArray(JsonNode root, String field) {
        JsonNode array = root.path(field);
        if (!array.isArray()) {
            throw unavailable("搜索响应缺 " + field + " 数组");
        }
        return array;
    }

    static String requireText(JsonNode node, String field) {
        String value = node.path(field).asString(null);
        if (value == null || value.isBlank()) {
            throw unavailable("响应缺必填字段：" + field);
        }
        return value;
    }

    static String textOrNull(JsonNode node, String field) {
        String value = node.path(field).asString(null);
        return value == null || value.isBlank() ? null : value;
    }

    static void requireValid(String value, Pattern pattern, String what) {
        if (value == null || !pattern.matcher(value).matches()) {
            throw new ApiException(
                    ApiError.CAPABILITY_EXTERNAL_ITEM_NOT_FOUND,
                    HttpStatus.NOT_FOUND,
                    "外部条目标识非法：" + what);
        }
    }

    static ApiException unavailable(String reason) {
        return new ApiException(
                ApiError.CAPABILITY_EXTERNAL_SOURCE_UNAVAILABLE,
                HttpStatus.BAD_GATEWAY,
                "第三方来源不可用：" + reason);
    }

    static String urlEncode(String value) {
        return java.net.URLEncoder.encode(value == null ? "" : value, StandardCharsets.UTF_8);
    }
}
