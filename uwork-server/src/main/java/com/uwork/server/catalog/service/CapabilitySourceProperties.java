package com.uwork.server.catalog.service;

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

    public CapabilitySourceProperties(
            @Value("${uwork.capability.sources.skillhub.base-url:https://api.skillhub.cn}")
                    String skillHubBaseUrl,
            @Value("${uwork.capability.sources.modelscope.base-url:https://modelscope.cn/openapi/v1}")
                    String modelScopeBaseUrl,
            @Value("${uwork.capability.sources.modelscope.archive-base-url:https://www.modelscope.cn}")
                    String modelScopeArchiveBaseUrl,
            @Value("${uwork.capability.sources.modelscope.mcp-base-url:https://modelscope.cn/api/v1}")
                    String modelScopeMcpBaseUrl,
            @Value("${uwork.capability.sources.max-response-bytes:104857600}") long maxResponseBytes) {
        this.skillHubBaseUrl = skillHubBaseUrl;
        this.modelScopeBaseUrl = modelScopeBaseUrl;
        this.modelScopeArchiveBaseUrl = modelScopeArchiveBaseUrl;
        this.modelScopeMcpBaseUrl = modelScopeMcpBaseUrl;
        this.maxResponseBytes = maxResponseBytes;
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
}