package com.uwork.server.catalog.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.spy;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.uwork.server.catalog.dao.CapabilityRepository;
import com.uwork.server.catalog.model.CapabilityDO;
import com.uwork.server.catalog.model.CapabilityVersionDO;
import com.uwork.server.catalog.storage.ArtifactStorage;
import com.uwork.server.catalog.storage.LocalArtifactStorage;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.AuditPort;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.config.ArtifactLocalProperties;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.api.io.TempDir;
import org.mockito.ArgumentCaptor;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.ObjectMapper;

/**
 * 插件两阶段上传服务单测（§3.17 plugins/upload、plugins/confirm）：暂存解析不落库、既有能力投影、
 * confirm 建草稿并消费暂存、缺暂存拒、同版本拒/草稿行内替换、分类非法拒。仓储与上传链路经 Mock 注入，
 * 暂存与扫描走真实磁盘/真实扫描器。
 */
@ExtendWith(OutputCaptureExtension.class)
class PluginUploadServiceTest {

    private static final String CAPABILITY_ID = "pluginabc234";

    @TempDir
    Path directory;

    private final ObjectMapper mapper = new ObjectMapper();
    private final CapabilityRepository capabilities = mock(CapabilityRepository.class);
    private final CapabilityAdminService admin = mock(CapabilityAdminService.class);
    private final AuditPort audit = mock(AuditPort.class);
    private final InMemoryCategoryStore categoryStore = new InMemoryCategoryStore();
    private final CapabilityCategoryService categoryService =
            new CapabilityCategoryService(categoryStore, mock(AuditPort.class));
    private final ArtifactScanner scanner = new ArtifactScanner(mapper, new CapabilityIconRegistry());
    private final TransactionTemplate tx = new TransactionTemplate(mock(PlatformTransactionManager.class));

    private ArtifactStorage store;
    private PluginUploadService service;

    @BeforeEach
    void setUp() {
        ArtifactLocalProperties properties = new ArtifactLocalProperties();
        properties.setDir(directory.toString());
        store = new LocalArtifactStorage(properties);
        service = new PluginUploadService(
                capabilities, admin, categoryService, scanner, store, tx, audit, ClockHolder.system(), mapper);
    }

    @Test
    void uploadStagesParseResultWithoutPersisting() throws Exception {
        when(capabilities.findCapabilityInfo(CAPABILITY_ID)).thenReturn(Optional.empty());
        byte[] zip = validPluginZip("1.0.0");

        Map<String, Object> result =
                service.upload(new MockMultipartFile("file", "plugin.zip", "application/zip", zip));

        String stagingKey = (String) result.get("staging_key");
        assertThat(stagingKey).matches("^staging/[0-9a-fA-F-]{36}\\.zip$");
        assertThat(store.exists(stagingKey)).isTrue();
        @SuppressWarnings("unchecked")
        Map<String, Object> parse = (Map<String, Object>) result.get("parse_result");
        assertThat(parse.get("entry_count")).isEqualTo(3L);
        assertThat(parse.get("scan_verdict")).isEqualTo("structural-pass");
        @SuppressWarnings("unchecked")
        Map<String, Object> manifest = (Map<String, Object>) parse.get("manifest");
        assertThat(manifest.get("capability_id")).isEqualTo(CAPABILITY_ID);
        assertThat(result.get("existing_capability")).isNull();
        // 阶段一只暂存不落库
        verify(capabilities, never()).insertCapability(any());
        verify(admin, never()).uploadBytes(any(), any(), any());
    }

    @Test
    void uploadProjectsExistingCapabilityWithVersions() throws Exception {
        when(capabilities.findCapabilityInfo(CAPABILITY_ID)).thenReturn(Optional.of(
                new CapabilityRepository.CapabilityInfoRow(capabilityRow("draft"), "data-ai")));
        when(capabilities.listVersions(CAPABILITY_ID, false))
                .thenReturn(List.of(versionRow("1.0.0", "published")));

        Map<String, Object> result =
                service.upload(new MockMultipartFile("file", "plugin.zip", "application/zip",
                        validPluginZip("1.1.0")));

        @SuppressWarnings("unchecked")
        Map<String, Object> existing = (Map<String, Object>) result.get("existing_capability");
        assertThat(existing).isNotNull();
        assertThat(existing.get("publisher")).isEqualTo("acme");
        assertThat(existing.get("name")).isEqualTo("legacy-plugin");
        assertThat(existing.get("summary")).isEqualTo("运营覆盖");
        assertThat(existing.get("summary_override")).isEqualTo("运营覆盖");
        assertThat(existing.get("status")).isEqualTo("draft");
        assertThat(existing.get("category_code")).isEqualTo("data-ai");
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> versions = (List<Map<String, Object>>) existing.get("versions");
        assertThat(versions).hasSize(1);
        assertThat(versions.get(0).get("version")).isEqualTo("1.0.0");
    }

