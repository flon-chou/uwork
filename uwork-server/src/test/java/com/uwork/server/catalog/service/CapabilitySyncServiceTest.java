package com.uwork.server.catalog.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.uwork.server.catalog.dao.CapabilityRepository;
import com.uwork.server.catalog.dto.CapabilityExternalDtos;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.AuditPort;
import com.uwork.server.common.ClockHolder;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.http.HttpStatus;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.ObjectMapper;

/**
 * 技能同步批次分类单测（§3.17 sync body categories，2026-12-02）：批次单选、整批先校验再执行
 * （非法分类不触达上游）、单值分类只对成功项落库；逐项失败不影响整批。
 */
class CapabilitySyncServiceTest {

    private static final String ACTOR = "acct00000001";
    private static final String SOURCE = "skillhub";

    private final SkillMarketGateway gateway = mock(SkillMarketGateway.class);
    private final CapabilityRepository capabilities = mock(CapabilityRepository.class);
    private final CapabilityAdminService admin = mock(CapabilityAdminService.class);
    private final CapabilityImportIdempotencyService idempotency =
            mock(CapabilityImportIdempotencyService.class);
    private final AuditPort audit = mock(AuditPort.class);
    private final InMemoryCategoryStore categoryStore = new InMemoryCategoryStore();
    private final CapabilityCategoryService categoryService =
            new CapabilityCategoryService(categoryStore, mock(AuditPort.class));
    private final TransactionTemplate tx =
            new TransactionTemplate(mock(PlatformTransactionManager.class));
    private final ExternalIconService externalIcons = mock(ExternalIconService.class);
    private final SourceHttpClient sourceHttp = mock(SourceHttpClient.class);
    private final SkillDraftStore drafts = mock(SkillDraftStore.class);
    private final CapabilitySyncService service = new CapabilitySyncService(
            gateway, capabilities, new CapabilityPackageBuilder(new ObjectMapper()), admin,
            idempotency, tx, audit, ClockHolder.system(), categoryService, externalIcons,
            sourceHttp, drafts);

    @BeforeEach
    void setUp() {
        // 幂等包装直通（分类校验先于幂等执行，非法批次不进入本桩）
        when(idempotency.execute(any(), any(), any(), any(), any(), any(), any()))
                .thenAnswer(invocation -> ((java.util.function.Supplier<?>) invocation.getArgument(4))
                        .get());
    }

