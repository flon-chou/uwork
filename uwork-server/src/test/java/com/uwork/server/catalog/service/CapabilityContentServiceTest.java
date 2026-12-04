package com.uwork.server.catalog.service;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import cn.hutool.crypto.digest.DigestUtil;
import com.uwork.server.catalog.model.CapabilityDO;
import com.uwork.server.catalog.model.CapabilityVersionDO;
import com.uwork.server.catalog.storage.ArtifactStorage;
import com.uwork.server.catalog.storage.LocalArtifactStorage;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.config.ArtifactLocalProperties;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.file.Path;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.Arrays;
import java.util.Map;
import java.util.Optional;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.http.HttpStatus;

/**
 * 版本入口内容读服务单测（§3.17 C1/C2）：三类入口文件、256KB 截断、
 * 消费面 published 过滤、制品与入口缺失口径（不回显服务器路径）。
 */
class CapabilityContentServiceTest {

    private static final String CAPABILITY_ID = "skabcdefghij";
    private static final String VERSION = "1.0.0";
    private static final int MAX_BYTES = 256 * 1024;
    private static final Timestamp NOW = Timestamp.from(Instant.parse("2026-12-04T00:00:00Z"));

    @TempDir Path artifactsDir;

    private final CapabilityAdminService capabilities = mock(CapabilityAdminService.class);
    private ArtifactStorage storage;
    private CapabilityContentService service;

    @BeforeEach
    void setUp() {
        ArtifactLocalProperties properties = new ArtifactLocalProperties();
        properties.setDir(artifactsDir.toString());
        storage = new LocalArtifactStorage(properties);
        service = new CapabilityContentService(capabilities, storage);
    }

    @Test
    void 技能返回SKILL_MD正文() throws IOException {
        String content = "# 技能\n正文";
        seed("skill", "published", "published", zip(Map.of("SKILL.md", content.getBytes(UTF_8))));

        Map<String, Object> view = service.readPublished(CAPABILITY_ID, VERSION);

        assertThat(view)
                .containsEntry("capability_id", CAPABILITY_ID)
                .containsEntry("version", VERSION)
                .containsEntry("kind", "skill")
                .containsEntry("entry_file", "SKILL.md")
                .containsEntry("content", content)
                .containsEntry("size", (long) content.getBytes(UTF_8).length)
                .containsEntry("truncated", false);
    }

    @Test
    void 连接器返回connector_json正文() throws IOException {
        String content = "{\"env_key_refs\":{\"DEMO_KEY\":\"keyref:demo\"}}";
        seed("connector", "published", "published",
                zip(Map.of("connector.json", content.getBytes(UTF_8))));

        Map<String, Object> view = service.readPublished(CAPABILITY_ID, VERSION);

        assertThat(view)
                .containsEntry("kind", "connector")
                .containsEntry("entry_file", "connector.json")
                .containsEntry("content", content)
                .containsEntry("truncated", false);
    }

    @Test
    void 插件返回plugin_json正文() throws IOException {
        String content = "{\"skills\":[],\"connectors\":[]}";
        seed("plugin", "published", "published",
                zip(Map.of("plugin.json", content.getBytes(UTF_8))));

        Map<String, Object> view = service.readPublished(CAPABILITY_ID, VERSION);

        assertThat(view)
                .containsEntry("kind", "plugin")
                .containsEntry("entry_file", "plugin.json")
                .containsEntry("content", content)
                .containsEntry("truncated", false);
    }

    @Test
    void 只读固定入口不暴露包内其他文件() throws IOException {
        seed("skill", "published", "published", zip(Map.of(
                "SKILL.md", "# 公开内容".getBytes(UTF_8),
                "secrets.env", "TOKEN=泄露值".getBytes(UTF_8))));

        Map<String, Object> view = service.readPublished(CAPABILITY_ID, VERSION);

        assertThat(view)
                .containsEntry("entry_file", "SKILL.md")
                .containsEntry("content", "# 公开内容");
        assertThat(view.values()).noneMatch(value -> String.valueOf(value).contains("TOKEN"));
    }

    @Test
    void 超上限入口文件截断且保留完整尺寸() throws IOException {
        byte[] large = new byte[MAX_BYTES + 1024];
        Arrays.fill(large, (byte) 'a');
        seed("skill", "published", "published", zip(Map.of("SKILL.md", large)));

        Map<String, Object> view = service.readPublished(CAPABILITY_ID, VERSION);

        assertThat(view)
                .containsEntry("size", (long) large.length)
                .containsEntry("truncated", true);
        String content = (String) view.get("content");
        assertThat(content.getBytes(UTF_8)).hasSize(MAX_BYTES);
        assertThat(content).isEqualTo("a".repeat(MAX_BYTES));
    }

