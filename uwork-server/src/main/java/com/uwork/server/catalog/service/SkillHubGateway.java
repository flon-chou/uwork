package com.uwork.server.catalog.service;

import com.uwork.server.catalog.dto.CapabilityExternalDtos;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * SkillHub 技能网关（§3.17 目标契约；真实上游契约，curl 实证）。
 * 搜索：GET {base}/api/skills?page={1起}&order=desc&sortBy=score&size=20[&keyword={enc}] →
 * {code==0,message,data:{skills[],total}}；上游忽略 size 恒 20 条/页；条目字段
 * slug/name/description/iconUrl/version/ownerName/downloads（iconUrl 忽略，icon_key 置 null）。
 * 下载：GET {base}/api/v1/download?slug={enc}&source=dsh → zip 字节；
 * 上游无单条详情端点，预览/下载元信息＝按 slug 召回首页精确匹配（缺失时以 slug 兜底），
 * SKILL.md 一律从 zip 包内提取。标识 slug 仅 ^[a-zA-Z0-9._-]{1,128}$；URL 由固定路径＋白名单标识拼接。
 */
@Component
public class SkillHubGateway implements SkillMarketGateway.Gateway {

    static final int PAGE_SIZE = 20;
    static final Pattern SLUG = Pattern.compile("[a-zA-Z0-9._-]{1,128}");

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
        JsonNode data = searchData(keyword, safePage);
        JsonNode items = requireArray(data, "skills");
        List<CapabilityExternalDtos.ExternalSkillItem> result = new ArrayList<>();
        for (JsonNode item : items) {
            String slug = textOrNull(item, "slug");
            if (slug == null) {
                continue;
            }
            requireValid(slug, SLUG, "slug");
            result.add(new CapabilityExternalDtos.ExternalSkillItem(
                    source(),
                    slug,
                    firstNonBlank(textOrNull(item, "name"), slug),
                    textOrNull(item, "ownerName"),
                    textOrNull(item, "version"),
                    textOrNull(item, "description"),
                    null,
                    null,
                    false,
                    item.path("downloads").asLong(0)));
        }
        return new CapabilityExternalDtos.ExternalSearchResult(
                source(), keyword == null ? "" : keyword, safePage,
                data.path("total").asLong(result.size()), result);
    }

    public CapabilityExternalDtos.ExternalSkillPreview preview(String externalId) {
        requireValid(externalId, SLUG, "slug");
        CapabilityExternalDtos.ExternalSkillItem meta = recall(externalId);
        String skillMd = extractSkillMd(
                http.getBytes(downloadUrl(externalId)), properties.maxResponseBytes());
        if (skillMd == null) {
            throw unsupported("技能包缺 SKILL.md");
        }
        Map<String, Object> rawSource = new LinkedHashMap<>();
        rawSource.put("type", source());
        rawSource.put("external_id", externalId);
        return new CapabilityExternalDtos.ExternalSkillPreview(
                source(),
                externalId,
                meta == null ? externalId : meta.display_name(),
                meta == null ? null : meta.publisher(),
                meta == null ? null : meta.version(),
                null,
                null,
                skillMd,
                rawSource);
    }

    public CapabilityExternalDtos.SkillPackage download(String externalId) {
        requireValid(externalId, SLUG, "slug");
        CapabilityExternalDtos.ExternalSkillItem meta = recall(externalId);
        byte[] archive = http.getBytes(downloadUrl(externalId));
        String skillMd = extractSkillMd(archive, properties.maxResponseBytes());
        if (skillMd == null) {
            throw unsupported("技能包缺 SKILL.md");
        }
        Map<String, Object> source = new LinkedHashMap<>();
        source.put("type", source());
        source.put("external_id", externalId);
        return new CapabilityExternalDtos.SkillPackage(
                externalId,
                meta == null ? externalId : meta.display_name(),
                meta == null ? null : meta.version(),
                null,
                null,
                skillMd,
                source,
                archive);
    }

    /**
     * 上游图标地址（同步下载落本地注册表用；仅服务端内部消费，不进 API 响应）。
     * 无单条详情端点：按标识召回首页精确匹配图标字段（条目缺失/无图标返回 null）。
     */
    public String iconUrl(String externalId) {
        requireValid(externalId, SLUG, "slug");
        for (JsonNode item : requireArray(searchData(externalId, 1), "skills")) {
            if (externalId.equals(textOrNull(item, "slug"))) {
                return textOrNull(item, "iconUrl");
            }
        }
        return null;
    }

    /** 搜索数据节（search 与图标取址共用；业务码非零即上游不可用）。 */
    private JsonNode searchData(String keyword, int page) {
        String url = properties.skillHubBaseUrl() + "/api/skills?page=" + page
                + "&order=desc&sortBy=score&size=" + PAGE_SIZE
                + (keyword == null || keyword.isBlank() ? "" : "&keyword=" + urlEncode(keyword));
        JsonNode root = parseJson(mapper, http.getText(url), "搜索响应");
        if (root.path("code").asInt(-1) != 0) {
            throw unavailable("搜索响应业务码非零");
        }
        return root.path("data");
    }

    /** 无单条详情端点：按标识召回首页并精确匹配（缺失返回 null，由调用方兜底）。 */
    private CapabilityExternalDtos.ExternalSkillItem recall(String externalId) {
        for (var item : search(externalId, 1).items()) {
            if (externalId.equals(item.external_id())) {
                return item;
            }
        }
        return null;
    }

    private String downloadUrl(String slug) {
        return properties.skillHubBaseUrl() + "/api/v1/download?slug="
                + urlEncode(slug) + "&source=dsh";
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

    /** 依次取第一个非空白值（主值缺失时用兜底值）。 */
    static String firstNonBlank(String primary, String fallback) {
        return primary == null || primary.isBlank() ? fallback : primary;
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

    /** 条目形态不受支持（如技能包缺 SKILL.md）；脱敏不回显上游响应体。 */
    static ApiException unsupported(String reason) {
        return new ApiException(
                ApiError.CAPABILITY_EXTERNAL_ITEM_UNSUPPORTED,
                HttpStatus.CONFLICT,
                "外部条目不可导入：" + reason);
    }

    /**
     * 从技能 zip 中提取 SKILL.md 原文：取路径最浅的 SKILL.md（剥单层包装目录），
     * 全程内存不落盘；总解压量超过读取上限即拒绝；缺文件返回 null。
     */
    static String extractSkillMd(byte[] archive, long maxBytes) {
        try (ZipInputStream zip = new ZipInputStream(new ByteArrayInputStream(archive))) {
            ZipEntry entry;
            String best = null;
            int bestDepth = Integer.MAX_VALUE;
            long total = 0;
            byte[] chunk = new byte[8192];
            while ((entry = zip.getNextEntry()) != null) {
                String name = entry.getName();
                boolean candidate = !entry.isDirectory()
                        && (name.equals("SKILL.md") || name.endsWith("/SKILL.md"))
                        && !name.contains("..") && !name.startsWith("/");
                ByteArrayOutputStream kept = candidate ? new ByteArrayOutputStream() : null;
                int read;
                while ((read = zip.read(chunk)) > 0) {
                    total += read;
                    if (total > maxBytes) {
                        throw unavailable("技能包解压超过读取上限");
                    }
                    if (kept != null) {
                        kept.write(chunk, 0, read);
                    }
                }
                if (kept != null) {
                    int depth = name.split("/").length;
                    if (depth < bestDepth) {
                        bestDepth = depth;
                        best = kept.toString(StandardCharsets.UTF_8);
                    }
                }
            }
            return best;
        } catch (IOException e) {
            throw unavailable("技能包结构无法解析");
        }
    }

    static String urlEncode(String value) {
        return java.net.URLEncoder.encode(value == null ? "" : value, StandardCharsets.UTF_8);
    }
}