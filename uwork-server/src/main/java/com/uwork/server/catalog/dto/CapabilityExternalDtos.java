package com.uwork.server.catalog.dto;

import com.fasterxml.jackson.annotation.JsonIgnore;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 外部能力目录与导入 DTO（§3.17 目标契约；第三方技能搜索/预览/同步与 MCP 导入共用）。
 * 请求只含非敏感元数据；响应不含凭证值，icon_key 只回传本地白名单键而非远程图片。
 */
public final class CapabilityExternalDtos {

    private CapabilityExternalDtos() {}

    /** 外部技能目录条目（搜索/预览共用；exists＝本库同来源 external_id 已存在；
     * downloads＝上游下载/安装量，缺省 0，仅目录行展示）。
     * has_upstream_icon＝上游图标地址非空（未登记条目据此走浏览代理取图，2026-12-05 裁定）。
     * icon_url 为上游图标地址的内部传递字段（搜索预热下载用），绝不出现在 API 响应中。 */
    public record ExternalSkillItem(
            String source,
            String external_id,
            String display_name,
            String publisher,
            String version,
            String summary,
            String license,
            String icon_key,
            boolean exists,
            long downloads,
            boolean has_upstream_icon,
            @JsonIgnore String icon_url) {}

    /** 外部技能搜索结果（keyword/page 原样回显）。 */
    public record ExternalSearchResult(
            String source, String keyword, int page, long total, List<ExternalSkillItem> items) {}

    /** 外部技能预览（SKILL.md 原文由前端净化后渲染）。 */
    public record ExternalSkillPreview(
            String source,
            String external_id,
            String display_name,
            String publisher,
            String version,
            String license,
            String icon_key,
            String skill_md,
            Map<String, Object> rawSource) {}

    /** 外部技能下载包（zip 原始字节＋转换所需元数据）。 */
    public record SkillPackage(
            String external_id,
            String display_name,
            String version,
            String license,
            String icon_key,
            String skill_md,
            Map<String, Object> source,
            byte[] archive) {}

    /** 外部 MCP 目录条目（魔搭 MCP 广场；config_available＝存在权威 stdio 配置；
     * call_count＝上游 CallVolume，缺省 0，仅目录行展示）。
     * has_upstream_icon 同技能条目；icon_url 仅服务端内部消费。 */
    public record ExternalMcpItem(
            String publisher,
            String display_name,
            String summary,
            String license,
            String icon_key,
            List<String> env_keys,
            int tool_count,
            boolean config_available,
            boolean exists,
            long call_count,
            boolean has_upstream_icon,
            @JsonIgnore String icon_url) {}

    /** 外部 MCP 搜索结果。 */
    public record ExternalMcpSearchResult(
            String keyword, int page, long total, List<ExternalMcpItem> items) {}

    /** 外部 MCP 预览（Readme 原文由前端净化后渲染；stdio 配置摘要）。 */
    public record ExternalMcpPreview(
            String publisher,
            String display_name,
            String summary,
            String license,
            String icon_key,
            String readme,
            String command,
            List<String> args,
            List<String> env_keys,
            Map<String, Object> rawSource) {}

    /**
     * 连接器凭证键元数据（§3.17 import/mcp body 增量，D9；US-PLT-02）：只声明键名、header/env 名、
     * 用途、必填、是否密钥与前缀，零凭证值。connector.json 的 credential_keys[] 即本记录的序列化形，
     * 字段名与内核 connector_directory 解析同锚。
     */
    public record ConnectorCredentialKey(
            String key,
            String name,
            String description,
            boolean isRequired,
            boolean isSecret,
            String prefix) {

        /** connector.json 序列化形（键名为契约，勿改）。 */
        public Map<String, Object> toManifest() {
            Map<String, Object> node = new LinkedHashMap<>();
            node.put("key", key);
            node.put("name", name);
            node.put("description", description);
            node.put("isRequired", isRequired);
            node.put("isSecret", isSecret);
            node.put("prefix", prefix);
            return node;
        }
    }
}
