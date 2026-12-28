package com.uwork.server.catalog.service;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;

/**
 * 能力包生成器单测（§3.17 能力包唯一契约）：capability.json 可选 summary（C3 作者声明面，
 * skill/connector 组包写入；空白不写该键）。
 */
class CapabilityPackageBuilderTest {

    private final CapabilityPackageBuilder builder =
            new CapabilityPackageBuilder(new ObjectMapper());

    @Test
    void skillPackageCarriesSummary() throws IOException {
        byte[] archive = builder.skill(
                "skaaaaaaaaaa", "1.0.0", "演示技能", "演示技能用途", null, null, List.of(),
                "# 演示技能");

        assertThat(entryOf(archive, "capability.json"))
                .contains("\"summary\":\"演示技能用途\"");
    }

    @Test
    void connectorPackageCarriesSummary() throws IOException {
        byte[] archive = builder.connector(
                "connabcdef12", "1.0.0", "演示连接器", "整理政务文稿的检索连接", null, null,
                List.of(), Map.of("mcp_type", "stdio"));

        assertThat(entryOf(archive, "capability.json"))
                .contains("\"summary\":\"整理政务文稿的检索连接\"");
    }

    @Test
    void blankOrNullSummaryDoesNotWriteKey() throws IOException {
        byte[] blank = builder.skill(
                "skaaaaaaaaaa", "1.0.0", "演示技能", "   ", null, null, List.of(), "# 演示技能");
        byte[] missing = builder.connector(
                "connabcdef12", "1.0.0", "演示连接器", null, null, null, List.of(), Map.of());

        assertThat(entryOf(blank, "capability.json")).doesNotContain("\"summary\"");
        assertThat(entryOf(missing, "capability.json")).doesNotContain("\"summary\"");
    }

    @Test
    void pluginPackageBuildsStandardContainer() throws IOException {
        Map<String, byte[]> files = Map.of(
                "skills/greet/SKILL.md",
                "---\nname: greet\ndescription: d\n---\n".getBytes(StandardCharsets.UTF_8),
                "mcp.json",
                "{\"$schema\":\"https://agent-plugins.org/schemas/1.1.0/mcp.schema.json\","
                        .concat("\"mcpServers\":{\"srv\":{\"type\":\"stdio\",\"command\":\"./bin/s\"}}}")
                        .getBytes(StandardCharsets.UTF_8));
        byte[] archive = builder.plugin(
                "pluaaaaaaaa", "1.0.0", "演示插件", "插件用途", null, null, List.of(),
                "demo-plugin", Map.of("com.uwork", Map.of()), files);

        String pluginJson = entryOf(archive, "plugin.json");
        assertThat(pluginJson).contains("\"$schema\":\"https://agent-plugins.org/schemas/1.1.0/plugin.schema.json\"");
        assertThat(pluginJson).contains("\"name\":\"demo-plugin\"");
        assertThat(pluginJson).contains("\"version\":\"1.0.0\"");
        assertThat(pluginJson).contains("\"displayName\":\"演示插件\"");
        assertThat(entryOf(archive, "capability.json"))
                .contains("\"kind\":\"plugin\"")
                .contains("\"summary\":\"插件用途\"");
        assertThat(entryOf(archive, "skills/greet/SKILL.md")).contains("name: greet");
        assertThat(entryOf(archive, "mcp.json")).contains("mcpServers");
    }

    private static String entryOf(byte[] archive, String name) throws IOException {
        try (ZipInputStream zip = new ZipInputStream(new ByteArrayInputStream(archive))) {
            ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                if (name.equals(entry.getName())) {
                    return new String(zip.readAllBytes(), StandardCharsets.UTF_8);
                }
            }
        }
        throw new IllegalStateException("包内缺 " + name);
    }
}