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
 * capability_id/kind/version/display_name/icon_key/source/permissions，组件清单只写 plugin.json。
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
            String iconKey,
            Map<String, Object> source,
            List<String> permissions,
            String skillMarkdown) {
        Map<String, Object> manifest = baseManifest(
                capabilityId, "skill", version, displayName, iconKey, source, permissions);
        return zipOf(Map.of(
                "capability.json", toJson(manifest),
                "SKILL.md", skillMarkdown == null ? "" : skillMarkdown));
    }

    /** 连接器包：capability.json＋connector.json（manifest 只含非敏感键；密钥仅 key_ref）。 */
    public byte[] connector(
            String capabilityId,
            String version,
            String displayName,
            String iconKey,
            Map<String, Object> source,
            List<String> permissions,
            Map<String, Object> connectorManifest) {
        Map<String, Object> manifest = baseManifest(
                capabilityId, "connector", version, displayName, iconKey, source, permissions);
        return zipOf(Map.of(
                "capability.json", toJson(manifest),
                "connector.json", connectorManifest == null ? "{}" : toJson(connectorManifest)));
    }

    private Map<String, Object> baseManifest(
            String capabilityId,
            String kind,
            String version,
            String displayName,
            String iconKey,
            Map<String, Object> source,
            List<String> permissions) {
        Map<String, Object> manifest = new LinkedHashMap<>();
        manifest.put("capability_id", capabilityId == null || capabilityId.isBlank()
                ? ShortId.next() : capabilityId);
        manifest.put("kind", kind);
        manifest.put("version", version);
        manifest.put("display_name", displayName);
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
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(out)) {
            for (var entry : entries.entrySet()) {
                zip.putNextEntry(new ZipEntry(entry.getKey()));
                zip.write(entry.getValue().getBytes(StandardCharsets.UTF_8));
                zip.closeEntry();
            }
        } catch (java.io.IOException e) {
            throw new IllegalStateException("能力包 zip 生成失败", e);
        }
        return out.toByteArray();
    }
}
