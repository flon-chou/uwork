package com.uwork.server.catalog.service;

import com.uwork.server.catalog.dto.CapabilityExternalDtos;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 魔搭技能网关（§3.17 目标契约；真实上游契约，curl 实证）。
 * 搜索：GET {base}/skills?page_size=20&page_number={1起}[&search={enc}]（仅 snake_case 生效）→
 * {success,request_id,data:{skills[],total}}；条目字段 id(owner/name)、display_name（空回退 id 的
 * name 段）、description（空回退 locales.zh.description）、owner（空回退 id 的 owner 段）、downloads；
 * 上游无版本号字段（version 缺省 null，由同步侧回退 1.0.0＋warning）。
 * 下载：GET {archive-base}/skills/{enc(owner)}/{enc(name)}/archive/zip/master → zip 字节。
 * 上游无单条详情代理口径：预览/下载元信息＝按 id 召回首页精确匹配（缺失时以 id 段兜底），
 * SKILL.md 一律从 zip 包内提取。external_id＝owner/name（owner 允许 @）；URL 由固定路径＋白名单标识拼接。
 */
@Component
public class ModelScopeSkillGateway implements SkillMarketGateway.Gateway {

    static final int PAGE_SIZE = 20;
    /** owner/name 两段各限安全字符；owner 段可含 @（魔搭组织形态，实测 @AMap-Web/…）。 */
    static final Pattern EXTERNAL_ID =
            Pattern.compile("[a-zA-Z0-9._@-]{1,128}/[a-zA-Z0-9._@-]{1,128}");

    private final CapabilitySourceProperties properties;
    private final SourceHttpClient http;
    private final ObjectMapper mapper;

    public ModelScopeSkillGateway(
            CapabilitySourceProperties properties, SourceHttpClient http, ObjectMapper mapper) {
        this.properties = properties;
        this.http = http;
        this.mapper = mapper;
    }

    public String source() {
        return "modelscope";
    }

    public CapabilityExternalDtos.ExternalSearchResult search(String keyword, int page) {
        int safePage = Math.max(1, page);
        JsonNode data = searchData(keyword, safePage);
        JsonNode items = SkillHubGateway.requireArray(data, "skills");
        List<CapabilityExternalDtos.ExternalSkillItem> result = new ArrayList<>();
        for (JsonNode item : items) {
            String id = SkillHubGateway.textOrNull(item, "id");
            if (id == null) {
                continue;
            }
            SkillHubGateway.requireValid(id, EXTERNAL_ID, "owner/name");
            String iconUrl = SkillHubGateway.textOrNull(item, "logo_url");
            int slash = id.indexOf('/');
            String ownerSegment = id.substring(0, slash);
            String nameSegment = id.substring(slash + 1);
            result.add(new CapabilityExternalDtos.ExternalSkillItem(
                    source(),
                    id,
                    SkillHubGateway.firstNonBlank(
                            SkillHubGateway.textOrNull(item, "display_name"), nameSegment),
                    SkillHubGateway.firstNonBlank(
                            SkillHubGateway.textOrNull(item, "owner"), ownerSegment),
                    SkillHubGateway.textOrNull(item, "version"),
                    SkillHubGateway.firstNonBlank(
                            SkillHubGateway.textOrNull(item, "description"),
                            SkillHubGateway.textOrNull(item.path("locales").path("zh"), "description")),
                    SkillHubGateway.textOrNull(item, "license"),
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
        String[] segments = splitId(externalId);
        CapabilityExternalDtos.ExternalSkillItem meta = recall(externalId);
        String skillMd = SkillHubGateway.extractSkillMd(
                http.getBytes(archiveUrl(segments)), properties.maxResponseBytes());
        if (skillMd == null) {
            throw SkillHubGateway.unsupported("技能包缺 SKILL.md");
        }
        return new CapabilityExternalDtos.ExternalSkillPreview(
                source(),
                externalId,
                meta == null ? segments[1] : meta.display_name(),
                meta == null ? segments[0] : meta.publisher(),
                meta == null ? null : meta.version(),
                meta == null ? null : meta.license(),
                null,
                skillMd,
                rawSource(segments, externalId));
    }

    public CapabilityExternalDtos.SkillPackage download(String externalId) {
        String[] segments = splitId(externalId);
        CapabilityExternalDtos.ExternalSkillItem meta = recall(externalId);
        byte[] archive = http.getBytes(archiveUrl(segments));
        String skillMd = SkillHubGateway.extractSkillMd(archive, properties.maxResponseBytes());
        if (skillMd == null) {
            throw SkillHubGateway.unsupported("技能包缺 SKILL.md");
        }
        return new CapabilityExternalDtos.SkillPackage(
                externalId,
                meta == null ? segments[1] : meta.display_name(),
                meta == null ? null : meta.version(),
                meta == null ? null : meta.license(),
                null,
                skillMd,
                rawSource(segments, externalId),
                archive);
    }

    /**
     * 上游图标地址（同步下载落本地注册表用；仅服务端内部消费，不进 API 响应）。
     * 魔搭技能图标字段为 logo_url（§9.1 实证）；条目缺失/无图标返回 null。
     */
    public String iconUrl(String externalId) {
        String[] segments = splitId(externalId);
        for (JsonNode item : SkillHubGateway.requireArray(searchData(externalId, 1), "skills")) {
            if (externalId.equals(SkillHubGateway.textOrNull(item, "id"))) {
                return SkillHubGateway.textOrNull(item, "logo_url");
            }
        }
        return null;
    }

    /** 搜索数据节（search 与图标取址共用；success=false 即上游不可用）。 */
    private JsonNode searchData(String keyword, int page) {
        String url = properties.modelScopeBaseUrl() + "/skills?page_size=" + PAGE_SIZE
                + "&page_number=" + page
                + (keyword == null || keyword.isBlank()
                        ? "" : "&search=" + SkillHubGateway.urlEncode(keyword));
        JsonNode root = SkillHubGateway.parseJson(mapper, http.getText(url), "搜索响应");
        if (!root.path("success").asBoolean(false)) {
            throw SkillHubGateway.unavailable("搜索响应状态异常");
        }
        return root.path("data");
    }

    /** 无单条详情代理：按 id 召回首页并精确匹配（缺失返回 null，由调用方兜底）。 */
    private CapabilityExternalDtos.ExternalSkillItem recall(String externalId) {
        for (var item : search(externalId, 1).items()) {
            if (externalId.equals(item.external_id())) {
                return item;
            }
        }
        return null;
    }

    private String archiveUrl(String[] segments) {
        return properties.modelScopeArchiveBaseUrl() + "/skills/"
                + SkillHubGateway.urlEncode(segments[0]) + "/"
                + SkillHubGateway.urlEncode(segments[1]) + "/archive/zip/master";
    }

    private Map<String, Object> rawSource(String[] segments, String externalId) {
        Map<String, Object> rawSource = new LinkedHashMap<>();
        rawSource.put("type", source());
        rawSource.put("external_id", externalId);
        rawSource.put("url", properties.modelScopeArchiveBaseUrl() + "/skills/"
                + segments[0] + "/" + segments[1]);
        return rawSource;
    }

    /** external_id → [owner, name]；owner 允许 @（魔搭组织形态）。 */
    static String[] splitId(String externalId) {
        SkillHubGateway.requireValid(externalId, EXTERNAL_ID, "owner/name");
        int slash = externalId.indexOf('/');
        return new String[] {externalId.substring(0, slash), externalId.substring(slash + 1)};
    }
}