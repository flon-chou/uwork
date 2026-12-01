package com.uwork.server.catalog.service;

import com.uwork.server.catalog.dto.CapabilityExternalDtos;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 魔搭 MCP 广场网关（§3.17 目标契约；publisher 白名单；Readme 原文仅回传由前端净化）。
 * 上游响应契约（部署侧固定）：GET {base}/mcps?search=&page_size=20&page_number=N →
 * {"total":N,"data":[{"publisher","display_name","summary","license","tool_count",
 * "env_schema":{"required_keys":[...]},"config":{"command","args"}|null}]}；
 * GET {base}/mcps/{publisher} → 同上＋"readme"。
 * config 为 null＝hosted-only（缺权威 stdio 配置，禁选）；MCP 的能力来源 external_id 统一
 * 带 mcp/ 前缀（与技能 owner/name 命名空间隔离，避免 (source_type,source_external_id) 跨类型撞键）。
 */
@Component
public class ModelScopeMcpGateway {

    static final int PAGE_SIZE = 20;
    /** publisher＝owner/name（owner 允许 @）。 */
    static final Pattern PUBLISHER =
            Pattern.compile("[A-Za-z0-9_@.\\-]{1,128}/[A-Za-z0-9._\\-]{1,128}");

    private final CapabilitySourceProperties properties;
    private final SourceHttpClient http;
    private final ObjectMapper mapper;

    public ModelScopeMcpGateway(
            CapabilitySourceProperties properties, SourceHttpClient http, ObjectMapper mapper) {
        this.properties = properties;
        this.http = http;
        this.mapper = mapper;
    }

    public CapabilityExternalDtos.ExternalMcpSearchResult search(String keyword, int page) {
        int safePage = Math.max(1, page);
        String url = properties.modelScopeBaseUrl() + "/mcps?search=" + SkillHubGateway.urlEncode(keyword)
                + "&page_size=" + PAGE_SIZE + "&page_number=" + safePage;
        JsonNode root = SkillHubGateway.parseJson(mapper, http.getText(url), "MCP 搜索响应");
        JsonNode items = SkillHubGateway.requireArray(root, "data");
        List<CapabilityExternalDtos.ExternalMcpItem> result = new ArrayList<>();
        for (JsonNode item : items) {
            String publisher = SkillHubGateway.requireText(item, "publisher");
            SkillHubGateway.requireValid(publisher, PUBLISHER, "publisher");
            JsonNode config = item.path("config");
            boolean configAvailable = config.isObject() && !config.path("command").asString("").isBlank();
            List<String> envKeys = stringList(item.path("env_schema").path("required_keys"));
            result.add(new CapabilityExternalDtos.ExternalMcpItem(
                    publisher,
                    SkillHubGateway.textOrNull(item, "display_name") != null
                            ? SkillHubGateway.textOrNull(item, "display_name") : publisher,
                    SkillHubGateway.textOrNull(item, "summary"),
                    SkillHubGateway.textOrNull(item, "license"),
                    "modelscope",
                    envKeys,
                    item.path("tool_count").asInt(0),
                    configAvailable,
                    false));
        }
        return new CapabilityExternalDtos.ExternalMcpSearchResult(
                keyword == null ? "" : keyword, safePage, root.path("total").asLong(0), result);
    }

    public CapabilityExternalDtos.ExternalMcpPreview preview(String publisher) {
        SkillHubGateway.requireValid(publisher, PUBLISHER, "publisher");
        JsonNode root = SkillHubGateway.parseJson(mapper,
                http.getText(properties.modelScopeBaseUrl() + "/mcps/" + publisher),
                "MCP 预览响应");
        JsonNode config = root.path("config");
        List<String> args = stringList(config.path("args"));
        Map<String, Object> rawSource = new java.util.LinkedHashMap<>();
        rawSource.put("type", "modelscope");
        rawSource.put("external_id", "mcp/" + publisher);
        rawSource.put("url", properties.modelScopeArchiveBaseUrl() + "/mcps/" + publisher);
        return new CapabilityExternalDtos.ExternalMcpPreview(
                publisher,
                SkillHubGateway.textOrNull(root, "display_name") != null
                        ? SkillHubGateway.textOrNull(root, "display_name") : publisher,
                SkillHubGateway.textOrNull(root, "summary"),
                SkillHubGateway.textOrNull(root, "license"),
                "modelscope",
                root.path("readme").asString(""),
                config.path("command").asString(""),
                args,
                stringList(root.path("env_schema").path("required_keys")),
                rawSource);
    }

    /** 权威 stdio 配置回读（导入用；config 缺失或缺 command＝hosted-only）。 */
    public record McpAuthorityConfig(
            String publisher, String command, List<String> args, List<String> envKeys) {}

    public McpAuthorityConfig authorityConfig(String publisher) {
        SkillHubGateway.requireValid(publisher, PUBLISHER, "publisher");
        JsonNode root = SkillHubGateway.parseJson(mapper,
                http.getText(properties.modelScopeBaseUrl() + "/mcps/" + publisher),
                "MCP 配置响应");
        JsonNode config = root.path("config");
        String command = config.path("command").asString("");
        if (!config.isObject() || command.isBlank()) {
            throw unsupportedPublisher(publisher);
        }
        return new McpAuthorityConfig(
                publisher, command, stringList(config.path("args")),
                stringList(root.path("env_schema").path("required_keys")));
    }

    private static List<String> stringList(JsonNode array) {
        List<String> values = new ArrayList<>();
        if (array.isArray()) {
            array.forEach(item -> {
                if (item.isString() && !item.asString().isBlank()) {
                    values.add(item.asString());
                }
            });
        }
        return values;
    }

    /** hosted-only 拒绝（禁选；脱敏不回显上游响应体）。 */
    static com.uwork.server.common.ApiException unsupportedPublisher(String publisher) {
        return new com.uwork.server.common.ApiException(
                com.uwork.server.common.ApiError.CAPABILITY_EXTERNAL_ITEM_UNSUPPORTED,
                org.springframework.http.HttpStatus.CONFLICT,
                "条目缺可导入的权威 stdio 配置（hosted-only 禁选）：" + publisher);
    }
}
