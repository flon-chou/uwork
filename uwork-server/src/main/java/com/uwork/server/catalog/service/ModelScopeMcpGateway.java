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
 * 魔搭 MCP 广场网关（§3.17 目标契约；真实上游契约，curl 实证）。
 * 搜索：PUT {mcpBase}/dolphin/mcpServers，body {"PageSize":30,"PageNumber":N,"Query":"<kw>","Criterion":[]} →
 * {Code==200,Message,Data:{McpServer:{McpServers[],TotalCount}}}；条目 PascalCase：
 * Publisher/Name/ChineseName/AbstractCN|Abstract/FromSiteIcon/Category[]/License/CallVolume/Tools[]/
 * ReadmeCN|Readme/ServerConfig/EnvSchema（FromSiteIcon 经 iconUrl() 供导入侧下载落本地注册表；
 * API 响应仍只回本地 icon_key，不回传远程地址）。
 * 上游无单条详情端点：预览/权威配置＝Query=<publisher> 召回后按 Publisher 精确匹配；
 * stdio 配置取 ServerConfig[0].mcpServers 中第一个含 command 条目；env 键＝EnvSchema.properties 的 key 集。
 * MCP 的能力来源 external_id 统一带 mcp/ 前缀（与技能 owner/name 命名空间隔离）。
 */
@Component
public class ModelScopeMcpGateway {

