package com.uwork.server.catalog.service;

import com.uwork.server.catalog.dto.CapabilityExternalDtos;
import com.uwork.server.common.ApiException;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/**
 * 外部技能来源门面（§3.17 目标契约）：search/preview/download 按 source 白名单分发到
 * SkillHub/魔搭网关；source 只允许 skillhub/modelscope（前端请求不得携带任意 base URL）。
 */
@Component
public class SkillMarketGateway {

    private static final Set<String> SOURCES = Set.of("skillhub", "modelscope");

    private final SkillHubGateway skillHub;
    private final ModelScopeSkillGateway modelScope;

    public SkillMarketGateway(SkillHubGateway skillHub, ModelScopeSkillGateway modelScope) {
        this.skillHub = skillHub;
        this.modelScope = modelScope;
    }

    public CapabilityExternalDtos.ExternalSearchResult search(String source, String keyword, int page) {
        return bySource(source).search(keyword, page);
    }

    public CapabilityExternalDtos.ExternalSkillPreview preview(String source, String externalId) {
        return bySource(source).preview(externalId);
    }

    public CapabilityExternalDtos.SkillPackage download(String source, String externalId) {
        return bySource(source).download(externalId);
    }

    /** 上游图标地址（同步下载用；缺失返回 null，下载失败由同步侧按 warning 处理）。 */
    public String iconUrl(String source, String externalId) {
        return bySource(source).iconUrl(externalId);
    }

    private Gateway bySource(String source) {
        String normalized = source == null ? "" : source.toLowerCase(Locale.ROOT);
        return switch (normalized) {
            case "skillhub" -> skillHub;
            case "modelscope" -> modelScope;
            default -> throw new ApiException(
                    com.uwork.server.common.ApiError.CAPABILITY_EXTERNAL_SOURCE_UNAVAILABLE,
                    HttpStatus.BAD_REQUEST,
                    "来源不支持：" + (source == null ? "" : source));
        };
    }

    /** 网关公共形态（供门面与同步服务检索）。 */
    public interface Gateway {
        String source();

        CapabilityExternalDtos.ExternalSearchResult search(String keyword, int page);

        CapabilityExternalDtos.ExternalSkillPreview preview(String externalId);

        CapabilityExternalDtos.SkillPackage download(String externalId);

        /** 上游图标地址（同步落本地注册表用；仅服务端内部消费，不进 API 响应）。 */
        String iconUrl(String externalId);
    }

    /** source 白名单（控制台类型映射同源）。 */
    public static Map<String, String> sourceLabels() {
        return Map.of("skillhub", "SkillHub", "modelscope", "魔搭");
    }
}
