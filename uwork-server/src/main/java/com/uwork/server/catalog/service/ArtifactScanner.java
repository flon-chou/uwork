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
 * 能力包唯一契约（§3.17，2026-12-01 统一）：根清单唯一为 capability.json，必填
 * capability_id/kind/version/display_name，可选 icon_key/source/permissions；入口文件按 §3.3.1
 * （skill→SKILL.md、connector→connector.json、plugin→plugin.json）；插件组件清单固定为 plugin.json
 * （skills[]/connectors[]，元素含 capability_id/version/path/compat_range，与客户端 installer_links.py
 * 同口径），components 不再写回 capability.json。三分类错误码不变：缺清单 CAPABILITY_MANIFEST_MISSING／
 * 清单字段非法或入口缺失 CAPABILITY_MANIFEST_INVALID／含符号链接 CAPABILITY_SYMLINK_FOUND（HAZARD-11）；
 * 另含深路径与解压尺寸阈值（未登记专属码，按参数非法 400 拒绝）。
 */
@Component
public class ArtifactScanner {

    private static final long MAX_UNCOMPRESSED_BYTES = 200L * 1024 * 1024; // 200MB【示例阈值】
    private static final int MAX_ENTRY_COUNT = 10_000;
    private static final int MAX_PATH_DEPTH = 32;
    /** credential_keys[].prefix 长度上限（SEC3 M2；与云生成面/内核解析面同锚，§3.17 D9）。 */
    private static final int MAX_PREFIX_LENGTH = 32;
    /** 入口清单 name 声明上限（V38；与内核解析面同锚）。 */
    private static final int MAX_NAME_LENGTH = 128;
    /** SKILL.md 仅取前 64KB 解析 frontmatter（声明名/派生摘要；不拒绝大文件）。 */
    private static final int SKILL_MD_PREFIX_BYTES = 64 * 1024;
    /** Agent Plugins 1.1.0 标准容器清单标识（§3.20.1；与内核 plugin_manifest 同锚）。 */
    private static final String PLUGIN_SCHEMA_1_1_0 =
            "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json";
    private static final String MCP_SCHEMA_1_1_0 =
            "https://agent-plugins.org/schemas/1.1.0/mcp.schema.json";
    private static final String PLUGIN_NAME_REGEX = "^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$";
    private static final int MAX_PLUGIN_NAME_LENGTH = 64;
    private static final List<String> PLUGIN_STRING_FIELDS = List.of(
            "displayName", "version", "description", "homepage", "repository", "license",
            "privacyPolicyUrl", "termsOfServiceUrl");
    private static final List<String> MCP_TRANSPORTS = List.of("stdio", "streamable-http", "sse");

    /** 类型入口文件（§3.3.1）：kind → 必含的根入口文件名。 */
    private static final Map<String, String> ENTRY_FILES =
            Map.of("skill", "SKILL.md", "connector", "connector.json", "plugin", "plugin.json");

    private final ObjectMapper mapper;
    private final CapabilityIconRegistry iconRegistry;

    public ArtifactScanner(ObjectMapper mapper, CapabilityIconRegistry iconRegistry) {
        this.mapper = mapper;
        this.iconRegistry = iconRegistry;
    }

    /**
     * 扫描结论。requiresCredential＝连接器包内 connector.json 的 env_key_refs/headers_key_refs
     * 任一非空（「需授权」标签唯一后端支撑；插件/技能恒 false）。
     * declaredName/derivedSummary（V38）：入口清单声明名与派生摘要，缺失为 null（不覆盖既有值）。
     */
    public record ScanResult(
            String capabilityJson, long entryCount, long uncompressedBytes, boolean requiresCredential,
            String declaredName, String derivedSummary) {

        /** 既有构造（V38 前的测试与调用点沿用）：无声明名与派生摘要。 */
        public ScanResult(
                String capabilityJson, long entryCount, long uncompressedBytes,
                boolean requiresCredential) {
            this(capabilityJson, entryCount, uncompressedBytes, requiresCredential, null, null);
        }
    }

