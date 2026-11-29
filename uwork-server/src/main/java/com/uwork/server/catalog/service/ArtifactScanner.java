package com.uwork.server.catalog.service;

import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 制品结构校验（P-6，如实披露口径：结构校验，非内容级恶意代码扫描；安装器侧执行归阶段 5）。
 * 三分类（§3.17 登记）：缺清单 CAPABILITY_MANIFEST_MISSING／清单字段非法 CAPABILITY_MANIFEST_INVALID／
 * 含符号链接 CAPABILITY_SYMLINK_FOUND（HAZARD-11 制品侧、§3.6 保留不变）；
 * 另含深路径与解压尺寸阈值（未登记专属码，按参数非法 400 拒绝）。
 * 清单 schema（值级实现口径）：根 manifest.json 必含 kind/name/version；kind 须与能力一致；
 * 插件须含 components（skills[]/connectors[]，元素含 id 与 version_range）——组件声明一致性结构校验。
 */
@Component
public class ArtifactScanner {

    private static final long MAX_UNCOMPRESSED_BYTES = 200L * 1024 * 1024; // 200MB【示例阈值】
    private static final int MAX_ENTRY_COUNT = 10_000;
    private static final int MAX_PATH_DEPTH = 32;

    private final ObjectMapper mapper;

    public ArtifactScanner(ObjectMapper mapper) {
        this.mapper = mapper;
    }

    public record ScanResult(String manifestJson, long entryCount, long uncompressedBytes) {}

