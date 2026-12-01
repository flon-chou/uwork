package com.uwork.server.catalog.dto;

import java.util.List;
import java.util.Map;

/**
 * 外部能力目录与导入 DTO（§3.17 目标契约；第三方技能搜索/预览/同步与 MCP 导入共用）。
 * 请求只含非敏感元数据；响应不含凭证值，icon_key 只回传本地白名单键而非远程图片。
 */
public final class CapabilityExternalDtos {

    private CapabilityExternalDtos() {}

    /** 外部技能目录条目（搜索/预览共用；exists＝本库同来源 external_id 已存在）。 */
    public record ExternalSkillItem(
            String source,
            String externalId,
            String displayName,
            String publisher,
            String version,
            String summary,
            String license,
            String iconKey,
            boolean exists) {}

    /** 外部技能搜索结果（keyword/page 原样回显）。 */
    public record ExternalSearchResult(
            String source, String keyword, int page, long total, List<ExternalSkillItem> items) {}

    /** 外部技能预览（SKILL.md 原文由前端净化后渲染）。 */
    public record ExternalSkillPreview(
            String source,
            String externalId,
            String displayName,
            String publisher,
            String version,
            String license,
            String iconKey,
            String skillMarkdown,
            Map<String, Object> rawSource) {}

    /** 外部技能下载包（zip 原始字节＋转换所需元数据）。 */
    public record SkillPackage(
            String externalId,
            String displayName,
            String version,
            String license,
            String iconKey,
            String skillMarkdown,
            Map<String, Object> source,
            byte[] archive) {}

    /** 外部 MCP 目录条目（魔搭 MCP 广场；configAvailable＝存在权威 stdio 配置）。 */
    public record ExternalMcpItem(
            String publisher,
            String displayName,
            String summary,
            String license,
            String iconKey,
            List<String> envKeys,
            int toolCount,
            boolean configAvailable,
            boolean exists) {}

    /** 外部 MCP 搜索结果。 */
    public record ExternalMcpSearchResult(
            String keyword, int page, long total, List<ExternalMcpItem> items) {}

    /** 外部 MCP 预览（Readme 原文由前端净化后渲染；stdio 配置摘要）。 */
    public record ExternalMcpPreview(
            String publisher,
            String displayName,
            String summary,
            String license,
            String iconKey,
            String readme,
            String command,
            List<String> args,
            List<String> envKeys,
            Map<String, Object> rawSource) {}
}
