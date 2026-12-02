package com.uwork.server.catalog.service;

import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * 第三方能力来源部署配置（§3.17：第三方搜索/预览/下载全部经服务端代理；base URL 只由部署注入，
 * 前端请求不含任意 base URL，服务端 URL 仅由固定路径＋白名单标识拼接）。
 */
@Component
public class CapabilitySourceProperties {

    private final String skillHubBaseUrl;
    private final String modelScopeBaseUrl;
    private final String modelScopeArchiveBaseUrl;
    private final String modelScopeMcpBaseUrl;
    private final long maxResponseBytes;
    private final List<String> allowedHosts;
    private final boolean allowLoopback;

    public CapabilitySourceProperties(
            @Value("${uwork.capability.sources.skillhub.base-url:https://api.skillhub.cn}")
                    String skillHubBaseUrl,
            @Value("${uwork.capability.sources.modelscope.base-url:https://modelscope.cn/openapi/v1}")
                    String modelScopeBaseUrl,
            @Value("${uwork.capability.sources.modelscope.archive-base-url:https://www.modelscope.cn}")
                    String modelScopeArchiveBaseUrl,
            @Value("${uwork.capability.sources.modelscope.mcp-base-url:https://modelscope.cn/api/v1}")
                    String modelScopeMcpBaseUrl,
            @Value("${uwork.capability.sources.max-response-bytes:104857600}") long maxResponseBytes,
            @Value("${uwork.capability.sources.allowed-hosts:}") String allowedHosts,
            @Value("${uwork.capability.sources.allow-loopback:false}") boolean allowLoopback) {
        this.skillHubBaseUrl = skillHubBaseUrl;
        this.modelScopeBaseUrl = modelScopeBaseUrl;
        this.modelScopeArchiveBaseUrl = modelScopeArchiveBaseUrl;
        this.modelScopeMcpBaseUrl = modelScopeMcpBaseUrl;
        this.maxResponseBytes = maxResponseBytes;
        this.allowedHosts = Arrays.stream(allowedHosts.split(","))
                .map(String::trim)
                .filter(host -> !host.isEmpty())
                .map(host -> host.toLowerCase(Locale.ROOT))
                .toList();
        this.allowLoopback = allowLoopback;
    }

    public String skillHubBaseUrl() {
        return skillHubBaseUrl;
    }

    public String modelScopeBaseUrl() {
        return modelScopeBaseUrl;
    }

    public String modelScopeArchiveBaseUrl() {
        return modelScopeArchiveBaseUrl;
    }

    /** 魔搭 MCP 广场 dolphin API 基址（与 OpenAPI /openapi/v1 分离配置）。 */
    public String modelScopeMcpBaseUrl() {
        return modelScopeMcpBaseUrl;
    }

    /** 上游响应体读取上限（默认 100MB）。 */
    public long maxResponseBytes() {
        return maxResponseBytes;
    }

    /**
     * SSRF 显式放行主机（部署白名单，逗号分隔；政务内网镜像等场景显式配置）。
     * 命中白名单的主机跳过解析 IP 的私网判定（scheme 与主机非空仍强制）。
     */
    public List<String> allowedHosts() {
        return allowedHosts;
    }

    /** 测试环境显式 loopback 白名单（默认关闭；生产不配置）。 */
    public boolean allowLoopback() {
        return allowLoopback;
    }
}