    /** 扫描并返回规范化清单（附扫描结论 uwork_scan 节；违规即抛对应错误码）。 */
    public ScanResult scan(byte[] archive, String expectedKind) {
        String manifest = null;
        long totalBytes = 0;
        int entries = 0;
        Map<String, Long> externalAttributes = externalAttributesByEntry(archive);
        try (ZipInputStream zip = new ZipInputStream(new ByteArrayInputStream(archive))) {
            ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                entries++;
                if (entries > MAX_ENTRY_COUNT) {
                    throw new IllegalArgumentException("制品条目数超过阈值：" + MAX_ENTRY_COUNT);
                }
                String name = entry.getName();
                if (name.contains("..") || name.startsWith("/")) {
                    throw new IllegalArgumentException("制品含越界路径条目：" + name);
                }
                if (name.split("/").length > MAX_PATH_DEPTH) {
                    throw new IllegalArgumentException("制品条目路径深度超过阈值：" + name);
                }
                // 符号链接位（外部属性高 16 位 Unix mode；§3.6「制品含符号链接即拒」保留不变）
                long extAttr = externalAttributes.getOrDefault(name, 0L);
                if (((extAttr >>> 16) & 0xF000) == 0xA000L) {
                    throw new ApiException(
                            ApiError.CAPABILITY_SYMLINK_FOUND,
                            HttpStatus.BAD_REQUEST,
                            "制品含符号链接，拒绝上架：" + name);
                }
                // T11 制品-1：按块读取逐块检查（单条目不积累到 byte[] 才检查）；累计超限读取期间拒绝
                byte[] chunk = new byte[8192];
                java.io.ByteArrayOutputStream manifestBytes =
                        name.equals("manifest.json") ? new java.io.ByteArrayOutputStream() : null;
                int read;
                while ((read = zip.read(chunk)) > 0) {
                    totalBytes += read;
                    if (totalBytes > MAX_UNCOMPRESSED_BYTES) {
                        throw new IllegalArgumentException("制品解压尺寸超过阈值（200MB）");
                    }
                    if (manifestBytes != null) {
                        // 仅有界保留清单（§3.6）：manifest 累积上限 8MB（技术安全界，超限拒绝）
                        if (manifestBytes.size() + read > 8L * 1024 * 1024) {
                            throw new IllegalArgumentException("制品清单 manifest.json 超过 8MB");
                        }
                        manifestBytes.write(chunk, 0, read);
                    }
                }
                if (manifestBytes != null) {
                    manifest = manifestBytes.toString(StandardCharsets.UTF_8);
                }
            }
        } catch (IOException e) {
            throw new IllegalArgumentException("制品 zip 结构无法解析：" + e.getMessage());
        }
        if (manifest == null) {
            throw new ApiException(
                    ApiError.CAPABILITY_MANIFEST_MISSING,
                    HttpStatus.BAD_REQUEST,
                    "制品缺少根目录清单 manifest.json");
        }
        JsonNode parsed = parseManifest(manifest, expectedKind);
        Map<String, Object> enriched = new LinkedHashMap<>();
        parsed.propertyNames().forEach(key -> enriched.put(key, wrap(parsed.path(key))));
        Map<String, Object> scan = new LinkedHashMap<>();
        scan.put("verdict", "structural-pass");
        scan.put("checks", List.of("manifest-schema", "symlink", "deep-path", "size-threshold"));
        scan.put("entry_count", entries);
        scan.put("uncompressed_bytes", totalBytes);
        scan.put("note", "结构校验通过（非内容级恶意代码扫描；安装器侧执行归阶段 5）");
        enriched.put("uwork_scan", scan);
        return new ScanResult(toJson(enriched), entries, totalBytes);
    }

    /**
     * 中央目录外部属性读取（JDK 26 已移除 ZipEntry.getUnixMode，故直接解析；
     * 阈值内不触发 ZIP64，遇到 ZIP64 EOCD 按 zip 结构非法拒绝）。
     */
    static Map<String, Long> externalAttributesByEntry(byte[] archive) {
        Map<String, Long> result = new LinkedHashMap<>();
        int eocd = -1;
        for (int i = archive.length - 22; i >= Math.max(0, archive.length - 66_000); i--) {
            if (getInt(archive, i) == 0x06054b50) {
                eocd = i;
                break;
            }
        }
        if (eocd < 0) {
            throw new IllegalArgumentException("制品 zip 缺少中央目录（或为 ZIP64，超出支持范围）");
        }
        int count = Short.toUnsignedInt((short) getInt16(archive, eocd + 10));
        int offset = getInt(archive, eocd + 16);
        for (int i = 0; i < count; i++) {
            if (offset + 46 > archive.length || getInt(archive, offset) != 0x02014b50) {
                throw new IllegalArgumentException("制品 zip 中央目录损坏");
            }
            int nameLength = getInt16(archive, offset + 28);
            long externalAttributes = getInt(archive, offset + 38) & 0xFFFFFFFFL;
            String name = new String(archive, offset + 46, nameLength, StandardCharsets.UTF_8);
            result.put(name, externalAttributes);
            offset += 46 + nameLength + getInt16(archive, offset + 30) + getInt16(archive, offset + 32);
        }
        return result;
    }

    private static int getInt(byte[] bytes, int offset) {
        return (bytes[offset] & 0xFF) | (bytes[offset + 1] & 0xFF) << 8
                | (bytes[offset + 2] & 0xFF) << 16 | (bytes[offset + 3] & 0xFF) << 24;
    }

    private static int getInt16(byte[] bytes, int offset) {
        return (bytes[offset] & 0xFF) | (bytes[offset + 1] & 0xFF) << 8;
    }

    private JsonNode parseManifest(String manifest, String expectedKind) {
        JsonNode root;
        try {
            root = mapper.readTree(manifest);
        } catch (Exception e) {
            throw invalid("manifest.json 不是合法 JSON");
        }
        if (!root.isObject()) {
            throw invalid("manifest.json 必须是 JSON 对象");
        }
        for (String field : List.of("kind", "name", "version")) {
            if (!root.path(field).isTextual() || root.path(field).asString().isBlank()) {
                throw invalid("manifest.json 缺必填字段或非字符串：" + field);
            }
        }
        if (!root.path("kind").asString().equals(expectedKind)) {
            throw invalid("manifest.json kind 与能力 kind 不一致：" + root.path("kind").asString());
        }
        if (!root.path("version").asString().matches("[0-9]+\\.[0-9]+\\.[0-9]+(-[0-9A-Za-z.-]+)?")) {
            throw invalid("manifest.json version 须为语义化版本（如 1.2.0）");
        }
        if ("plugin".equals(expectedKind)) {
            JsonNode components = root.path("components");
            if (!components.isObject()) {
                throw invalid("插件 manifest.json 必须含 components 对象（skills[]/connectors[]）");
            }
            for (String group : List.of("skills", "connectors")) {
                JsonNode list = components.path(group);
                if (!list.isArray()) {
                    throw invalid("插件 components." + group + " 必须是数组");
                }
                list.forEach(item -> {
                    if (!item.path("id").isTextual() || item.path("id").asString().isBlank()) {
                        throw invalid("插件组件声明缺 id：" + group);
                    }
                    if (!item.path("version_range").isTextual()) {
                        throw invalid("插件组件声明缺 version_range：" + group);
                    }
                });
            }
        }
        return root;
    }

    private static ApiException invalid(String reason) {
        return new ApiException(ApiError.CAPABILITY_MANIFEST_INVALID, HttpStatus.BAD_REQUEST,
                "制品清单非法：" + reason);
    }

    private Object wrap(JsonNode node) {
        try {
            return mapper.convertValue(node, Object.class);
        } catch (Exception e) {
            return node.toString();
        }
    }

    private String toJson(Map<String, Object> value) {
        try {
            return mapper.writeValueAsString(value);
        } catch (Exception e) {
            throw new IllegalStateException("清单序列化失败", e);
        }
    }
}
