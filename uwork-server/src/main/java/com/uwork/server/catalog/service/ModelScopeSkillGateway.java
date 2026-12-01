package com.uwork.server.catalog.service;

import com.uwork.server.catalog.dto.CapabilityExternalDtos;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 魔搭技能网关（§3.17 目标契约；search/page_size/page_number 参数；owner 含 @ 合法）。
 * 上游响应契约（部署侧固定）：GET {base}/skills?search=&page_size=20&page_number=N →
 * {"total":N,"data":[{"owner","name","version","description","license"}]}；
 * GET {base}/skills/{owner}/{name} → 同上＋"readme"；
 * GET {archive-base}/skills/{owner}/{name}/resolve/main/skill.zip → zip 字节。
 * external_id＝owner/name（owner 允许 @）；URL 由固定路径＋白名单标识拼接。
 */
@Component
public class ModelScopeSkillGateway implements SkillMarketGateway.Gateway {

    static final int PAGE_SIZE = 20;
    /** owner 允许 @/点/下划线/连字符；name 为常规仓库段。 */
    static final Pattern EXTERNAL_ID =
            Pattern.compile("[A-Za-z0-9_@.\\-]{1,128}/[A-Za-z0-9._\\-]{1,128}");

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
        String url = properties.modelScopeBaseUrl() + "/skills?search=" + SkillHubGateway.urlEncode(keyword)
                + "&page_size=" + PAGE_SIZE + "&page_number=" + safePage;
        JsonNode root = SkillHubGateway.parseJson(mapper, http.getText(url), "搜索响应");
        JsonNode items = SkillHubGateway.requireArray(root, "data");
        List<CapabilityExternalDtos.ExternalSkillItem> result = new ArrayList<>();
        for (JsonNode item : items) {
            String owner = SkillHubGateway.requireText(item, "owner");
            String name = SkillHubGateway.requireText(item, "name");
            String externalId = owner + "/" + name;
            SkillHubGateway.requireValid(externalId, EXTERNAL_ID, "owner/name");
            result.add(new CapabilityExternalDtos.ExternalSkillItem(
                    source(),
                    externalId,
                    SkillHubGateway.textOrNull(item, "display_name") != null
                            ? SkillHubGateway.textOrNull(item, "display_name") : name,
                    owner,
                    SkillHubGateway.textOrNull(item, "version"),
                    SkillHubGateway.textOrNull(item, "description"),
                    SkillHubGateway.textOrNull(item, "license"),
                    "modelscope",
                    false));
        }
        return new CapabilityExternalDtos.ExternalSearchResult(
                source(), keyword == null ? "" : keyword, safePage,
                root.path("total").asLong(0), result);
    }

    public CapabilityExternalDtos.ExternalSkillPreview preview(String externalId) {
        String[] segments = splitId(externalId);
        JsonNode root = SkillHubGateway.parseJson(mapper,
                http.getText(properties.modelScopeBaseUrl() + "/skills/" + segments[0] + "/" + segments[1]),
                "预览响应");
        Map<String, Object> rawSource = new LinkedHashMap<>();
        rawSource.put("type", "modelscope");
        rawSource.put("external_id", externalId);
        rawSource.put("url", properties.modelScopeArchiveBaseUrl() + "/skills/"
                + segments[0] + "/" + segments[1]);
        return new CapabilityExternalDtos.ExternalSkillPreview(
                source(),
                externalId,
                SkillHubGateway.textOrNull(root, "display_name") != null
                        ? SkillHubGateway.textOrNull(root, "display_name") : segments[1],
                segments[0],
                SkillHubGateway.textOrNull(root, "version"),
                SkillHubGateway.textOrNull(root, "license"),
                "modelscope",
                root.path("readme").asString(""),
                rawSource);
    }

    public CapabilityExternalDtos.SkillPackage download(String externalId) {
        String[] segments = splitId(externalId);
        JsonNode root = SkillHubGateway.parseJson(mapper,
                http.getText(properties.modelScopeBaseUrl() + "/skills/" + segments[0] + "/" + segments[1]),
                "元数据响应");
        byte[] archive = http.getBytes(properties.modelScopeArchiveBaseUrl() + "/skills/"
                + segments[0] + "/" + segments[1] + "/resolve/main/skill.zip");
        Map<String, Object> source = new LinkedHashMap<>();
        source.put("type", "modelscope");
        source.put("external_id", externalId);
        source.put("url", properties.modelScopeArchiveBaseUrl() + "/skills/"
                + segments[0] + "/" + segments[1]);
        return new CapabilityExternalDtos.SkillPackage(
                externalId,
                SkillHubGateway.textOrNull(root, "display_name") != null
                        ? SkillHubGateway.textOrNull(root, "display_name") : segments[1],
                SkillHubGateway.textOrNull(root, "version"),
                SkillHubGateway.textOrNull(root, "license"),
                "modelscope",
                root.path("readme").asString(""),
                source,
                archive);
    }

    /** external_id → [owner, name]；owner 允许 @（魔搭组织形态）。 */
    static String[] splitId(String externalId) {
        SkillHubGateway.requireValid(externalId, EXTERNAL_ID, "owner/name");
        int slash = externalId.indexOf('/');
        return new String[] {externalId.substring(0, slash), externalId.substring(slash + 1)};
    }
}