    @Test
    void 消费面拒绝未发布的版本() throws IOException {
        seed("skill", "published", "draft", zip(Map.of("SKILL.md", "# 草稿".getBytes(UTF_8))));

        assertNotFound(() -> service.readPublished(CAPABILITY_ID, VERSION));
    }

    @Test
    void 消费面拒绝未发布的能力() throws IOException {
        seed("skill", "draft", "published", zip(Map.of("SKILL.md", "# 草稿".getBytes(UTF_8))));

        assertNotFound(() -> service.readPublished(CAPABILITY_ID, VERSION));
    }

    @Test
    void 管理面允许读取草稿版本() throws IOException {
        String content = "# 草稿内容";
        seed("skill", "published", "draft", zip(Map.of("SKILL.md", content.getBytes(UTF_8))));

        Map<String, Object> view = service.readAdmin(CAPABILITY_ID, VERSION);

        assertThat(view).containsEntry("content", content);
    }

    @Test
    void 能力或版本不存在返回NOT_FOUND() {
        when(capabilities.findCapability(CAPABILITY_ID)).thenReturn(Optional.empty());

        assertNotFound(() -> service.readPublished(CAPABILITY_ID, VERSION));
        assertNotFound(() -> service.readAdmin(CAPABILITY_ID, VERSION));
    }

    @Test
    void 制品文件缺失返回ARTIFACT_MISSING且不回显服务器路径() {
        when(capabilities.findCapability(CAPABILITY_ID))
                .thenReturn(Optional.of(capability("skill", "published")));
        when(capabilities.findVersion(CAPABILITY_ID, VERSION))
                .thenReturn(Optional.of(versionRow("capability/1.0.0/missing.zip", "published")));

        assertThatThrownBy(() -> service.readPublished(CAPABILITY_ID, VERSION))
                .isInstanceOfSatisfying(ApiException.class, e -> {
                    assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_ARTIFACT_MISSING);
                    assertThat(e.status()).isEqualTo(HttpStatus.INTERNAL_SERVER_ERROR);
                    assertThat(e.getMessage()).doesNotContain(artifactsDir.toString());
                });
    }

    @Test
    void 入口文件缺失返回MANIFEST_MISSING() throws IOException {
        seed("connector", "published", "published",
                zip(Map.of("capability.json", "{}".getBytes(UTF_8))));

        assertThatThrownBy(() -> service.readPublished(CAPABILITY_ID, VERSION))
                .isInstanceOfSatisfying(ApiException.class, e -> {
                    assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_MANIFEST_MISSING);
                    assertThat(e.getMessage()).contains("connector.json");
                });
    }

    private void seed(
            String kind, String capabilityStatus, String versionStatus, byte[] archive)
            throws IOException {
        String archiveUrl = storage.put(
                CAPABILITY_ID + "/" + VERSION + "/" + DigestUtil.sha256Hex(archive) + ".zip", archive);
        when(capabilities.findCapability(CAPABILITY_ID))
                .thenReturn(Optional.of(capability(kind, capabilityStatus)));
        when(capabilities.findVersion(CAPABILITY_ID, VERSION))
                .thenReturn(Optional.of(versionRow(archiveUrl, versionStatus)));
    }

    private static void assertNotFound(org.assertj.core.api.ThrowableAssert.ThrowingCallable call) {
        assertThatThrownBy(call).isInstanceOfSatisfying(ApiException.class, e -> {
            assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_NOT_FOUND);
            assertThat(e.status()).isEqualTo(HttpStatus.NOT_FOUND);
        });
    }

    private static CapabilityDO capability(String kind, String status) {
        return new CapabilityDO(CAPABILITY_ID, kind, "uwork", "演示能力", "摘要", status,
                "manual", null, null, null, null, null, NOW);
    }

    private static CapabilityVersionDO versionRow(String archiveUrl, String status) {
        return new CapabilityVersionDO("ver-1", CAPABILITY_ID, VERSION, "sha256", archiveUrl,
                "signature", "[]", "{}", status, NOW, NOW);
    }

    private static byte[] zip(Map<String, byte[]> entries) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(out)) {
            for (Map.Entry<String, byte[]> entry : entries.entrySet()) {
                zip.putNextEntry(new ZipEntry(entry.getKey()));
                zip.write(entry.getValue());
                zip.closeEntry();
            }
        }
        return out.toByteArray();
    }
}