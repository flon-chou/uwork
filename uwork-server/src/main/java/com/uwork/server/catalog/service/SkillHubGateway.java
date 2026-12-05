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
 * slug/name/description/iconUrl/version/ownerName/downloads/namespace.canonicalName。
 * 身份键（2026-12-04 D-2）：external_id＝namespace.canonicalName（形如 @handle/slug，上游唯一；
 * 同 slug 不同发布者不同条目）；slug 仅用于召回/展示，不作身份键；旧 slug 键无别名/双读。
 * 图标：搜索条目携带的上游 iconUrl 仅服务端内部消费；搜索侧逐条下载→CapabilityIconService
 * 规范化（超限栅格缩放重编码）→登记本地资产→响应只回本地 icon_key（@JsonIgnore 不进响应）。
 * 下载：GET {base}/api/v1/download?slug={enc(canonicalName)}&source=dsh → zip 字节（上游接受
 * canonicalName）；上游无单条详情端点，预览/下载元信息＝按 publicSlug 分页召回并匹配
 * canonicalName（最多 5 页），SKILL.md 一律从 zip 包内提取。
 * 标识 canonicalName 仅 ^@[a-zA-Z0-9._-]{1,128}/[a-zA-Z0-9._-]{1,128}$；URL 由固定路径＋白名单标识拼接。
 */
@Component
public class SkillHubGateway implements SkillMarketGateway.Gateway {

    static final int PAGE_SIZE = 20;
    /** 召回最多翻页数（同 slug 条目通常集中在首页；上限防上游异常分页）。 */
    static final int MAX_RECALL_PAGES = 5;
    /** 上游唯一身份键：namespace.canonicalName（@handle/slug）。 */
    static final Pattern CANONICAL_NAME =
            Pattern.compile("@[a-zA-Z0-9._-]{1,128}/[a-zA-Z0-9._-]{1,128}");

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
            // D-2：身份键＝namespace.canonicalName；缺失即无法唯一定位，跳过而非回退 slug
            String canonicalName = textOrNull(item.path("namespace"), "canonicalName");
            if (canonicalName == null) {
                continue;
            }
            requireValid(canonicalName, CANONICAL_NAME, "canonicalName");
            String iconUrl = textOrNull(item, "iconUrl");
            result.add(new CapabilityExternalDtos.ExternalSkillItem(
                    source(),
                    canonicalName,
                    firstNonBlank(textOrNull(item, "name"), slugOf(canonicalName)),
                    textOrNull(item, "ownerName"),
                    textOrNull(item, "version"),
                    textOrNull(item, "description"),
                    null,
                    null,
                    false,
                    item.path("downloads").asLong(0),
                    iconUrl != null && !iconUrl.isBlank(),
                    // 上游图标地址仅供服务端搜索预热下载（@JsonIgnore，不进 API 响应）
                    iconUrl));
        }
        return new CapabilityExternalDtos.ExternalSearchResult(
                source(), keyword == null ? "" : keyword, safePage,
                data.path("total").asLong(result.size()), result);
    }

    public CapabilityExternalDtos.ExternalSkillPreview preview(String externalId) {
        slugOf(externalId);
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
                meta == null ? slugOf(externalId) : meta.display_name(),
                meta == null ? null : meta.publisher(),
                meta == null ? null : meta.version(),
                null,
                null,
                skillMd,
                rawSource);
    }

    public CapabilityExternalDtos.SkillPackage download(String externalId) {
        slugOf(externalId);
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
                meta == null ? slugOf(externalId) : meta.display_name(),
                meta == null ? null : meta.version(),
                null,
                null,
                skillMd,
                source,
                archive);
    }

    /**
     * 上游图标地址（同步下载落本地注册表用；仅服务端内部消费，不进 API 响应）。
     * 无单条详情端点：按 publicSlug 分页召回并匹配 canonicalName（缺失/无图标返回 null）。
     */
    public String iconUrl(String externalId) {
        CapabilityExternalDtos.ExternalSkillItem item = recall(externalId);
        return item == null ? null : item.icon_url();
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

    /**
     * 无单条详情端点：按 publicSlug 分页召回并精确匹配 canonicalName（最多 5 页；
     * 缺失返回 null，由调用方兜底）。
     */
    private CapabilityExternalDtos.ExternalSkillItem recall(String canonicalName) {
        String slug = slugOf(canonicalName);
        for (int page = 1; page <= MAX_RECALL_PAGES; page++) {
            var result = search(slug, page);
            for (var item : result.items()) {
                if (canonicalName.equals(item.external_id())) {
                    return item;
                }
            }
            if (result.items().isEmpty() || (long) page * PAGE_SIZE >= result.total()) {
                break;
            }
        }
        return null;
    }

    /** canonicalName → publicSlug（仅召回/展示；身份仍用 canonicalName）。 */
    static String slugOf(String canonicalName) {
        requireValid(canonicalName, CANONICAL_NAME, "canonicalName");
        return canonicalName.substring(canonicalName.indexOf('/') + 1);
    }

    /** 下载地址：上游接受 canonicalName 作为 slug 参数（2026-12-04 实证）。 */
    private String downloadUrl(String canonicalName) {
        return properties.skillHubBaseUrl() + "/api/v1/download?slug="
                + urlEncode(canonicalName) + "&source=dsh";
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