    @Test
    void uploadReturnsManifestSummaryAsDefaultPrefill() throws Exception {
        when(capabilities.findCapabilityInfo(CAPABILITY_ID)).thenReturn(Optional.empty());

        Map<String, Object> result = service.upload(new MockMultipartFile(
                "file", "plugin.zip", "application/zip",
                validPluginZipWithSummary("1.0.0", "  作者声明摘要  ")));

        @SuppressWarnings("unchecked")
        Map<String, Object> parse = (Map<String, Object>) result.get("parse_result");
        // 清单作者声明面 summary 归一（去空白）后作为确认页描述默认值回传（T3-2）
        assertThat(parse.get("default_summary")).isEqualTo("作者声明摘要");
    }

    @Test
    void uploadWithoutManifestSummaryKeepsDefaultEmpty() throws Exception {
        when(capabilities.findCapabilityInfo(CAPABILITY_ID)).thenReturn(Optional.empty());

        Map<String, Object> result = service.upload(
                new MockMultipartFile("file", "plugin.zip", "application/zip", validPluginZip("1.0.0")));

        @SuppressWarnings("unchecked")
        Map<String, Object> parse = (Map<String, Object>) result.get("parse_result");
        assertThat(parse).containsKey("default_summary");
        assertThat(parse.get("default_summary")).isNull();
    }

    @Test
    void confirmCreatesDraftCapabilityAndConsumesStaging() throws Exception {
        categoryStore.seed("data-ai", List.of("plugin", "skill", "connector"), "published");
        when(capabilities.findCapabilityInfo(CAPABILITY_ID)).thenReturn(Optional.empty());
        when(capabilities.findVersion(eq(CAPABILITY_ID), anyString())).thenReturn(Optional.empty());
        when(admin.uploadBytes(eq(CAPABILITY_ID), eq("1.0.0"), any()))
                .thenReturn(versionRow("1.0.0", "draft"));
        String stagingKey = uploadStagingKey("1.0.0");

        Map<String, Object> result = service.confirm(
                new PluginUploadService.ConfirmInput(stagingKey, "uwork", "data-ai", null, null, null));

        assertThat(result.get("capability_id")).isEqualTo(CAPABILITY_ID);
        assertThat(result.get("version")).isEqualTo("1.0.0");
        assertThat(result.get("status")).isEqualTo("draft");
        ArgumentCaptor<CapabilityDO> inserted = ArgumentCaptor.forClass(CapabilityDO.class);
        verify(capabilities).insertCapability(inserted.capture());
        assertThat(inserted.getValue().kind()).isEqualTo("plugin");
        assertThat(inserted.getValue().status()).isEqualTo("draft");
        assertThat(inserted.getValue().publisher()).isEqualTo("uwork");
        assertThat(inserted.getValue().displayName()).isEqualTo("演示插件");
        assertThat(inserted.getValue().name()).isEqualTo("demo-plugin");
        verify(admin).uploadBytes(eq(CAPABILITY_ID), eq("1.0.0"), any());
        // 暂存消费即删
        assertThat(store.exists(stagingKey)).isFalse();
    }

