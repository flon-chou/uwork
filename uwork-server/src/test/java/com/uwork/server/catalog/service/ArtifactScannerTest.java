package com.uwork.server.catalog.service;

import com.uwork.server.catalog.service.ArtifactScanner;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.ObjectMapper;

/** 制品结构扫描（T11 制品-1＋T2 统一 capability.json 契约）：分块读取逐块检查、超限读取期间拒绝、受限子进程内存稳定。 */
class ArtifactScannerTest {

    private final ArtifactScanner scanner =
            new ArtifactScanner(new ObjectMapper(), new CapabilityIconRegistry());

    private static byte[] zipOf(java.util.Map<String, String> entries) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(out)) {
            for (var entry : entries.entrySet()) {
                zip.putNextEntry(new ZipEntry(entry.getKey()));
                zip.write(entry.getValue().getBytes(StandardCharsets.UTF_8));
            }
        }
        return out.toByteArray();
    }

    private static String capabilityJson(String kind, String version) {
        return "{\"capability_id\":\"skaaaaaaaaaa\",\"kind\":\"" + kind
                + "\",\"version\":\"" + version + "\",\"display_name\":\"demo\"}";
    }

    /** 单条目即超限（zip 炸弹）：读取期间拒绝（不解压完才检查）。 */
    @Test
    void singleOversizedEntryRejectedDuringRead() throws Exception {
        // ~300MB 的零字节序列压缩后极小（解压炸弹形态）
        byte[] bomb = zipOf(java.util.Map.of(
                "capability.json", capabilityJson("skill", "1.0.0"),
                "SKILL.md", "# demo",
                "data/blob.bin", "0".repeat(300 * 1024 * 1024)));
        long startedAt = System.currentTimeMillis();
        assertThatThrownBy(() -> scanner.scan(bomb, "skill"))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("超过阈值");
        // 读取期间拒绝：不应解压完整 300MB（I/O 上限时远小于全量解压耗时）
        assertThat(System.currentTimeMillis() - startedAt).isLessThan(20_000);
    }

    /** 多条目累计超限同样读取期间拒绝。 */
    @Test
    void cumulativeOverflowRejectedDuringRead() throws Exception {
        java.util.Map<String, String> entries = new java.util.LinkedHashMap<>();
        entries.put("capability.json", capabilityJson("skill", "1.0.0"));
        entries.put("SKILL.md", "# demo");
        for (int i = 0; i < 40; i++) {
            entries.put("data/file-" + i + ".bin", "7".repeat(8 * 1024 * 1024)); // 累计 320MB
        }
        byte[] archive = zipOf(entries);
        assertThatThrownBy(() -> scanner.scan(archive, "skill"))
                .hasMessageContaining("超过阈值");
    }

    @Test
    void deepPathAndSymlinkRejected() throws Exception {
        StringBuilder deep = new StringBuilder();
        for (int i = 0; i < 40; i++) {
            deep.append("d").append(i).append('/');
        }
        deep.append("leaf.txt");
        assertThatThrownBy(() -> scanner.scan(zipOf(java.util.Map.of(
                        "capability.json", capabilityJson("skill", "1.0.0"),
                        "SKILL.md", "# demo", deep.toString(), "x")),
                "skill"))
                .hasMessageContaining("深度");
        assertThatThrownBy(() -> scanner.scan(zipOf(java.util.Map.of(
                        "capability.json", capabilityJson("skill", "1.0.0"),
                        "SKILL.md", "# demo", "../escape.txt", "x")),
                "skill"))
                .hasMessageContaining("越界路径");
    }

    @Test
    void corruptCentralDirectoryRejected() throws Exception {
        byte[] archive = zipOf(java.util.Map.of(
                "capability.json", capabilityJson("skill", "1.0.0"), "SKILL.md", "# demo"));
        // 破坏中央目录签名区
        for (int i = archive.length - 40; i < archive.length; i++) {
            archive[i] = 0x11;
        }
        assertThatThrownBy(() -> scanner.scan(archive, "skill"))
                .hasMessageContaining("中央目录");
    }

    @Test
    void manifestMissingOrKindMismatchRejected() throws Exception {
        assertThatThrownBy(() -> scanner.scan(zipOf(java.util.Map.of("readme", "x")), "skill"))
                .hasMessageContaining("capability.json");
        assertThatThrownBy(() -> scanner.scan(
                zipOf(java.util.Map.of("capability.json", capabilityJson("plugin", "1.0.0"))),
                "skill"))
                .hasMessageContaining("kind");
    }

    /** T2 统一契约：缺 capability.json 与缺类型入口文件分别拒绝。 */
    @Test
    void requiresCapabilityJsonAndTypeEntryFile() throws Exception {
        byte[] missing = zipOf(java.util.Map.of("SKILL.md", "# demo"));
        assertThatThrownBy(() -> scanner.scan(missing, "skill"))
                .hasMessageContaining("capability.json");

        byte[] noEntry = zipOf(java.util.Map.of("capability.json", capabilityJson("skill", "1.0.0")));
        assertThatThrownBy(() -> scanner.scan(noEntry, "skill"))
                .hasMessageContaining("SKILL.md");

        byte[] connectorNoEntry =
                zipOf(java.util.Map.of("capability.json", capabilityJson("connector", "1.0.0")));
        assertThatThrownBy(() -> scanner.scan(connectorNoEntry, "connector"))
                .hasMessageContaining("connector.json");
    }

    /** T2：capability_id 格式与 icon_key 白名单校验。 */
    @Test
    void capabilityIdAndIconKeyValidated() throws Exception {
        String badId = "{\"capability_id\":\"SK-123!\",\"kind\":\"skill\",\"version\":\"1.0.0\","
                + "\"display_name\":\"demo\"}";
        assertThatThrownBy(() -> scanner.scan(
                zipOf(java.util.Map.of("capability.json", badId, "SKILL.md", "# demo")), "skill"))
                .hasMessageContaining("capability_id");

        String badIcon = "{\"capability_id\":\"skaaaaaaaaaa\",\"kind\":\"skill\",\"version\":\"1.0.0\","
                + "\"display_name\":\"demo\",\"icon_key\":\"http://evil/x.png\"}";
        assertThatThrownBy(() -> scanner.scan(
                zipOf(java.util.Map.of("capability.json", badIcon, "SKILL.md", "# demo")), "skill"))
                .hasMessageContaining("icon_key");

        String badSource = "{\"capability_id\":\"skaaaaaaaaaa\",\"kind\":\"skill\",\"version\":\"1.0.0\","
                + "\"display_name\":\"demo\",\"source\":{\"type\":\"skillhub\"}}";
        assertThatThrownBy(() -> scanner.scan(
                zipOf(java.util.Map.of("capability.json", badSource, "SKILL.md", "# demo")), "skill"))
                .hasMessageContaining("source");
    }

    /** 合法制品扫描通过（分块读取不破坏正常路径）；icon_key 命中白名单可通过。 */
    @Test
    void validArchivePassesWithBoundedManifest() throws Exception {
        String withIcon = "{\"capability_id\":\"skaaaaaaaaaa\",\"kind\":\"skill\",\"version\":\"1.2.0\","
                + "\"display_name\":\"demo\",\"icon_key\":\"skillhub\"}";
        var result = scanner.scan(zipOf(java.util.Map.of(
                "capability.json", withIcon, "SKILL.md", "# demo")), "skill");
        assertThat(result.entryCount()).isEqualTo(2);
        assertThat(result.capabilityJson()).contains("\"verdict\":\"structural-pass\"");
    }

    /** SEC3 M2（§3.17 D9）：连接器包内 credential_keys[].prefix 同锚校验——非法制品拒入库。 */
    @Test
    void connectorCredentialPrefixValidated() throws Exception {
        String capability = capabilityJson("connector", "1.0.0");
        for (String badPrefix : java.util.List.of(
                "\"Bearer\\r\\nX-Evil: 1\"", "\"Bearer\\n\"", "\"令牌\"",
                "\"" + "A".repeat(33) + "\"", "123")) {
            byte[] archive = zipOf(java.util.Map.of(
                    "capability.json", capability,
                    "connector.json", connectorJson(badPrefix)));
            assertThatThrownBy(() -> scanner.scan(archive, "connector"))
                    .isInstanceOfSatisfying(ApiException.class, e ->
                            assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_MANIFEST_INVALID));
        }
        // 合法前缀（可见 ASCII、≤32）与缺失/null 均放行（之后由内核注入面同锚拼接）
        for (String goodPrefix : java.util.List.of("\"Bearer \"", "\"Basic \"", "null")) {
            var result = scanner.scan(zipOf(java.util.Map.of(
                    "capability.json", capability,
                    "connector.json", connectorJson(goodPrefix))), "connector");
            assertThat(result.capabilityJson()).contains("\"verdict\":\"structural-pass\"");
        }
    }

    private static String connectorJson(String prefixLiteral) {
        return "{\"mcp_type\":\"http\",\"url\":\"https://mcp.example.com/mcp\","
                + "\"headers_key_refs\":{\"X-API-Key\":\"uwork:connector:connbbbbb333:API_KEY\"},"
                + "\"credential_keys\":[{\"key\":\"API_KEY\",\"name\":\"X-API-Key\","
                + "\"prefix\":" + prefixLiteral + "}]}";
    }

    private static final String PLUGIN_SCHEMA =
            "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json";
    private static final String MCP_SCHEMA =
            "https://agent-plugins.org/schemas/1.1.0/mcp.schema.json";

    /** 标准插件容器（Agent Plugins 1.1.0）：plugin.json 闭包＋skills/ 与 mcp.json 固定位。 */
    @Test
    void standardPluginContainerPasses() throws Exception {
        String pluginJson = "{\"$schema\":\"" + PLUGIN_SCHEMA + "\",\"name\":\"demo-plugin\","
                + "\"version\":\"1.0.0\",\"unknownTop\":{\"ignored\":true}}";
        String mcpJson = "{\"$schema\":\"" + MCP_SCHEMA + "\",\"mcpServers\":{"
                + "\"srv\":{\"type\":\"stdio\",\"command\":\"./bin/s\"},"
                + "\"web\":{\"type\":\"streamable-http\",\"url\":\"https://x.invalid/mcp\"},"
                + "\"events\":{\"type\":\"sse\",\"url\":\"https://x.invalid/sse\"}}}";
        var result = scanner.scan(zipOf(java.util.Map.of(
                "capability.json", capabilityJson("plugin", "1.0.0"),
                "plugin.json", pluginJson,
                "skills/greet/SKILL.md", "---\nname: greet\ndescription: d\n---\nbody",
                "mcp.json", mcpJson)), "plugin");
        assertThat(result.capabilityJson()).contains("\"verdict\":\"structural-pass\"");
        assertThat(result.declaredName()).isEqualTo("demo-plugin");
    }

    /** clean break：旧 skills[]/connectors[] 数组格式（缺 $schema）拒绝。 */
    @Test
    void legacyPluginArrayFormatRejected() throws Exception {
        String legacy = "{\"skills\":[{\"capability_id\":\"skaaaaaaaaaa\",\"version\":\"1.0.0\","
                + "\"path\":\"skills/demo\",\"compat_range\":\">=1.0.0\"}],\"connectors\":[]}";
        assertThatThrownBy(() -> scanner.scan(zipOf(java.util.Map.of(
                "capability.json", capabilityJson("plugin", "1.0.0"),
                "plugin.json", legacy)), "plugin"))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_MANIFEST_INVALID));
    }

    @Test
    void standardPluginClosureViolationsRejected() throws Exception {
        String goodSkill = "---\nname: greet\ndescription: d\n---\nbody";
        java.util.List<java.util.Map<String, String>> bad = java.util.List.of(
                java.util.Map.of(
                        "plugin.json", "{\"name\":\"demo-plugin\"}"),
                java.util.Map.of(
                        "plugin.json", "{\"$schema\":\"" + PLUGIN_SCHEMA + "\",\"name\":\"Bad--Name\"}"),
                java.util.Map.of(
                        "plugin.json", "{\"$schema\":\"" + PLUGIN_SCHEMA + "\",\"name\":\"" + "a".repeat(65) + "\"}"),
                java.util.Map.of(
                        "plugin.json", "{\"$schema\":\"" + PLUGIN_SCHEMA + "\",\"name\":\"p\",\"author\":\"x\"}"),
                java.util.Map.of(
                        "plugin.json", "{\"$schema\":\"" + PLUGIN_SCHEMA + "\",\"name\":\"p\",\"keywords\":\"x\"}"),
                java.util.Map.of(
                        "plugin.json", "{\"$schema\":\"" + PLUGIN_SCHEMA + "\",\"name\":\"p\",\"extensions\":[]}"),
                java.util.Map.of(
                        "plugin.json", "{\"$schema\":\"" + PLUGIN_SCHEMA + "\",\"name\":\"p\","
                                + "\"extensions\":{\"com.uwork\":[]}}"),
                java.util.Map.of(
                        "plugin.json", "{\"$schema\":\"" + PLUGIN_SCHEMA + "\",\"name\":\"p\"}",
                        "skills/greet/SKILL.md", "---\nname: other\ndescription: d\n---\n"),
                java.util.Map.of(
                        "plugin.json", "{\"$schema\":\"" + PLUGIN_SCHEMA + "\",\"name\":\"p\"}",
                        "skills/greet/SKILL.md", "---\nname: greet\n---\n"),
                java.util.Map.of(
                        "plugin.json", "{\"$schema\":\"" + PLUGIN_SCHEMA + "\",\"name\":\"p\"}",
                        "skills/greet/SKILL.md", "no-frontmatter"),
                java.util.Map.of(
                        "plugin.json", "{\"$schema\":\"" + PLUGIN_SCHEMA + "\",\"name\":\"p\"}",
                        "mcp.json", "{\"$schema\":\"https://x/mcp.json\",\"mcpServers\":{}}"),
                java.util.Map.of(
                        "plugin.json", "{\"$schema\":\"" + PLUGIN_SCHEMA + "\",\"name\":\"p\"}",
                        "mcp.json", "{\"$schema\":\"" + MCP_SCHEMA + "\",\"mcpServers\":[]}"),
                java.util.Map.of(
                        "plugin.json", "{\"$schema\":\"" + PLUGIN_SCHEMA + "\",\"name\":\"p\"}",
                        "mcp.json", "{\"$schema\":\"" + MCP_SCHEMA + "\",\"mcpServers\":{"
                                + "\"s\":{\"type\":\"websocket\"}}}"),
                java.util.Map.of(
                        "plugin.json", "{\"$schema\":\"" + PLUGIN_SCHEMA + "\",\"name\":\"p\"}",
                        "mcp.json", "{\"$schema\":\"" + MCP_SCHEMA + "\",\"mcpServers\":{"
                                + "\"s\":{\"type\":\"stdio\"}}}"),
                java.util.Map.of(
                        "plugin.json", "{\"$schema\":\"" + PLUGIN_SCHEMA + "\",\"name\":\"p\"}",
                        "mcp.json", "{\"$schema\":\"" + MCP_SCHEMA + "\",\"mcpServers\":{"
                                + "\"s\":{\"type\":\"sse\",\"url\":\"not-url\"}}}"));
        for (java.util.Map<String, String> extra : bad) {
            java.util.Map<String, String> entries = new java.util.LinkedHashMap<>(extra);
            entries.putIfAbsent("capability.json", capabilityJson("plugin", "1.0.0"));
            if (!entries.containsKey("skills/greet/SKILL.md")) {
                entries.put("skills/greet/SKILL.md", goodSkill);
            }
            if (!entries.values().stream().anyMatch(v -> v.contains("\"mcpServers\""))) {
                entries.putIfAbsent("mcp.json",
                        "{\"$schema\":\"" + MCP_SCHEMA + "\",\"mcpServers\":{}}");
            }
            assertThatThrownBy(() -> scanner.scan(zipOf(entries), "plugin"))
                    .as("应拒绝：" + extra.keySet())
                    .isInstanceOfSatisfying(ApiException.class, e ->
                            assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_MANIFEST_INVALID));
        }
    }

    /** 入口清单 name 声明（2026-12-28）：技能取 frontmatter name。 */
    @Test
    void skillDeclaresNameFromFrontmatter() throws Exception {
        byte[] zip = zipOf(java.util.Map.of(
                "capability.json", capabilityJson("skill", "1.0.0"),
                "SKILL.md", "---\nname: skill-creator\ndescription: d\n---\n# x"));
        var result = scanner.scan(zip, "skill");
        assertThat(result.declaredName()).isEqualTo("skill-creator");
        assertThat(result.derivedSummary()).isEqualTo("d");
    }

    @Test
    void connectorDeclaresName() throws Exception {
        byte[] zip = zipOf(java.util.Map.of(
                "capability.json", capabilityJson("connector", "1.0.0"),
                "connector.json", "{\"mcp_type\":\"stdio\",\"command\":\"npx\",\"name\":\"fetch\"}"));
        assertThat(scanner.scan(zip, "connector").declaredName()).isEqualTo("fetch");
    }

    @Test
    void pluginMalformedNameRejected() throws Exception {
        byte[] zip = zipOf(java.util.Map.of(
                "capability.json", capabilityJson("plugin", "1.0.0"),
                "plugin.json", "{\"$schema\":\"" + PLUGIN_SCHEMA + "\",\"name\":123}"));
        assertThatThrownBy(() -> scanner.scan(zip, "plugin"))
                .isInstanceOf(ApiException.class)
                .extracting(e -> ((ApiException) e).code())
                .isEqualTo(ApiError.CAPABILITY_MANIFEST_INVALID);
    }

    @Test
    void missingNameFallsBackNull() throws Exception {
        byte[] zip = zipOf(java.util.Map.of(
                "capability.json", capabilityJson("connector", "1.0.0"),
                "connector.json", "{\"mcp_type\":\"stdio\",\"command\":\"npx\"}"));
        assertThat(scanner.scan(zip, "connector").declaredName()).isNull();
    }

    /** 受限子进程内存稳定（T11：资源边界测试在受限子进程内执行，不能让整机 OOM）：
     * -Xmx64m 子进程扫描解压 300MB 的炸弹 → 以错误退出（拒绝）而非 OOM。 */
    @Test
    void boundedSubprocessRejectsBombWithoutOom(@TempDir Path workDir) throws Exception {
        byte[] bomb = zipOf(java.util.Map.of(
                "capability.json", capabilityJson("skill", "1.0.0"),
                "SKILL.md", "# demo",
                "data/blob.bin", "0".repeat(300 * 1024 * 1024)));
        Path bombPath = workDir.resolve("bomb.zip");
        Files.write(bombPath, bomb);
        String childMain = """
                import java.nio.file.Files;
                import java.nio.file.Path;
                public class ScanBombMain {
                    public static void main(String[] args) throws Exception {
                        byte[] archive = Files.readAllBytes(Path.of(args[0]));
                        try {
                            var mapper = new tools.jackson.databind.ObjectMapper();
                            new com.uwork.server.catalog.service.ArtifactScanner(
                                    mapper, new com.uwork.server.catalog.service.CapabilityIconRegistry())
                                    .scan(archive, "skill");
                            System.exit(0); // 未拒绝＝错误
                        } catch (IllegalArgumentException e) {
                            System.out.println("rejected:" + e.getMessage());
                            System.exit(7); // 确定性拒绝退出码
                        }
                    }
                }
                """;
        Path source = workDir.resolve("ScanBombMain.java");
        Files.write(source, childMain.getBytes(StandardCharsets.UTF_8));
        String javaBin = System.getProperty("java.home") + "/bin/java";
        String classpath = System.getProperty("java.class.path");
        Path classes = workDir.resolve("classes");
        Files.createDirectories(classes);
        // 编译子主类（复用测试 classpath）
        Process compile = new ProcessBuilder(
                javaBin.replace("bin/java", "bin/javac"), "-cp", classpath,
                "-d", classes.toString(), source.toString())
                .redirectErrorStream(true).start();
        if (compile.waitFor() != 0) {
            throw new IllegalStateException("子主类编译失败");
        }
        Process child = new ProcessBuilder(
                javaBin, "-Xmx64m", "-cp", classes + ":" + classpath, "ScanBombMain",
                bombPath.toString())
                .redirectErrorStream(true).start();
        String output = new String(child.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        int exit = child.waitFor();
        assertThat(exit).as("受限子进程输出：" + output).isEqualTo(7);
        assertThat(output).contains("rejected").contains("超过阈值");
    }
}
