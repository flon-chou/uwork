package com.uwork.server.catalog.service;

import com.uwork.server.common.ShortId;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.springframework.stereotype.Component;
import tools.jackson.databind.ObjectMapper;

/**
 * UWork 能力包生成器（§3.17 能力包唯一契约）：只生成 capability.json＋类型入口文件
 * （skill→SKILL.md、connector→connector.json）；capability.json 含
 * capability_id/kind/version/display_name/icon_key/source/permissions，可选 summary
 * （作者声明面，空白不写该键），组件清单只写 plugin.json。
 * 第三方同步/导入经本生成器转换为统一包字节，再交 uploadBytes 复用扫描/签名/draft 链路。
 */
@Component
public class CapabilityPackageBuilder {

    private final ObjectMapper mapper;

    public CapabilityPackageBuilder(ObjectMapper mapper) {
        this.mapper = mapper;
    }

    /** 技能包：capability.json＋SKILL.md。 */
    public byte[] skill(
            String capabilityId,
            String version,
            String displayName,
            String summary,
            String iconKey,
            Map<String, Object> source,
            List<String> permissions,
            String skillMarkdown) {
        return skill(capabilityId, version, displayName, summary, iconKey, source, permissions,
                skillMarkdown, Map.of());
    }

    /**
     * 技能包（含草稿工作区资源）：extraFiles 为工作区相对路径→内容（scripts/references/assets 等），
     * 原样保留目录结构；capability.json 与 SKILL.md 为保留键不可覆盖。资源清零的场景传空表即可。
     */
    public byte[] skill(
            String capabilityId,
            String version,
            String displayName,
            String summary,
            String iconKey,
            Map<String, Object> source,
            List<String> permissions,
            String skillMarkdown,
            Map<String, byte[]> extraFiles) {
        Map<String, Object> manifest = baseManifest(
                capabilityId, "skill", version, displayName, summary, iconKey, source, permissions);
        Map<String, byte[]> entries = new LinkedHashMap<>();
        entries.put("capability.json", toJson(manifest).getBytes(StandardCharsets.UTF_8));
        entries.put("SKILL.md", (skillMarkdown == null ? "" : skillMarkdown)
                .getBytes(StandardCharsets.UTF_8));
        if (extraFiles != null) {
            for (Map.Entry<String, byte[]> file : extraFiles.entrySet()) {
                if ("capability.json".equals(file.getKey()) || "SKILL.md".equals(file.getKey())) {
                    continue;
                }
                entries.put(file.getKey(), file.getValue());
            }
        }
        return zipOfBytes(entries);
    }

    /** 连接器包：capability.json＋connector.json（manifest 只含非敏感键；密钥仅 key_ref）。 */
    public byte[] connector(
            String capabilityId,
            String version,
            String displayName,
            String summary,
            String iconKey,
            Map<String, Object> source,
            List<String> permissions,
            Map<String, Object> connectorManifest) {
        Map<String, Object> manifest = baseManifest(
                capabilityId, "connector", version, displayName, summary, iconKey, source,
                permissions);
        return zipOf(Map.of(
                "capability.json", toJson(manifest),
                "connector.json", connectorManifest == null ? "{}" : toJson(connectorManifest)));
    }

    /**
     * 插件标准容器包（Agent Plugins 1.1.0，§3.20.1）：capability.json（治理权威）＋plugin.json
     * 标准闭包＋固定位 skills/<name>/... 与 mcp.json（files 中传入，保留键不可覆盖）。
     */
    public byte[] plugin(
            String capabilityId,
            String version,
            String displayName,
            String summary,
            String iconKey,
            Map<String, Object> source,
            List<String> permissions,
            String pluginName,
            Map<String, Object> extensions,
            Map<String, byte[]> files) {
        if (pluginName == null || pluginName.isBlank()) {
            throw new IllegalArgumentException("插件标准容器缺 plugin.json name");
        }
        Map<String, Object> manifest = baseManifest(
                capabilityId, "plugin", version, displayName, summary, iconKey, source,
                permissions);
        Map<String, Object> plugin = new LinkedHashMap<>();
        plugin.put("$schema", "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json");
        plugin.put("name", pluginName);
        plugin.put("version", version);
        plugin.put("displayName", displayName);
        if (extensions != null && !extensions.isEmpty()) {
            plugin.put("extensions", extensions);
        }
        Map<String, byte[]> entries = new java.util.TreeMap<>();
        if (files != null) {
            entries.putAll(files);
        }
        entries.remove("capability.json");
        entries.remove("plugin.json");
        entries.put("capability.json", toJson(manifest).getBytes(StandardCharsets.UTF_8));
        entries.put("plugin.json", toJson(plugin).getBytes(StandardCharsets.UTF_8));
        return zipOfBytes(new LinkedHashMap<>(entries));
    }

    private Map<String, Object> baseManifest(
            String capabilityId,
            String kind,
            String version,
            String displayName,
            String summary,
            String iconKey,
            Map<String, Object> source,
            List<String> permissions) {
        Map<String, Object> manifest = new LinkedHashMap<>();
        manifest.put("capability_id", capabilityId == null || capabilityId.isBlank()
                ? ShortId.next() : capabilityId);
        manifest.put("kind", kind);
        manifest.put("version", version);
        manifest.put("display_name", displayName);
        // summary 为作者声明面（C3/D9）：空白不写该键；值与调用方写入 DB 的口径一致
        if (summary != null && !summary.isBlank()) {
            manifest.put("summary", summary);
        }
        if (iconKey != null && !iconKey.isBlank()) {
            manifest.put("icon_key", iconKey);
        }
        if (source != null && !source.isEmpty()) {
            manifest.put("source", source);
        }
        manifest.put("permissions", permissions == null ? List.of() : permissions);
        return manifest;
    }

    private String toJson(Object value) {
        try {
            return mapper.writeValueAsString(value);
        } catch (Exception e) {
            throw new IllegalStateException("能力包清单序列化失败", e);
        }
    }

    private static byte[] zipOf(Map<String, String> entries) {
        Map<String, byte[]> encoded = new LinkedHashMap<>();
        entries.forEach((key, value) -> encoded.put(key, value.getBytes(StandardCharsets.UTF_8)));
        return zipOfBytes(encoded);
    }

    private static byte[] zipOfBytes(Map<String, byte[]> entries) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(out)) {
            for (var entry : entries.entrySet()) {
                zip.putNextEntry(new ZipEntry(entry.getKey()));
                zip.write(entry.getValue());
                zip.closeEntry();
            }
        } catch (java.io.IOException e) {
            throw new IllegalStateException("能力包 zip 生成失败", e);
        }
        return out.toByteArray();
    }
}