    @Test
    void confirmWritesSubmittedIconOnCreate() throws Exception {
        when(capabilities.findCapabilityInfo(CAPABILITY_ID)).thenReturn(Optional.empty());
        when(capabilities.findVersion(eq(CAPABILITY_ID), anyString())).thenReturn(Optional.empty());
        when(admin.uploadBytes(eq(CAPABILITY_ID), eq("1.0.0"), any()))
                .thenReturn(versionRow("1.0.0", "draft"));
        when(admin.requireOptionalIconKey("icon-plugin123")).thenReturn("icon-plugin123");
        String stagingKey = uploadStagingKey("1.0.0");

        service.confirm(new PluginUploadService.ConfirmInput(
                stagingKey, "uwork", null, null, null, "icon-plugin123"));

        ArgumentCaptor<CapabilityDO> inserted = ArgumentCaptor.forClass(CapabilityDO.class);
        verify(capabilities).insertCapability(inserted.capture());
        assertThat(inserted.getValue().iconKey()).isEqualTo("icon-plugin123");
    }

    @Test
    void confirmClearsIconOnUpgradeWhenEmptyStringProvided() throws Exception {
        CapabilityDO existing = new CapabilityDO(
                CAPABILITY_ID, "plugin", "acme", "既有插件", "既有摘要", "draft",
                "manual", null, null, null, null, null, Timestamp.from(Instant.now()), "icon-old");
        String stagingKey = uploadStagingKey("1.0.0");
        when(capabilities.findCapabilityInfo(CAPABILITY_ID)).thenReturn(Optional.of(
                new CapabilityRepository.CapabilityInfoRow(existing, null)));
        when(capabilities.findVersion(eq(CAPABILITY_ID), anyString())).thenReturn(Optional.empty());
        when(admin.uploadBytes(eq(CAPABILITY_ID), eq("1.0.0"), any()))
                .thenReturn(versionRow("1.0.0", "draft"));
        when(admin.requireOptionalIconKey("")).thenReturn(null);

        service.confirm(new PluginUploadService.ConfirmInput(
                stagingKey, "acme", null, null, null, ""));

        verify(capabilities).updateCapabilityIconKey(CAPABILITY_ID, null);
        verify(capabilities, never()).insertCapability(any());
    }