    @Test
    void batchWithMultipleCategoriesRejectedBeforeAnyUpstreamCall() {
        assertThatThrownBy(() -> service.sync(ACTOR, "key-1", SOURCE,
                List.of(Map.of("external_id", "demo-a")), List.of("data-ai", "other")))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_CATEGORY_INVALID));
        verifyNoInteractions(gateway);
        verifyNoInteractions(idempotency);
    }

    @Test
    void unknownCategoryRejectedBeforeAnyUpstreamCall() {
        assertThatThrownBy(() -> service.sync(ACTOR, "key-2", SOURCE,
                List.of(Map.of("external_id", "demo-a")), List.of("ghost")))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_CATEGORY_INVALID));
        verifyNoInteractions(gateway);
        verifyNoInteractions(idempotency);
    }

    @Test
    void validCategoryAppliedOnlyToSucceededItems() {
        categoryStore.seed("data-ai", List.of("skill", "connector", "plugin"), "published");
        when(capabilities.findCapabilityBySource(eq(SOURCE), anyString())).thenReturn(Optional.empty());
        when(gateway.download(SOURCE, "demo-a")).thenReturn(skillPackage("demo-a", "1.0.0"));
        when(gateway.download(SOURCE, "demo-b")).thenThrow(new ApiException(
                ApiError.CAPABILITY_EXTERNAL_SOURCE_UNAVAILABLE,
                HttpStatus.BAD_GATEWAY, "上游不可用"));

        Map<String, Object> result = service.sync(ACTOR, "key-3", SOURCE,
                List.of(Map.of("external_id", "demo-a"), Map.of("external_id", "demo-b")),
                List.of("data-ai"));

        @SuppressWarnings("unchecked")
        List<Map<String, Object>> rows = (List<Map<String, Object>>) result.get("items");
        assertThat(rows).extracting(row -> row.get("status"))
                .containsExactly("succeeded", "failed");
        // 分类只对成功项落库（失败项无能力行）
        ArgumentCaptor<String> capabilityIds = ArgumentCaptor.forClass(String.class);
        verify(capabilities, times(1)).updateCapabilityInfo(
                capabilityIds.capture(), eq("演示技能"), any(), eq("data-ai"));
        assertThat(capabilityIds.getValue()).matches("[a-z2-7]{12}");
        // 失败项在下载阶段即中断，不建能力行
        verify(capabilities, times(1)).insertCapability(any());
    }

    @Test
    void withoutBatchCategoryNoCategoryWrite() {
        when(capabilities.findCapabilityBySource(eq(SOURCE), anyString())).thenReturn(Optional.empty());
        when(gateway.download(SOURCE, "demo-a")).thenReturn(skillPackage("demo-a", "1.0.0"));

        service.sync(ACTOR, "key-4", SOURCE,
                List.of(Map.of("external_id", "demo-a")), null);

        verify(capabilities, never()).updateCapabilityInfo(any(), any(), any(), any());
        verify(admin).uploadBytes(anyString(), eq("1.0.0"), any());
    }

    // ---- 图标与资源（A-2；D4/D8） ----

    @Test
    void iconDownloadedWrittenToManifestAndCapabilityRow() throws Exception {
        byte[] png = {(byte) 0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A, 1};
        when(capabilities.findCapabilityBySource(eq(SOURCE), anyString())).thenReturn(Optional.empty());
        when(gateway.download(SOURCE, "demo-a")).thenReturn(skillPackage("demo-a", "1.0.0"));
        when(gateway.iconUrl(SOURCE, "demo-a")).thenReturn("https://cdn.example.invalid/icon.png");
        when(sourceHttp.getBytes("https://cdn.example.invalid/icon.png")).thenReturn(png);
        when(externalIcons.registerImported(SOURCE, "demo-a", png))
                .thenReturn("icon-abcdefghijk2");

        service.sync(ACTOR, "key-icon", SOURCE, List.of(Map.of("external_id", "demo-a")), null);

        ArgumentCaptor<byte[]> archive = ArgumentCaptor.forClass(byte[].class);
        verify(admin).uploadBytes(anyString(), eq("1.0.0"), archive.capture());
        assertThat(capabilityJsonOf(archive.getValue()))
                .contains("\"icon_key\":\"icon-abcdefghijk2\"");
        ArgumentCaptor<com.uwork.server.catalog.model.CapabilityDO> row =
                ArgumentCaptor.forClass(com.uwork.server.catalog.model.CapabilityDO.class);
        verify(capabilities).insertCapability(row.capture());
        assertThat(row.getValue().iconKey()).isEqualTo("icon-abcdefghijk2");
    }

    @Test
    void missingIconOnlyWarns() {
        when(capabilities.findCapabilityBySource(eq(SOURCE), anyString())).thenReturn(Optional.empty());
        when(gateway.download(SOURCE, "demo-a")).thenReturn(skillPackage("demo-a", "1.0.0"));
        when(gateway.iconUrl(SOURCE, "demo-a")).thenReturn(null);

        Map<String, Object> result = service.sync(ACTOR, "key-noicon", SOURCE,
                List.of(Map.of("external_id", "demo-a")), null);

        assertThat(firstRow(result).get("warning").toString()).contains("上游无图标字段");
        verify(externalIcons, never()).registerImported(any(), any(), any());
    }

    @Test
    void iconDownloadFailureOnlyWarnsNotBlocks() {
        when(capabilities.findCapabilityBySource(eq(SOURCE), anyString())).thenReturn(Optional.empty());
        when(gateway.download(SOURCE, "demo-a")).thenReturn(skillPackage("demo-a", "1.0.0"));
        when(gateway.iconUrl(SOURCE, "demo-a")).thenReturn("https://cdn.example.invalid/icon.png");
        when(sourceHttp.getBytes(anyString())).thenThrow(new ApiException(
                ApiError.CAPABILITY_EXTERNAL_SOURCE_UNAVAILABLE, HttpStatus.BAD_GATEWAY, "不可达"));

        Map<String, Object> result = service.sync(ACTOR, "key-badicon", SOURCE,
                List.of(Map.of("external_id", "demo-a")), null);

        assertThat(firstRow(result).get("status")).isEqualTo("succeeded");
        assertThat(firstRow(result).get("warning").toString()).contains("图标下载失败");
    }

    @Test
    void iconRegistrationFailureOnlyWarnsAndKeepsSync() {
        byte[] png = {(byte) 0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A, 1};
        when(capabilities.findCapabilityBySource(eq(SOURCE), anyString())).thenReturn(Optional.empty());
        when(gateway.download(SOURCE, "demo-a")).thenReturn(skillPackage("demo-a", "1.0.0"));
        when(gateway.iconUrl(SOURCE, "demo-a")).thenReturn("https://cdn.example.invalid/icon.png");
        when(sourceHttp.getBytes("https://cdn.example.invalid/icon.png")).thenReturn(png);
        when(externalIcons.registerImported(SOURCE, "demo-a", png))
                .thenThrow(new IllegalArgumentException("bad icon"));

        Map<String, Object> result = service.sync(ACTOR, "key-badreg", SOURCE,
                List.of(Map.of("external_id", "demo-a")), null);

        assertThat(firstRow(result).get("status")).isEqualTo("succeeded");
        assertThat(firstRow(result).get("warning").toString()).contains("图标登记失败");
    }

    @Test
    void nonHttpIconUrlRejectedWithoutDownload() {
        when(capabilities.findCapabilityBySource(eq(SOURCE), anyString())).thenReturn(Optional.empty());
        when(gateway.download(SOURCE, "demo-a")).thenReturn(skillPackage("demo-a", "1.0.0"));
        when(gateway.iconUrl(SOURCE, "demo-a")).thenReturn("file:///etc/passwd");

        Map<String, Object> result = service.sync(ACTOR, "key-ssrf", SOURCE,
                List.of(Map.of("external_id", "demo-a")), null);

        assertThat(firstRow(result).get("warning").toString()).contains("图标地址非法");
        org.mockito.Mockito.verifyNoInteractions(sourceHttp);
    }

    @Test
    void resourceRetentionKeepsWhitelistedFilesOnly() throws Exception {
        byte[] zip = zipOf(java.util.Map.of(
                "pkg/SKILL.md", "# demo",
                "pkg/references/a.md", "ref",
                "pkg/scripts/b.py", "print(1)",
                "pkg/assets/logo.svg", "<svg/>",
                "pkg/evil.exe", "MZ"));
        when(capabilities.findCapabilityBySource(eq(SOURCE), anyString())).thenReturn(Optional.empty());
        when(gateway.download(SOURCE, "demo-a")).thenReturn(skillPackageWithArchive("demo-a", zip));

        service.sync(ACTOR, "key-res", SOURCE, List.of(Map.of("external_id", "demo-a")), null);

        ArgumentCaptor<byte[]> archive = ArgumentCaptor.forClass(byte[].class);
        verify(admin).uploadBytes(anyString(), eq("1.0.0"), archive.capture());
        java.util.Set<String> entries = zipEntryNames(archive.getValue());
        assertThat(entries).contains("references/a.md", "scripts/b.py", "assets/logo.svg",
                "SKILL.md", "capability.json");
        assertThat(entries).doesNotContain("evil.exe");
    }

    // ---- 目录图标（2026-12-05 裁定：浏览预热不注册） ----

    @Test
    void searchReturnsResolvedLocalIconKeyOnly() {
        var item = new CapabilityExternalDtos.ExternalSkillItem(
                SOURCE, "demo-a", "演示技能", "uwork", "1.0.0", "s", "MIT", null, false, 3, true,
                "https://cdn.example.invalid/icon.png");
        when(gateway.search(SOURCE, "演示", 1)).thenReturn(
                new CapabilityExternalDtos.ExternalSearchResult(SOURCE, "演示", 1, 1, List.of(item)));
        when(externalIcons.resolveForSearch(eq(SOURCE), any())).thenReturn(
                java.util.Map.of("demo-a", "icon-search01"));

        var result = service.search(SOURCE, "演示", 1);

        assertThat(result.items().get(0).icon_key()).isEqualTo("icon-search01");
        assertThat(result.items().get(0).has_upstream_icon()).isTrue();
        assertThat(result.items().get(0).icon_url())
                .isEqualTo("https://cdn.example.invalid/icon.png");
    }

    @Test
    void searchUnregisteredEntryExposesUpstreamFlagWithoutKey() {
        var item = new CapabilityExternalDtos.ExternalSkillItem(
                SOURCE, "demo-a", "演示技能", "uwork", "1.0.0", "s", "MIT", null, false, 3, true,
                "https://cdn.example.invalid/icon.png");
        when(gateway.search(SOURCE, "演示", 1)).thenReturn(
                new CapabilityExternalDtos.ExternalSearchResult(SOURCE, "演示", 1, 1, List.of(item)));
        when(externalIcons.resolveForSearch(eq(SOURCE), any())).thenReturn(java.util.Map.of());

        var result = service.search(SOURCE, "演示", 1);

        assertThat(result.items().get(0).icon_key()).isNull();
        assertThat(result.items().get(0).has_upstream_icon()).isTrue();
    }

    @Test
    void importReusesRegisteredSearchIconWithoutDownload() {
        when(capabilities.findCapabilityBySource(SOURCE, "demo-a")).thenReturn(Optional.empty());
        when(gateway.download(SOURCE, "demo-a")).thenReturn(skillPackage("demo-a", "1.0.0"));
        when(externalIcons.findRegistered(SOURCE, "demo-a"))
                .thenReturn(Optional.of("icon-reused01"));

        service.sync(ACTOR, "key-reuse", SOURCE, List.of(Map.of("external_id", "demo-a")), null);

        verify(externalIcons, never()).registerImported(any(), any(), any());
        verify(sourceHttp, never()).getBytes(anyString());
        ArgumentCaptor<com.uwork.server.catalog.model.CapabilityDO> row =
                ArgumentCaptor.forClass(com.uwork.server.catalog.model.CapabilityDO.class);
        verify(capabilities).insertCapability(row.capture());
        assertThat(row.getValue().iconKey()).isEqualTo("icon-reused01");
    }

    // ---- 重复同步（2026-12-04 D2） ----

    @Test
    void newUpstreamVersionAddsDraftVersionWithoutOverwritingDisplayFields() throws Exception {
        com.uwork.server.catalog.model.CapabilityDO existing =
                existingRow("1.0.0", "运营命名", "icon-old");
        when(capabilities.findCapabilityBySource(SOURCE, "demo-a"))
                .thenReturn(Optional.of(existing));
        when(gateway.download(SOURCE, "demo-a")).thenReturn(skillPackage("demo-a", "1.2.0"));
        when(capabilities.versionExists(existing.capabilityId(), "1.2.0")).thenReturn(false);
        when(gateway.iconUrl(SOURCE, "demo-a")).thenReturn(null);

        Map<String, Object> result = service.sync(ACTOR, "key-version", SOURCE,
                List.of(Map.of("external_id", "demo-a")), null);

        Map<String, Object> row = firstRow(result);
        assertThat(row.get("status")).isEqualTo("succeeded");
        assertThat(row.get("result")).isEqualTo("version_added");
        assertThat(row.get("version")).isEqualTo("1.2.0");
        assertThat(row.get("capability_id")).isEqualTo(existing.capabilityId());
        // 新版本按既有版本机制落 draft；不重建能力行、不改运营展示字段
        ArgumentCaptor<byte[]> archive = ArgumentCaptor.forClass(byte[].class);
        verify(admin).uploadBytes(eq(existing.capabilityId()), eq("1.2.0"), archive.capture());
        assertThat(capabilityJsonOf(archive.getValue()))
                .contains("\"display_name\":\"运营命名\"")
                .contains("\"summary\":\"旧摘要\"");
        verify(capabilities, never()).insertCapability(any());
        verify(capabilities, never()).updateCapabilityInfo(any(), any(), any(), any());
        verify(capabilities).updateCapabilitySyncMeta(
                eq(existing.capabilityId()), isNull(), eq("MIT"), eq("1.2.0"));
    }

    @Test
    void sameVersionRefreshKeepsIconAndDisplayFields() {
        com.uwork.server.catalog.model.CapabilityDO existing =
                existingRow("1.0.0", "运营命名", "icon-old");
        when(capabilities.findCapabilityBySource(SOURCE, "demo-a"))
                .thenReturn(Optional.of(existing));
        when(gateway.download(SOURCE, "demo-a")).thenReturn(skillPackage("demo-a", "1.0.0"));
        when(gateway.iconUrl(SOURCE, "demo-a")).thenReturn(null);

        Map<String, Object> result = service.sync(ACTOR, "key-refresh", SOURCE,
                List.of(Map.of("external_id", "demo-a")), null);

        Map<String, Object> row = firstRow(result);
        assertThat(row.get("status")).isEqualTo("succeeded");
        assertThat(row.get("result")).isEqualTo("unchanged");
        verify(capabilities, never()).insertCapability(any());
        verify(admin, never()).uploadBytes(any(), any(), any());
        verify(capabilities, never()).updateCapabilityInfo(any(), any(), any(), any());
        verify(capabilities).updateCapabilitySyncMeta(
                eq(existing.capabilityId()), isNull(), eq("MIT"), eq("1.0.0"));
    }

    @Test
    void refreshRegistersNewIconWhenUpstreamChanged() {
        com.uwork.server.catalog.model.CapabilityDO existing =
                existingRow("1.0.0", "运营命名", "icon-old");
        byte[] png = {(byte) 0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A, 2};
        when(capabilities.findCapabilityBySource(SOURCE, "demo-a"))
                .thenReturn(Optional.of(existing));
        when(gateway.download(SOURCE, "demo-a")).thenReturn(skillPackage("demo-a", "1.0.0"));
        when(gateway.iconUrl(SOURCE, "demo-a")).thenReturn("https://cdn.example.invalid/new.png");
        when(sourceHttp.getBytes("https://cdn.example.invalid/new.png")).thenReturn(png);
        when(externalIcons.refresh(SOURCE, "demo-a", "icon-old", png)).thenReturn("icon-new");

        Map<String, Object> result = service.sync(ACTOR, "key-refresh-icon", SOURCE,
                List.of(Map.of("external_id", "demo-a")), null);

        assertThat(firstRow(result).get("result")).isEqualTo("refreshed");
        verify(externalIcons).refresh(SOURCE, "demo-a", "icon-old", png);
        verify(capabilities).updateCapabilitySyncMeta(
                eq(existing.capabilityId()), eq("icon-new"), eq("MIT"), eq("1.0.0"));
        verify(admin, never()).uploadBytes(any(), any(), any());
    }

    // ---- 首次入库闸（2026-12-04 D4/C5） ----

    @Test
    void summaryTakenFromFrontmatterDescription() {
        when(capabilities.findCapabilityBySource(eq(SOURCE), anyString())).thenReturn(Optional.empty());
        when(gateway.download(SOURCE, "demo-a")).thenReturn(skillPackage("demo-a", "1.0.0"));

        service.sync(ACTOR, "key-desc", SOURCE, List.of(Map.of("external_id", "demo-a")), null);

        ArgumentCaptor<com.uwork.server.catalog.model.CapabilityDO> row =
                ArgumentCaptor.forClass(com.uwork.server.catalog.model.CapabilityDO.class);
        verify(capabilities).insertCapability(row.capture());
        assertThat(row.getValue().summary()).isEqualTo("演示技能用途");
    }

    @Test
    void firstSyncManifestCarriesFrontmatterDescriptionAsSummary() throws Exception {
        when(capabilities.findCapabilityBySource(eq(SOURCE), anyString())).thenReturn(Optional.empty());
        when(gateway.download(SOURCE, "demo-a")).thenReturn(skillPackage("demo-a", "1.0.0"));

        service.sync(ACTOR, "key-manifest-summary", SOURCE,
                List.of(Map.of("external_id", "demo-a")), null);

        ArgumentCaptor<byte[]> archive = ArgumentCaptor.forClass(byte[].class);
        verify(admin).uploadBytes(anyString(), eq("1.0.0"), archive.capture());
        // 组包写入作者声明摘要（C3）：与同次落库的 DB summary 同值
        assertThat(capabilityJsonOf(archive.getValue()))
                .contains("\"summary\":\"演示技能用途\"");
    }

    @Test
    void missingDescriptionRejectedWithoutInterruptingBatch() {
        when(capabilities.findCapabilityBySource(eq(SOURCE), anyString())).thenReturn(Optional.empty());
        when(gateway.download(SOURCE, "demo-a")).thenReturn(skillPackageWithoutDescription("demo-a"));
        when(gateway.download(SOURCE, "demo-b")).thenReturn(skillPackage("demo-b", "1.0.0"));

        Map<String, Object> result = service.sync(ACTOR, "key-no-desc", SOURCE,
                List.of(Map.of("external_id", "demo-a"), Map.of("external_id", "demo-b")), null);

        @SuppressWarnings("unchecked")
        List<Map<String, Object>> rows = (List<Map<String, Object>>) result.get("items");
        assertThat(rows).extracting(row -> row.get("status"))
                .containsExactly("failed", "succeeded");
        assertThat(rows.get(0).get("error_code"))
                .isEqualTo(ApiError.CAPABILITY_EXTERNAL_ITEM_UNSUPPORTED);
        assertThat(rows.get(0).get("error")).isEqualTo("SKILL.md 缺 description");
        // 单条不合规不中断整批：仅合规条目建行与上传
        verify(capabilities, times(1)).insertCapability(any());
        verify(admin, times(1)).uploadBytes(anyString(), eq("1.0.0"), any());
    }

    @Test
    void missingFrontmatterRejectedOnFirstImport() {
        when(capabilities.findCapabilityBySource(eq(SOURCE), anyString())).thenReturn(Optional.empty());
        when(gateway.download(SOURCE, "demo-a")).thenReturn(skillPackageWithoutFrontmatter("demo-a"));

        Map<String, Object> result = service.sync(ACTOR, "key-no-fm", SOURCE,
                List.of(Map.of("external_id", "demo-a")), null);

        assertThat(firstRow(result).get("error_code"))
                .isEqualTo(ApiError.CAPABILITY_EXTERNAL_ITEM_UNSUPPORTED);
        verify(admin, never()).uploadBytes(any(), any(), any());
    }

    @Test
    void refreshPathUnaffectedByDescriptionGate() {
        com.uwork.server.catalog.model.CapabilityDO existing =
                existingRow("1.0.0", "运营命名", "icon-old");
        when(capabilities.findCapabilityBySource(SOURCE, "demo-a"))
                .thenReturn(Optional.of(existing));
        // 重复同步（refresh 路径）不经过首次入库闸：缺 description 仍按既有口径成功
        when(gateway.download(SOURCE, "demo-a")).thenReturn(skillPackageWithoutDescription("demo-a"));
        when(gateway.iconUrl(SOURCE, "demo-a")).thenReturn(null);

        Map<String, Object> result = service.sync(ACTOR, "key-refresh-no-desc", SOURCE,
                List.of(Map.of("external_id", "demo-a")), null);

        assertThat(firstRow(result).get("status")).isEqualTo("succeeded");
        verify(capabilities, never()).insertCapability(any());
        verify(capabilities).updateCapabilitySyncMeta(
                eq(existing.capabilityId()), isNull(), eq("MIT"), eq("1.0.0"));
    }

    private static com.uwork.server.catalog.model.CapabilityDO existingRow(
            String upstreamVersion, String displayName, String iconKey) {
        return new com.uwork.server.catalog.model.CapabilityDO(
                "skabcdefghij", "skill", SOURCE, displayName, "旧摘要", "draft",
                SOURCE, "demo-a", null, "MIT", upstreamVersion, null,
                new java.sql.Timestamp(0L), iconKey);
    }

    // ---- 夹具 ----

    private static Map<String, Object> firstRow(Map<String, Object> result) {
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> rows = (List<Map<String, Object>>) result.get("items");
        return rows.get(0);
    }

    private static CapabilityExternalDtos.SkillPackage skillPackageWithArchive(
            String externalId, byte[] archive) {
        Map<String, Object> source = new LinkedHashMap<>();
        source.put("type", SOURCE);
        return new CapabilityExternalDtos.SkillPackage(
                externalId, "演示技能", "1.0.0", "MIT", null, skillMdWithDescription(), source,
                archive);
    }

    private static byte[] zipOf(Map<String, String> entries) throws java.io.IOException {
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        try (java.util.zip.ZipOutputStream zip = new java.util.zip.ZipOutputStream(out)) {
            for (var entry : entries.entrySet()) {
                zip.putNextEntry(new java.util.zip.ZipEntry(entry.getKey()));
                zip.write(entry.getValue().getBytes(java.nio.charset.StandardCharsets.UTF_8));
                zip.closeEntry();
            }
        }
        return out.toByteArray();
    }

    private static java.util.Set<String> zipEntryNames(byte[] archive) throws java.io.IOException {
        java.util.Set<String> names = new java.util.LinkedHashSet<>();
        try (java.util.zip.ZipInputStream zip = new java.util.zip.ZipInputStream(
                new java.io.ByteArrayInputStream(archive))) {
            java.util.zip.ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                names.add(entry.getName());
            }
        }
        return names;
    }

    private static String capabilityJsonOf(byte[] archive) throws java.io.IOException {
        try (java.util.zip.ZipInputStream zip = new java.util.zip.ZipInputStream(
                new java.io.ByteArrayInputStream(archive))) {
            java.util.zip.ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                if ("capability.json".equals(entry.getName())) {
                    return new String(zip.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
                }
            }
        }
        throw new IllegalStateException("包内缺 capability.json");
    }

    private static CapabilityExternalDtos.SkillPackage skillPackage(String externalId, String version) {
        Map<String, Object> source = new LinkedHashMap<>();
        source.put("type", SOURCE);
        source.put("url", "https://example.invalid/" + externalId);
        return new CapabilityExternalDtos.SkillPackage(
                externalId, "演示技能", version, "MIT", null,
                skillMdWithDescription(), source, new byte[] {1});
    }

    /** 带 frontmatter description 的 SKILL.md（首次入库闸合规夹具）。 */
    private static String skillMdWithDescription() {
        return "---\nname: demo-skill\ndescription: 演示技能用途\n---\n\n# 演示技能\n\n正文";
    }

    /** frontmatter 但缺 description（首次入库应拒）。 */
    private static CapabilityExternalDtos.SkillPackage skillPackageWithoutDescription(
            String externalId) {
        Map<String, Object> source = new LinkedHashMap<>();
        source.put("type", SOURCE);
        return new CapabilityExternalDtos.SkillPackage(
                externalId, "演示技能", "1.0.0", "MIT", null,
                "---\nname: demo-skill\n---\n\n# 演示技能", source, new byte[] {1});
    }

    /** 无 frontmatter（首次入库应拒）。 */
    private static CapabilityExternalDtos.SkillPackage skillPackageWithoutFrontmatter(
            String externalId) {
        Map<String, Object> source = new LinkedHashMap<>();
        source.put("type", SOURCE);
        return new CapabilityExternalDtos.SkillPackage(
                externalId, "演示技能", "1.0.0", "MIT", null,
                "# 演示技能\n\n正文", source, new byte[] {1});
    }

    /** 分类字典内存夹具（同 PluginUploadServiceTest 口径，无真库）。 */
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
            return List.of();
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
        public void updateMeta(String code, String label, String description,
                               List<String> appliesTo, int sortOrder) {
            throw new UnsupportedOperationException();
        }

        @Override
        public void updateStatus(String code, String status) {
            throw new UnsupportedOperationException();
        }
    }

    // ---- R1/M4：同步建草稿工作区＋图标注册入事务（m4/M10 前置） ----

    @Test
    void syncCreatesDraftWorkspaceWithSkillMdAndResources() throws Exception {
        when(capabilities.findCapabilityBySource(eq(SOURCE), anyString())).thenReturn(Optional.empty());
        byte[] archive = zipOf(Map.of(
                "demo/SKILL.md", "# 演示技能",
                "demo/scripts/run.py", "print(1)"));
        when(gateway.download(SOURCE, "demo-a"))
                .thenReturn(skillPackageWithArchive("demo-a", archive));
        when(gateway.iconUrl(SOURCE, "demo-a")).thenReturn("https://cdn.example/icon.png");
        when(sourceHttp.getBytes("https://cdn.example/icon.png"))
                .thenReturn(new byte[] {1, 2, 3});
        when(externalIcons.registerImported(eq(SOURCE), eq("demo-a"), any()))
                .thenReturn("icon-syncgrant1");

        Map<String, Object> result = service.sync(ACTOR, "key-draft", SOURCE,
                List.of(Map.of("external_id", "demo-a")), null);

        @SuppressWarnings("unchecked")
        List<Map<String, Object>> rows = (List<Map<String, Object>>) result.get("items");
        assertThat(rows.get(0).get("status")).isEqualTo("succeeded");
        // 图标字节经事务外下载、事务内注册（行随业务事务提交/回滚）
        verify(sourceHttp).getBytes("https://cdn.example/icon.png");
        verify(externalIcons).registerImported(SOURCE, "demo-a", new byte[] {1, 2, 3});
        // 草稿工作区：SKILL.md＋resources/scripts 写入可编辑草稿（编辑器首屏）
        ArgumentCaptor<String> capabilityIds = ArgumentCaptor.forClass(String.class);
        verify(drafts).open(capabilityIds.capture(), eq(null), eq(ACTOR));
        String capabilityId = capabilityIds.getValue();
        verify(drafts).writeImported(eq(capabilityId), eq("SKILL.md"), any());
        verify(drafts).writeImported(eq(capabilityId), eq("scripts/run.py"), any());
    }

    @Test
    void businessFailureLeavesNoDraftWorkspace() {
        when(capabilities.findCapabilityBySource(eq(SOURCE), anyString())).thenReturn(Optional.empty());
        when(gateway.download(SOURCE, "demo-a")).thenReturn(skillPackage("demo-a", "1.0.0"));
        org.mockito.Mockito.doThrow(new IllegalStateException("db down"))
                .when(capabilities).insertCapability(any());

        Map<String, Object> result = service.sync(ACTOR, "key-fail", SOURCE,
                List.of(Map.of("external_id", "demo-a")), null);

        @SuppressWarnings("unchecked")
        List<Map<String, Object>> rows = (List<Map<String, Object>>) result.get("items");
        assertThat(rows.get(0).get("status")).isEqualTo("failed");
        verify(drafts, never()).open(any(), any(), any());
    }
}