    static final int PAGE_SIZE = 30;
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
        JsonNode server = requestMcpServers(keyword == null ? "" : keyword, safePage);
        List<CapabilityExternalDtos.ExternalMcpItem> result = new ArrayList<>();
        for (JsonNode item : server.path("McpServers")) {
            String publisher = SkillHubGateway.textOrNull(item, "Publisher");
            if (publisher == null) {
                continue;
            }
            SkillHubGateway.requireValid(publisher, PUBLISHER, "publisher");
            String iconUrl = SkillHubGateway.textOrNull(item, "FromSiteIcon");
            result.add(new CapabilityExternalDtos.ExternalMcpItem(
                    publisher,
                    displayName(item, publisher),
                    summary(item),
                    SkillHubGateway.textOrNull(item, "License"),
                    null,
                    envKeys(item),
                    item.path("Tools").size(),
                    !stdio(item).command().isBlank(),
                    false,
                    item.path("CallVolume").asLong(0),
                    // 上游图标公网直链：浏览直显（2026-12-05 裁定），服务端零下载
                    iconUrl));
        }
        return new CapabilityExternalDtos.ExternalMcpSearchResult(
                keyword == null ? "" : keyword, safePage,
                server.path("TotalCount").asLong(result.size()), result);
    }

    public CapabilityExternalDtos.ExternalMcpPreview preview(String publisher) {
        JsonNode entry = findEntry(publisher);
        StdioConfig stdio = stdio(entry);
        String readme = SkillHubGateway.firstNonBlank(
                SkillHubGateway.textOrNull(entry, "ReadmeCN"),
                SkillHubGateway.textOrNull(entry, "Readme"));
        return new CapabilityExternalDtos.ExternalMcpPreview(
                publisher,
                displayName(entry, publisher),
                summary(entry),
                SkillHubGateway.textOrNull(entry, "License"),
                null,
                readme == null ? "" : readme,
                stdio.command(),
                stdio.args(),
                envKeys(entry),
                rawSource(publisher));
    }

    /** 目录元数据（导入首次预填：声明名 Name、展示名 ChineseName→Name→publisher、派生摘要 AbstractCN→Abstract）。 */
    public record McpDirectoryMeta(String name, String displayName, String summary) {}

    public McpDirectoryMeta directoryMeta(String publisher) {
        JsonNode entry = findEntry(publisher);
        return new McpDirectoryMeta(
                SkillHubGateway.textOrNull(entry, "Name"),
                displayName(entry, publisher),
                summary(entry));
    }

    /** 上游图标地址（FromSiteIcon；导入侧下载落本地注册表用，仅服务端内部消费，不进 API 响应）。 */
    public String iconUrl(String publisher) {
        return SkillHubGateway.textOrNull(findEntry(publisher), "FromSiteIcon");
    }

    /** 权威 stdio 配置回读（导入用；缺 command＝hosted-only 禁选）。 */
    public record McpAuthorityConfig(
            String publisher, String command, List<String> args, List<String> envKeys) {}

    public McpAuthorityConfig authorityConfig(String publisher) {
        JsonNode entry = findEntry(publisher);
        StdioConfig stdio = stdio(entry);
        if (stdio.command().isBlank()) {
            throw unsupportedPublisher(publisher);
        }
        return new McpAuthorityConfig(
                publisher, stdio.command(), stdio.args(), envKeys(entry));
    }

    /** 无单条详情端点：以 publisher 作 Query 召回首页后按 Publisher 精确匹配。 */
    private JsonNode findEntry(String publisher) {
        SkillHubGateway.requireValid(publisher, PUBLISHER, "publisher");
        for (JsonNode item : requestMcpServers(publisher, 1).path("McpServers")) {
            if (publisher.equals(item.path("Publisher").asString(""))) {
                return item;
            }
        }
        throw new com.uwork.server.common.ApiException(
                com.uwork.server.common.ApiError.CAPABILITY_EXTERNAL_ITEM_NOT_FOUND,
                org.springframework.http.HttpStatus.NOT_FOUND,
                "外部条目不存在");
    }

    /** 调上游 dolphin 列表端点并返回 Data.McpServer 节点（PUT＋JSON 请求体）。 */
    private JsonNode requestMcpServers(String query, int pageNumber) {
        String body;
        try {
            body = "{\"PageSize\":" + PAGE_SIZE + ",\"PageNumber\":" + pageNumber
                    + ",\"Query\":" + mapper.writeValueAsString(query == null ? "" : query.strip())
                    + ",\"Criterion\":[]}";
        } catch (Exception e) {
            throw SkillHubGateway.unavailable("MCP 搜索请求构造失败");
        }
        JsonNode root = SkillHubGateway.parseJson(mapper,
                http.putText(properties.modelScopeMcpBaseUrl() + "/dolphin/mcpServers", body),
                "MCP 搜索响应");
        if (root.path("Code").asInt(-1) != 200) {
            throw SkillHubGateway.unavailable("MCP 搜索响应状态异常");
        }
        return root.path("Data").path("McpServer");
    }

    /** stdio 启动配置：ServerConfig[0].mcpServers 中第一个含 command 的条目。 */
    private static StdioConfig stdio(JsonNode node) {
        JsonNode servers = node.path("ServerConfig").path(0).path("mcpServers");
        if (!servers.isObject()) {
            return new StdioConfig("", List.of());
        }
        for (var entry : servers.properties()) {
            JsonNode cfg = entry.getValue();
            String command = cfg.path("command").asString("").trim();
            if (!command.isBlank()) {
                return new StdioConfig(command, stringList(cfg.path("args")));
            }
        }
        return new StdioConfig("", List.of());
    }

    /** EnvSchema 声明的键（properties 可空 → 空列表）。 */
    private static List<String> envKeys(JsonNode node) {
        JsonNode props = node.path("EnvSchema").path("properties");
        if (!props.isObject()) {
            return List.of();
        }
        List<String> keys = new ArrayList<>();
        props.properties().forEach(entry -> keys.add(entry.getKey()));
        return keys;
    }

    private static String displayName(JsonNode node, String publisher) {
        return SkillHubGateway.firstNonBlank(
                SkillHubGateway.textOrNull(node, "ChineseName"),
                SkillHubGateway.firstNonBlank(
                        SkillHubGateway.textOrNull(node, "Name"), publisher));
    }

    private static String summary(JsonNode node) {
        return SkillHubGateway.firstNonBlank(
                SkillHubGateway.textOrNull(node, "AbstractCN"),
                SkillHubGateway.textOrNull(node, "Abstract"));
    }

    private Map<String, Object> rawSource(String publisher) {
        Map<String, Object> rawSource = new LinkedHashMap<>();
        rawSource.put("type", "modelscope");
        rawSource.put("external_id", "mcp/" + publisher);
        rawSource.put("url", properties.modelScopeArchiveBaseUrl() + "/mcps/" + publisher);
        return rawSource;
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

    /** stdio 启动配置内部载体。 */
    private record StdioConfig(String command, List<String> args) {}
}