    @Test
    void confirmRejectsMissingOrNonStagingKey() {
        assertThatThrownBy(() -> service.confirm(new PluginUploadService.ConfirmInput(
                "staging/00000000-0000-0000-0000-000000000000.zip", "uwork", null, null, null, null)))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_STAGING_NOT_FOUND));
        assertThatThrownBy(() -> service.confirm(new PluginUploadService.ConfirmInput(
                "pluginabc234/1.0.0/abc.zip", "uwork", null, null, null, null)))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_STAGING_NOT_FOUND));
        verify(capabilities, never()).insertCapability(any());
    }

    @Test
    void confirmReplacesDraftVersionInPlace() throws Exception {
        String stagingKey = uploadStagingKey("1.0.0");
        when(capabilities.findCapabilityInfo(CAPABILITY_ID)).thenReturn(Optional.of(
                new CapabilityRepository.CapabilityInfoRow(capabilityRow("draft"), "data-ai")));
        when(capabilities.findVersion(CAPABILITY_ID, "1.0.0"))
                .thenReturn(Optional.of(versionRow("1.0.0", "draft")));
        when(admin.uploadBytes(eq(CAPABILITY_ID), eq("1.0.0"), any()))
                .thenReturn(versionRow("1.0.0", "draft"));

        service.confirm(new PluginUploadService.ConfirmInput(stagingKey, "acme", null, null, null, null));

        // draft 行内替换：先删旧草稿行再走统一上传链路；既有能力行不重建
        verify(capabilities).deleteVersion(CAPABILITY_ID, "1.0.0");
        verify(capabilities, never()).insertCapability(any());
        verify(admin).uploadBytes(eq(CAPABILITY_ID), eq("1.0.0"), any());
    }

    @Test
    void confirmPassesUploadedBytesThroughUnchanged() throws Exception {
        // D11：插件制品不重打包、不注入摘要——上传字节与原件一致，作者声明的 summary 原样保留
        byte[] zip = validPluginZipWithSummary("1.0.0", "作者声明摘要");
        when(capabilities.findCapabilityInfo(CAPABILITY_ID)).thenReturn(Optional.empty());
        Map<String, Object> staged = service.upload(
                new MockMultipartFile("file", "plugin.zip", "application/zip", zip));
        String stagingKey = (String) staged.get("staging_key");
        when(capabilities.findVersion(eq(CAPABILITY_ID), anyString())).thenReturn(Optional.empty());
        when(admin.uploadBytes(eq(CAPABILITY_ID), eq("1.0.0"), any()))
                .thenReturn(versionRow("1.0.0", "draft"));

        service.confirm(new PluginUploadService.ConfirmInput(
                stagingKey, "uwork", null, null, null, null));

        ArgumentCaptor<byte[]> uploaded = ArgumentCaptor.forClass(byte[].class);
        verify(admin).uploadBytes(eq(CAPABILITY_ID), eq("1.0.0"), uploaded.capture());
        assertThat(uploaded.getValue()).isEqualTo(zip);
    }

    @Test
    void confirmFallsBackToManifestSummaryForNewCapability() throws Exception {
        // 未补录摘要时按清单默认值落库；制品字节原样透传（D11 不重打包）
        byte[] zip = validPluginZipWithSummary("1.0.0", "作者声明摘要");
        when(capabilities.findCapabilityInfo(CAPABILITY_ID)).thenReturn(Optional.empty());
        Map<String, Object> staged = service.upload(
                new MockMultipartFile("file", "plugin.zip", "application/zip", zip));
        String stagingKey = (String) staged.get("staging_key");
        when(capabilities.findVersion(eq(CAPABILITY_ID), anyString())).thenReturn(Optional.empty());
        when(admin.uploadBytes(eq(CAPABILITY_ID), eq("1.0.0"), any()))
                .thenReturn(versionRow("1.0.0", "draft"));

        service.confirm(new PluginUploadService.ConfirmInput(
                stagingKey, "uwork", null, null, null, null));

        ArgumentCaptor<CapabilityDO> inserted = ArgumentCaptor.forClass(CapabilityDO.class);
        verify(capabilities).insertCapability(inserted.capture());
        assertThat(inserted.getValue().summary()).isEqualTo("作者声明摘要");
        assertThat(inserted.getValue().summaryOverride()).isNull();
        ArgumentCaptor<byte[]> uploaded = ArgumentCaptor.forClass(byte[].class);
        verify(admin).uploadBytes(eq(CAPABILITY_ID), eq("1.0.0"), uploaded.capture());
        assertThat(uploaded.getValue()).isEqualTo(zip);
    }

    @Test
    void confirmWritesSubmittedSummaryAsOverride() throws Exception {
        byte[] zip = validPluginZipWithSummary("1.0.0", "作者声明摘要");
        when(capabilities.findCapabilityInfo(CAPABILITY_ID)).thenReturn(Optional.empty());
        Map<String, Object> staged = service.upload(
                new MockMultipartFile("file", "plugin.zip", "application/zip", zip));
        String stagingKey = (String) staged.get("staging_key");
        when(capabilities.findVersion(eq(CAPABILITY_ID), anyString())).thenReturn(Optional.empty());
        when(admin.uploadBytes(eq(CAPABILITY_ID), eq("1.0.0"), any()))
                .thenReturn(versionRow("1.0.0", "draft"));

        service.confirm(new PluginUploadService.ConfirmInput(
                stagingKey, "uwork", null, null, "运营改写摘要", null));

        ArgumentCaptor<CapabilityDO> inserted = ArgumentCaptor.forClass(CapabilityDO.class);
        verify(capabilities).insertCapability(inserted.capture());
        // 派生摘要取清单作者声明；确认页补录值写运营覆盖，制品不改写（D11）
        assertThat(inserted.getValue().summary()).isEqualTo("作者声明摘要");
        assertThat(inserted.getValue().summaryOverride()).isEqualTo("运营改写摘要");
        ArgumentCaptor<byte[]> uploaded = ArgumentCaptor.forClass(byte[].class);
        verify(admin).uploadBytes(eq(CAPABILITY_ID), eq("1.0.0"), uploaded.capture());
        assertThat(uploaded.getValue()).isEqualTo(zip);
    }

    @Test
    void confirmUsesDeclaredPluginName() throws Exception {
        byte[] zip = pluginZipWithName("1.0.0", "demo-plugin");
        when(capabilities.findCapabilityInfo(CAPABILITY_ID)).thenReturn(Optional.empty());
        Map<String, Object> staged = service.upload(
                new MockMultipartFile("file", "plugin.zip", "application/zip", zip));
        String stagingKey = (String) staged.get("staging_key");
        when(capabilities.findVersion(eq(CAPABILITY_ID), anyString())).thenReturn(Optional.empty());
        when(admin.uploadBytes(eq(CAPABILITY_ID), eq("1.0.0"), any()))
                .thenReturn(versionRow("1.0.0", "draft"));

        service.confirm(new PluginUploadService.ConfirmInput(
                stagingKey, "uwork", null, null, null, null));

        ArgumentCaptor<CapabilityDO> inserted = ArgumentCaptor.forClass(CapabilityDO.class);
        verify(capabilities).insertCapability(inserted.capture());
        assertThat(inserted.getValue().name()).isEqualTo("demo-plugin");
        assertThat(inserted.getValue().displayName()).isEqualTo("演示插件");
    }

    @Test
    void confirmWritesOverrideOnExistingCapabilityWithoutTouchingDerivedSummary() throws Exception {
        byte[] zip = validPluginZipWithSummary("1.0.0", "新清单摘要");
        CapabilityDO existing = new CapabilityDO(
                CAPABILITY_ID, "plugin", "acme", "既有插件", "旧派生摘要", "draft",
                "manual", null, null, null, null, null, Timestamp.from(Instant.now()), "icon-old",
                "legacy-plugin", null);
        when(capabilities.findCapabilityInfo(CAPABILITY_ID)).thenReturn(Optional.of(
                new CapabilityRepository.CapabilityInfoRow(existing, null)));
        Map<String, Object> staged = service.upload(
                new MockMultipartFile("file", "plugin.zip", "application/zip", zip));
        String stagingKey = (String) staged.get("staging_key");
        when(capabilities.findVersion(eq(CAPABILITY_ID), anyString())).thenReturn(Optional.empty());
        when(admin.uploadBytes(eq(CAPABILITY_ID), eq("1.0.0"), any()))
                .thenReturn(versionRow("1.0.0", "draft"));

        service.confirm(new PluginUploadService.ConfirmInput(
                stagingKey, "acme", null, null, "运营覆盖", null));

        verify(capabilities).updateCapabilityOverride(CAPABILITY_ID, "运营覆盖");
        verify(capabilities, never()).updateCapabilityInfo(any(), any(), any());
        verify(capabilities, never()).insertCapability(any());
        verify(admin).uploadBytes(eq(CAPABILITY_ID), eq("1.0.0"), any());
    }

    @Test
    void confirmClearsOverrideOnExistingCapabilityWithEmptyString() throws Exception {
        byte[] zip = validPluginZipWithSummary("1.0.0", "新清单摘要");
        CapabilityDO existing = new CapabilityDO(
                CAPABILITY_ID, "plugin", "acme", "既有插件", "旧派生摘要", "draft",
                "manual", null, null, null, null, null, Timestamp.from(Instant.now()), "icon-old",
                "legacy-plugin", "运营覆盖");
        when(capabilities.findCapabilityInfo(CAPABILITY_ID)).thenReturn(Optional.of(
                new CapabilityRepository.CapabilityInfoRow(existing, null)));
        Map<String, Object> staged = service.upload(
                new MockMultipartFile("file", "plugin.zip", "application/zip", zip));
        String stagingKey = (String) staged.get("staging_key");
        when(capabilities.findVersion(eq(CAPABILITY_ID), anyString())).thenReturn(Optional.empty());
        when(admin.uploadBytes(eq(CAPABILITY_ID), eq("1.0.0"), any()))
                .thenReturn(versionRow("1.0.0", "draft"));

        service.confirm(new PluginUploadService.ConfirmInput(
                stagingKey, "acme", null, null, "", null));

        verify(capabilities).updateCapabilityOverride(CAPABILITY_ID, null);
        verify(capabilities, never()).updateCapabilityInfo(any(), any(), any());
    }

    @Test
    void confirmKeepsExistingSummaryWhenUpgradeOmitsIt() throws Exception {
        // 既有能力摘要沿用口径不变：未补录不回落到清单默认值（清单带 summary 亦然）
        byte[] zip = validPluginZipWithSummary("1.0.0", "清单新摘要");
        CapabilityDO existing = new CapabilityDO(
                CAPABILITY_ID, "plugin", "acme", "既有插件", "既有摘要", "draft",
                "manual", null, null, null, null, null, Timestamp.from(Instant.now()));
        when(capabilities.findCapabilityInfo(CAPABILITY_ID)).thenReturn(Optional.of(
                new CapabilityRepository.CapabilityInfoRow(existing, null)));
        Map<String, Object> staged = service.upload(
                new MockMultipartFile("file", "plugin.zip", "application/zip", zip));
        String stagingKey = (String) staged.get("staging_key");
        when(capabilities.findVersion(eq(CAPABILITY_ID), anyString())).thenReturn(Optional.empty());
        when(admin.uploadBytes(eq(CAPABILITY_ID), eq("1.0.0"), any()))
                .thenReturn(versionRow("1.0.0", "draft"));

        service.confirm(new PluginUploadService.ConfirmInput(
                stagingKey, "acme", null, null, null, null));

        // 展示字段均沿用既有值，不应触发能力信息或覆盖更新
        verify(capabilities, never()).updateCapabilityInfo(any(), any(), any());
        verify(capabilities, never()).updateCapabilityOverride(any(), any());
        verify(capabilities, never()).insertCapability(any());
    }

    @Test
    void confirmRejectsSameVersionWhenNotDraft() throws Exception {
        String stagingKey = uploadStagingKey("1.0.0");
        when(capabilities.findCapabilityInfo(CAPABILITY_ID)).thenReturn(Optional.of(
                new CapabilityRepository.CapabilityInfoRow(capabilityRow("published"), "data-ai")));
        when(capabilities.findVersion(CAPABILITY_ID, "1.0.0"))
                .thenReturn(Optional.of(versionRow("1.0.0", "published")));

        assertThatThrownBy(() -> service.confirm(
                new PluginUploadService.ConfirmInput(stagingKey, "acme", null, null, null, null)))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_VERSION_EXISTS));
        verify(admin, never()).uploadBytes(any(), any(), any());
        // 失败不消费暂存（可重试）
        assertThat(store.exists(stagingKey)).isTrue();
    }

    @Test
    void confirmRejectsInvalidCategoryBeforeWrites() throws Exception {
        String stagingKey = uploadStagingKey("1.0.0");

        assertThatThrownBy(() -> service.confirm(
                new PluginUploadService.ConfirmInput(stagingKey, "uwork", "ghost", null, null, null)))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_CATEGORY_INVALID));
        verify(capabilities, never()).insertCapability(any());
        verify(admin, never()).uploadBytes(any(), any(), any());
    }

    @Test
    void uploadProjectsStandardComponents() throws Exception {
        when(capabilities.findCapabilityInfo(CAPABILITY_ID)).thenReturn(Optional.empty());
        String pluginSchema = "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json";
        String mcpSchema = "https://agent-plugins.org/schemas/1.1.0/mcp.schema.json";
        String capabilityJson = "{\"capability_id\":\"" + CAPABILITY_ID + "\",\"kind\":\"plugin\","
                + "\"version\":\"1.2.0\",\"display_name\":\"演示插件\"}";
        String pluginJson = "{\"$schema\":\"" + pluginSchema + "\",\"name\":\"demo-plugin\","
                + "\"extensions\":{\"com.uwork\":{\"component_compat\":{\"skill:greet\":\">=1.0 <3.0\"}}}}";
        String mcpJson = "{\"$schema\":\"" + mcpSchema + "\",\"mcpServers\":{"
                + "\"srv\":{\"type\":\"stdio\",\"command\":\"./bin/s\"},"
                + "\"events\":{\"type\":\"sse\",\"url\":\"https://x.invalid/sse\"}}}";
        Map<String, String> entries = new LinkedHashMap<>();
        entries.put("capability.json", capabilityJson);
        entries.put("plugin.json", pluginJson);
        entries.put("skills/greet/SKILL.md", "---\nname: greet\ndescription: d\n---\n");
        entries.put("mcp.json", mcpJson);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(out)) {
            for (Map.Entry<String, String> entry : entries.entrySet()) {
                zip.putNextEntry(new ZipEntry(entry.getKey()));
                zip.write(entry.getValue().getBytes(StandardCharsets.UTF_8));
            }
        }

        Map<String, Object> result = service.upload(
                new MockMultipartFile("file", "plugin.zip", "application/zip", out.toByteArray()));
        @SuppressWarnings("unchecked")
        Map<String, Object> parse = (Map<String, Object>) result.get("parse_result");
        @SuppressWarnings("unchecked")
        Map<String, Object> components = (Map<String, Object>) parse.get("components");
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> skills = (List<Map<String, Object>>) components.get("skills");
        assertThat(skills).hasSize(1);
        assertThat(skills.get(0))
                .containsEntry("name", "greet")
                .containsEntry("path", "skills/greet")
                .containsEntry("version", "1.2.0")
                .containsEntry("compat_range", ">=1.0 <3.0");
        assertThat(skills.get(0)).doesNotContainKey("capability_id");
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> connectors =
                (List<Map<String, Object>>) components.get("connectors");
        assertThat(connectors).hasSize(2);
        assertThat(connectors).extracting(row -> row.get("name"))
                .containsExactly("events", "srv");
        assertThat(connectors).extracting(row -> row.get("transport"))
                .containsExactly("sse", "stdio");
        assertThat(connectors.get(0))
                .containsEntry("path", "mcp.json")
                .containsEntry("version", "1.2.0");
    }

    @Test
    void uploadRejectsLegacyPluginArrayFormat() throws Exception {
        String legacyPluginJson = "{\"skills\":[{\"capability_id\":\"skaaaaaaaaaa\","
                + "\"version\":\"1.0.0\",\"path\":\"skills/demo\",\"compat_range\":\">=1.0.0\"}],"
                + "\"connectors\":[]}";
        Map<String, String> entries = new LinkedHashMap<>();
        entries.put("capability.json",
                "{\"capability_id\":\"" + CAPABILITY_ID + "\",\"kind\":\"plugin\","
                        + "\"version\":\"1.0.0\",\"display_name\":\"演示插件\"}");
        entries.put("plugin.json", legacyPluginJson);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(out)) {
            for (Map.Entry<String, String> entry : entries.entrySet()) {
                zip.putNextEntry(new ZipEntry(entry.getKey()));
                zip.write(entry.getValue().getBytes(StandardCharsets.UTF_8));
            }
        }
        assertThatThrownBy(() -> service.upload(new MockMultipartFile(
                "file", "plugin.zip", "application/zip", out.toByteArray())))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_MANIFEST_INVALID));
    }

    @Test
    void confirmStagingCleanupFailureLogsErrorClassWithoutRawMessage(CapturedOutput output)
            throws Exception {
        ArtifactStorage failingDelete = spy(store);
        doThrow(new RuntimeException("staging-marker-secret")).when(failingDelete).delete(anyString());
        PluginUploadService failingService = new PluginUploadService(
                capabilities, admin, categoryService, scanner, failingDelete, tx, audit,
                ClockHolder.system(), mapper);
        when(capabilities.findCapabilityInfo(CAPABILITY_ID)).thenReturn(Optional.empty());
        Map<String, Object> staged = failingService.upload(
                new MockMultipartFile("file", "plugin.zip", "application/zip", validPluginZip("1.0.0")));
        String stagingKey = (String) staged.get("staging_key");
        when(capabilities.findVersion(eq(CAPABILITY_ID), anyString())).thenReturn(Optional.empty());
        when(admin.uploadBytes(eq(CAPABILITY_ID), eq("1.0.0"), any()))
                .thenReturn(versionRow("1.0.0", "draft"));

        failingService.confirm(
                new PluginUploadService.ConfirmInput(stagingKey, "uwork", null, null, null, null));

        assertThat(output.getOut())
                .contains("插件暂存消费失败")
                .contains("RuntimeException")
                .doesNotContain("staging-marker-secret");
    }

    // ---- 夹具 ----

    private String uploadStagingKey(String version) throws IOException {
        when(capabilities.findCapabilityInfo(CAPABILITY_ID)).thenReturn(Optional.empty());
        Map<String, Object> staged = service.upload(
                new MockMultipartFile("file", "plugin.zip", "application/zip", validPluginZip(version)));
        return (String) staged.get("staging_key");
    }

    private static byte[] validPluginZip(String version) throws IOException {
        return validPluginZipWithSummary(version, null);
    }

    /** 插件包夹具（标准容器）：capability.json＋plugin.json 闭包＋skills/demo/SKILL.md。 */
    private static byte[] validPluginZipWithSummary(String version, String summary)
            throws IOException {
        String capabilityJson = "{\"capability_id\":\"" + CAPABILITY_ID + "\",\"kind\":\"plugin\","
                + "\"version\":\"" + version + "\",\"display_name\":\"演示插件\""
                + (summary == null ? "" : ",\"summary\":\"" + summary + "\"") + "}";
        String pluginJson = "{\"$schema\":\"https://agent-plugins.org/schemas/1.1.0/plugin.schema.json\","
                + "\"name\":\"demo-plugin\",\"version\":\"" + version + "\"}";
        Map<String, String> entries = new LinkedHashMap<>();
        entries.put("capability.json", capabilityJson);
        entries.put("plugin.json", pluginJson);
        entries.put("skills/demo/SKILL.md", "---\nname: demo\ndescription: 演示技能\n---\n# demo");
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(out)) {
            for (Map.Entry<String, String> entry : entries.entrySet()) {
                zip.putNextEntry(new ZipEntry(entry.getKey()));
                zip.write(entry.getValue().getBytes(StandardCharsets.UTF_8));
            }
        }
        return out.toByteArray();
    }

    private static byte[] pluginZipWithName(String version, String pluginName) throws IOException {
        String capabilityJson = "{\"capability_id\":\"" + CAPABILITY_ID + "\",\"kind\":\"plugin\","
                + "\"version\":\"" + version + "\",\"display_name\":\"演示插件\"}";
        String pluginJson = "{\"$schema\":\"https://agent-plugins.org/schemas/1.1.0/plugin.schema.json\","
                + "\"name\":\"" + pluginName + "\"}";
        Map<String, String> entries = new LinkedHashMap<>();
        entries.put("capability.json", capabilityJson);
        entries.put("plugin.json", pluginJson);
        entries.put("skills/demo/SKILL.md", "---\nname: demo\ndescription: 演示技能\n---\n# demo");
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(out)) {
            for (Map.Entry<String, String> entry : entries.entrySet()) {
                zip.putNextEntry(new ZipEntry(entry.getKey()));
                zip.write(entry.getValue().getBytes(StandardCharsets.UTF_8));
            }
        }
        return out.toByteArray();
    }

    private static CapabilityDO capabilityRow(String status) {
        return new CapabilityDO(CAPABILITY_ID, "plugin", "acme", "既有插件", "既有摘要", status,
                "manual", null, null, null, null, null, Timestamp.from(Instant.now()), "icon-old",
                "legacy-plugin", "运营覆盖");
    }

    private static CapabilityVersionDO versionRow(String version, String status) {
        return new CapabilityVersionDO("ver" + version.replace(".", ""), CAPABILITY_ID, version,
                "a".repeat(64), CAPABILITY_ID + "/" + version + "/a.zip", "sig", "[]", "{}",
                status, null, Timestamp.from(Instant.now()));
    }

    /** 分类字典内存夹具（同 CapabilityCategoryServiceTest 口径，无真库）。 */
    private static final class InMemoryCategoryStore implements CapabilityCategoryStore {

        private final Map<String, CapabilityCategoryService.CategoryRow> rows = new LinkedHashMap<>();

        void seed(String code, List<String> appliesTo, String status) {
            rows.put(code, new CapabilityCategoryService.CategoryRow(
                    code, code, null, appliesTo, 0, status, null));
        }

        @Override
        public Optional<CapabilityCategoryService.CategoryRow> findByCode(String code) {
            return Optional.ofNullable(rows.get(code));
        }

        @Override
        public List<CapabilityCategoryService.CategoryRow> listPublished(String kind) {
            return rows.values().stream()
                    .filter(row -> "published".equals(row.status()))
                    .filter(row -> kind == null || row.appliesTo().contains(kind))
                    .toList();
        }

        @Override
        public List<CapabilityCategoryService.CategoryRow> listAll() {
            return List.copyOf(rows.values());
        }

        @Override
        public void insert(CapabilityCategoryService.CategoryRow row) {
            rows.put(row.code(), row);
        }

        @Override
        public void updateMeta(
                String code, String label, String description, List<String> appliesTo, int sortOrder) {
            throw new UnsupportedOperationException();
        }

        @Override
        public void updateStatus(String code, String status) {
            throw new UnsupportedOperationException();
        }
    }
}