    /** 扫描并返回规范化清单（附扫描结论 uwork_scan 节；违规即抛对应错误码）。 */
    public ScanResult scan(byte[] archive, String expectedKind) {
        String capabilityJson = null;
        String pluginJson = null;
        String connectorJson = null;
        String mcpJson = null;
        String skillMdPrefix = null;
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
                if ("plugin".equals(expectedKind) && "skills".equals(name)) {
                    throw invalid("skills 须为目录");
                }
                String pluginSkillDir = "plugin".equals(expectedKind)
                        ? pluginSkillDir(name) : null;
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
                java.io.ByteArrayOutputStream bounded =
                        isBoundedEntry(name) ? new java.io.ByteArrayOutputStream() : null;
                java.io.ByteArrayOutputStream skillPrefix =
                        "SKILL.md".equals(name) ? new java.io.ByteArrayOutputStream() : null;
                java.io.ByteArrayOutputStream pluginSkillPrefix =
                        pluginSkillDir != null ? new java.io.ByteArrayOutputStream() : null;
                int read;
                while ((read = zip.read(chunk)) > 0) {
                    totalBytes += read;
                    if (totalBytes > MAX_UNCOMPRESSED_BYTES) {
                        throw new IllegalArgumentException("制品解压尺寸超过阈值（200MB）");
                    }
                    if (bounded != null) {
                        // 仅有界保留清单（§3.6）：capability.json/plugin.json/connector.json/mcp.json 各自累积上限 8MB（技术安全界，超限拒绝）
                        if (bounded.size() + read > 8L * 1024 * 1024) {
                            throw new IllegalArgumentException("制品清单 " + name + " 超过 8MB");
                        }
                        bounded.write(chunk, 0, read);
                    }
                    if (skillPrefix != null && skillPrefix.size() < SKILL_MD_PREFIX_BYTES) {
                        skillPrefix.write(chunk, 0,
                                Math.min(read, SKILL_MD_PREFIX_BYTES - skillPrefix.size()));
                    }
                    if (pluginSkillPrefix != null
                            && pluginSkillPrefix.size() < SKILL_MD_PREFIX_BYTES) {
                        pluginSkillPrefix.write(chunk, 0,
                                Math.min(read, SKILL_MD_PREFIX_BYTES - pluginSkillPrefix.size()));
                    }
                }
                if (pluginSkillPrefix != null) {
                    validatePluginSkill(pluginSkillDir,
                            pluginSkillPrefix.toString(StandardCharsets.UTF_8));
                }
                if (bounded != null) {
                    String content = bounded.toString(StandardCharsets.UTF_8);
                    if (name.equals("capability.json")) {
                        capabilityJson = content;
                    } else if (name.equals("plugin.json")) {
                        pluginJson = content;
                    } else if (name.equals("connector.json")) {
                        connectorJson = content;
                    } else if (name.equals("mcp.json")) {
                        mcpJson = content;
                    }
                }
                if (skillPrefix != null) {
                    skillMdPrefix = skillPrefix.toString(StandardCharsets.UTF_8);
                }
            }
        } catch (IOException e) {
            throw new IllegalArgumentException("制品 zip 结构无法解析：" + e.getMessage());
        }
        if (capabilityJson == null) {
            throw new ApiException(
                    ApiError.CAPABILITY_MANIFEST_MISSING,
                    HttpStatus.BAD_REQUEST,
                    "制品缺少根目录清单 capability.json");
        }
        JsonNode parsed = parseCapabilityJson(capabilityJson, expectedKind);
        String entryFile = ENTRY_FILES.get(expectedKind);
        String declaredName = null;
        String derivedSummary = null;
        if ("plugin".equals(expectedKind)) {
            if (pluginJson == null) {
                throw invalid("制品缺少类型入口文件：plugin.json");
            }
            declaredName = validatePluginManifest(pluginJson);
            if (mcpJson != null) {
                validatePluginMcpJson(mcpJson);
            }
            derivedSummary = capabilitySummary(parsed);
        }
        if (!externalAttributes.containsKey(entryFile)) {
            throw invalid("制品缺少类型入口文件：" + entryFile);
        }
        if ("connector".equals(expectedKind) && connectorJson != null) {
            validateConnectorCredentialPrefixes(connectorJson);
            declaredName = connectorDeclaredName(connectorJson);
            derivedSummary = capabilitySummary(parsed);
        }
        if ("skill".equals(expectedKind)) {
            SkillDraftService.Frontmatter fm = SkillDraftService.parseFrontmatter(skillMdPrefix);
            declaredName = fm.name();
            if (declaredName != null && declaredName.length() > MAX_NAME_LENGTH) {
                throw invalid("SKILL.md frontmatter name 长度须为 1–128");
            }
            derivedSummary = fm.description();
        }
        Map<String, Object> enriched = new LinkedHashMap<>();
        parsed.propertyNames().forEach(key -> enriched.put(key, wrap(parsed.path(key))));
        Map<String, Object> scan = new LinkedHashMap<>();
        scan.put("verdict", "structural-pass");
        scan.put("checks", List.of(
                "capability-schema", "entry-file", "symlink", "deep-path", "size-threshold"));
        scan.put("entry_count", entries);
        scan.put("uncompressed_bytes", totalBytes);
        scan.put("note", "结构校验通过（非内容级恶意代码扫描；安装器侧执行归阶段 5）");
        enriched.put("uwork_scan", scan);
        boolean requiresCredential = "connector".equals(expectedKind) && hasCredentialRefs(connectorJson);
        return new ScanResult(
                toJson(enriched), entries, totalBytes, requiresCredential, declaredName, derivedSummary);
    }

    /** capability.json 作者声明 summary（派生摘要源；缺失或空白为 null）。 */
    private static String capabilitySummary(JsonNode capabilityJson) {
        JsonNode node = capabilityJson.path("summary");
        if (node.isMissingNode() || node.isNull() || !node.isTextual()) {
            return null;
        }
        String summary = node.asString().trim();
        return summary.isEmpty() ? null : summary;
    }

    /** connector.json 可选 name 声明（存在须字符串/非空/≤128，否则 CAPABILITY_MANIFEST_INVALID）；非法 JSON 不在此面拒绝。 */
    private String connectorDeclaredName(String connectorJson) {
        JsonNode root;
        try {
            root = mapper.readTree(connectorJson);
        } catch (Exception e) {
            return null;
        }
        return optionalName(root, "connector.json");
    }

    /** 入口 json 可选 name（null/缺失＝回退 display_name；存在须非空字符串且 ≤128）。 */
    private static String optionalName(JsonNode root, String file) {
        JsonNode node = root.path("name");
        if (node.isMissingNode() || node.isNull()) {
            return null;
        }
        if (!node.isTextual()) {
            throw invalid(file + " name 须为字符串");
        }
        String name = node.asString().trim();
        if (name.isEmpty() || name.length() > MAX_NAME_LENGTH) {
            throw invalid(file + " name 须非空且 ≤128 字符");
        }
        return name;
    }

    /**
     * connector.json 的 env_key_refs/headers_key_refs 任一非空＝需授权（清单非法不在此拦截，
     * 按无 key_ref 处理）。形态兼容：C1 起服务端生成为 name→key_ref 映射（对象），
     * 既有制品可能为遗留数组——两种非空容器均计入（2026-12-02 C1 契约修复配套）。
     */
    private boolean hasCredentialRefs(String connectorJson) {
        if (connectorJson == null) {
            return false;
        }
        try {
            JsonNode root = mapper.readTree(connectorJson);
            return nonEmptyContainer(root.path("env_key_refs"))
                    || nonEmptyContainer(root.path("headers_key_refs"));
        } catch (Exception e) {
            return false;
        }
    }

    private static boolean nonEmptyContainer(JsonNode node) {
        return (node.isArray() || node.isObject()) && node.size() > 0;
    }

    /**
     * connector.json 的 credential_keys[].prefix 同锚校验（SEC3 M2；§3.17 D9）：
     * 仅可见 ASCII（0x20–0x7E，拒绝 CR/LF 等控制字符）且长度 ≤32，与内核解析面
     * （connector_directory）同判据；非法制品拒入库 CAPABILITY_MANIFEST_INVALID。
     * 非字符串前缀同样拒绝；credential_keys 非数组时不在本检查面越权判定。
     */
    private void validateConnectorCredentialPrefixes(String connectorJson) {
        JsonNode root;
        try {
            root = mapper.readTree(connectorJson);
        } catch (Exception e) {
            return; // 非法 JSON 由安装/解析面拒绝，本检查只做前缀同锚
        }
        JsonNode keys = root.path("credential_keys");
        if (!keys.isArray()) {
            return;
        }
        for (JsonNode item : keys) {
            JsonNode prefixNode = item.path("prefix");
            if (prefixNode.isMissingNode() || prefixNode.isNull()) {
                continue;
            }
            if (!prefixNode.isTextual()) {
                throw invalid("connector.json credential_keys[].prefix 须为字符串");
            }
            String prefix = prefixNode.asString();
            if (prefix.length() > MAX_PREFIX_LENGTH
                    || prefix.chars().anyMatch(ch -> ch < 0x20 || ch > 0x7E)) {
                throw invalid("connector.json credential_keys[].prefix 非法（仅可见 ASCII 且 ≤32 字符）");
            }
        }
    }

    /** capability.json、plugin.json、connector.json 与 mcp.json 受 8MB 有界保留（其余条目仅流式计数）。 */
    private static boolean isBoundedEntry(String name) {
        return name.equals("capability.json")
                || name.equals("plugin.json")
                || name.equals("connector.json")
                || name.equals("mcp.json");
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

    private JsonNode parseCapabilityJson(String manifest, String expectedKind) {
        JsonNode root;
        try {
            root = mapper.readTree(manifest);
        } catch (Exception e) {
            throw invalid("capability.json 不是合法 JSON");
        }
        if (!root.isObject()) {
            throw invalid("capability.json 必须是 JSON 对象");
        }
        for (String field : List.of("capability_id", "kind", "version", "display_name")) {
            if (!root.path(field).isTextual() || root.path(field).asString().isBlank()) {
                throw invalid("capability.json 缺必填字段或非字符串：" + field);
            }
        }
        if (!root.path("capability_id").asString().matches("[a-z2-7]{12}")) {
            throw invalid("capability.json capability_id 须为 12 位小写字母与数字 2-7（如 skaaaaaaaaaa）");
        }
        if (!root.path("kind").asString().equals(expectedKind)) {
            throw invalid("capability.json kind 与能力 kind 不一致：" + root.path("kind").asString());
        }
        if (!root.path("version").asString().matches("[0-9]+\\.[0-9]+\\.[0-9]+(-[0-9A-Za-z.-]+)?")) {
            throw invalid("capability.json version 须为语义化版本（如 1.2.0）");
        }
        String displayName = root.path("display_name").asString();
        if (displayName.length() > 128) {
            throw invalid("capability.json display_name 长度须为 1–128");
        }
        if (root.hasNonNull("icon_key")
                && !iconRegistry.isValid(root.path("icon_key").asString())) {
            throw new ApiException(
                    ApiError.CAPABILITY_ICON_KEY_INVALID,
                    HttpStatus.BAD_REQUEST,
                    "capability.json icon_key 不在本地图标注册表：" + root.path("icon_key").asString());
        }
        if (root.hasNonNull("source")) {
            JsonNode source = root.path("source");
            if (!source.isObject()
                    || !source.path("type").isTextual()
                    || source.path("type").asString().isBlank()
                    || !source.path("external_id").isTextual()
                    || source.path("external_id").asString().isBlank()) {
                throw invalid("capability.json source 须为对象且 type/external_id 非空");
            }
        }
        return root;
    }

    /** 标准固定位技能标记：skills/<name>/SKILL.md 返回技能目录名，其余返回 null。 */
    private static String pluginSkillDir(String entryName) {
        String[] parts = entryName.split("/", -1);
        if (parts.length == 3 && "skills".equals(parts[0]) && !parts[1].isEmpty()
                && "SKILL.md".equals(parts[2])) {
            return parts[1];
        }
        return null;
    }

    /** 标准固定位技能校验（与内核 plugin_manifest 同锚）：name 与目录同名、description 必填。 */
    private static void validatePluginSkill(String dirName, String skillMdPrefix) {
        SkillDraftService.Frontmatter fm = SkillDraftService.parseFrontmatter(skillMdPrefix);
        if (!fm.hasFrontmatter()) {
            throw invalid("SKILL.md 缺 frontmatter：" + dirName);
        }
        if (!dirName.equals(fm.name())) {
            throw invalid("技能 name 须与目录同名：" + dirName);
        }
        if (fm.description() == null || fm.description().isBlank()) {
            throw invalid("技能缺 description：" + dirName);
        }
    }

    /** 标准 plugin.json 闭包校验（Agent Plugins 1.1.0；未知顶层字段忽略，其余违例致命）。 */
    private String validatePluginManifest(String pluginJson) {
        JsonNode root;
        try {
            root = mapper.readTree(pluginJson);
        } catch (Exception e) {
            throw invalid("plugin.json 不是合法 JSON");
        }
        if (!root.isObject()) {
            throw invalid("plugin.json 必须是 JSON 对象");
        }
        if (!PLUGIN_SCHEMA_1_1_0.equals(textOrNull(root.path("$schema")))) {
            throw invalid("plugin.json $schema 须为 1.1.0 规范标识");
        }
        JsonNode nameNode = root.path("name");
        if (!nameNode.isTextual() || !validPluginName(nameNode.asString())) {
            throw invalid("plugin.json name 非法");
        }
        JsonNode author = root.path("author");
        if (!author.isMissingNode() && !author.isNull() && !author.isObject()) {
            throw invalid("plugin.json author 须为对象");
        }
        for (String field : PLUGIN_STRING_FIELDS) {
            JsonNode value = root.path(field);
            if (!value.isMissingNode() && !value.isNull() && !value.isTextual()) {
                throw invalid("plugin.json " + field + " 须为字符串");
            }
        }
        JsonNode keywords = root.path("keywords");
        if (!keywords.isMissingNode() && !keywords.isNull()) {
            if (!keywords.isArray()) {
                throw invalid("plugin.json keywords 须为字符串数组");
            }
            for (JsonNode item : keywords) {
                if (!item.isTextual()) {
                    throw invalid("plugin.json keywords 须为字符串数组");
                }
            }
        }
        JsonNode extensions = root.path("extensions");
        if (!extensions.isMissingNode() && !extensions.isNull()) {
            if (!extensions.isObject()) {
                throw invalid("plugin.json extensions 须为对象");
            }
            JsonNode namespace = extensions.path("com.uwork");
            if (!namespace.isMissingNode() && !namespace.isNull()) {
                if (!namespace.isObject()) {
                    throw invalid("plugin.json extensions.com.uwork 须为对象");
                }
                validateComponentCompat(namespace.path("component_compat"));
            }
        }
        return nameNode.asString();
    }

    private static void validateComponentCompat(JsonNode compat) {
        if (compat.isMissingNode() || compat.isNull()) {
            return;
        }
        if (!compat.isObject()) {
            throw invalid("plugin.json component_compat 须为对象映射");
        }
        for (String key : compat.propertyNames()) {
            if (!key.matches("^(skill|connector):.+$") || !compat.path(key).isTextual()) {
                throw invalid("plugin.json component_compat 项非法：" + key);
            }
        }
    }

    private static boolean validPluginName(String name) {
        return name.length() >= 1 && name.length() <= MAX_PLUGIN_NAME_LENGTH
                && name.matches(PLUGIN_NAME_REGEX)
                && !name.contains("--") && !name.contains("..");
    }

    /** 标准固定位 mcp.json 校验（$schema 1.1.0、mcpServers 对象、每项显式 type 与命令/URL）。 */
    private void validatePluginMcpJson(String mcpJson) {
        JsonNode root;
        try {
            root = mapper.readTree(mcpJson);
        } catch (Exception e) {
            throw invalid("mcp.json 不是合法 JSON");
        }
        if (!root.isObject()) {
            throw invalid("mcp.json 必须是 JSON 对象");
        }
        if (!MCP_SCHEMA_1_1_0.equals(textOrNull(root.path("$schema")))) {
            throw invalid("mcp.json $schema 须为 1.1.0 规范标识");
        }
        JsonNode servers = root.path("mcpServers");
        if (!servers.isObject()) {
            throw invalid("mcp.json 缺 mcpServers 对象");
        }
        for (String server : servers.propertyNames()) {
            JsonNode config = servers.path(server);
            if (server.isBlank() || !config.isObject()) {
                throw invalid("MCP server 配置非法：" + server);
            }
            String transport = textOrNull(config.path("type"));
            if (transport == null || !MCP_TRANSPORTS.contains(transport)) {
                throw invalid("MCP server " + server + " type 非法");
            }
            if ("stdio".equals(transport)) {
                String command = textOrNull(config.path("command"));
                if (command == null || command.isBlank()) {
                    throw invalid("MCP server " + server + " 缺 command");
                }
            } else {
                String url = textOrNull(config.path("url"));
                if (url == null || !(url.startsWith("http://") || url.startsWith("https://"))) {
                    throw invalid("MCP server " + server + " url 非法");
                }
            }
        }
    }

    private static String textOrNull(JsonNode node) {
        return node != null && node.isTextual() ? node.asString() : null;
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
