package com.uwork.server.catalog.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.uwork.server.catalog.dao.CapabilityRepository;
import com.uwork.server.catalog.storage.ArtifactStorage;
import com.uwork.server.catalog.model.CapabilityVersionDO;
import com.uwork.server.catalog.model.CapabilityDO;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.AuditPort;
import com.uwork.server.common.ClockHolder;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.ObjectMapper;

/**
 * 能力编辑信息单测（§3.17 PUT info；V15 D5）：能力级 display_name/summary/category_code/icon_key；
 * 分类校验含存量豁免；icon_key 携带须命中本地注册表、未携带不改；身份锚点不在更新面。
 * 仓储/上传链路 Mock 注入，无真库。
 */
class CapabilityAdminServiceTest {

    private static final String CAPABILITY_ID = "pluginabc234";

    private final CapabilityRepository capabilities = mock(CapabilityRepository.class);
    private final AuditPort audit = mock(AuditPort.class);
    private final InMemoryCategoryStore categoryStore = new InMemoryCategoryStore();
    private final CapabilityCategoryService categoryService =
            new CapabilityCategoryService(categoryStore, mock(AuditPort.class));
    private final PlatformTransactionManager platformTx = mock(PlatformTransactionManager.class);
    private final TransactionTemplate tx = new TransactionTemplate(platformTx);
    private final ArtifactStorage storage = mock(ArtifactStorage.class);
    private final ArtifactScanner scanner = mock(ArtifactScanner.class);
    private final ArtifactSigner signer = mock(ArtifactSigner.class);
    private final CapabilityIconRegistry icons = mock(CapabilityIconRegistry.class);
    private final SkillDraftStore drafts = mock(SkillDraftStore.class);
    private final CapabilityAdminService service = new CapabilityAdminService(
            capabilities,
            tx,
            storage,
            scanner,
            signer,
            audit,
            ClockHolder.system(),
            new ObjectMapper(),
            categoryService,
            icons,
            drafts);

    @Test
    void updateInfoWritesDisplayFieldsWithValidCategory() {
        categoryStore.seed("data-ai", List.of("plugin", "skill", "connector"), "published");
        when(capabilities.findCapability(CAPABILITY_ID)).thenReturn(Optional.of(capabilityRow()));
        when(capabilities.findCapabilityInfo(CAPABILITY_ID))
                .thenReturn(Optional.of(new CapabilityRepository.CapabilityInfoRow(capabilityRow(), null)));

        service.updateInfo(CAPABILITY_ID, " 新名称 ", " 新摘要 ", "data-ai");

        verify(capabilities).updateCapabilityInfo(CAPABILITY_ID, "新名称", "data-ai");
        verify(capabilities).updateCapabilityOverride(CAPABILITY_ID, "新摘要");
        verify(audit).write(
                org.mockito.ArgumentMatchers.eq("admin.capability.info.updated"),
                org.mockito.ArgumentMatchers.eq("capability"),
                org.mockito.ArgumentMatchers.eq(CAPABILITY_ID),
                any(),
                any());
    }

    @Test
    void updateInfoSetsRegisteredIconKey() {
        when(capabilities.findCapability(CAPABILITY_ID)).thenReturn(Optional.of(capabilityRow()));
        when(capabilities.findCapabilityInfo(CAPABILITY_ID))
                .thenReturn(Optional.of(new CapabilityRepository.CapabilityInfoRow(capabilityRow(), null)));
        when(icons.isValid("icon-abcdefghijk2")).thenReturn(true);

        service.updateInfo(CAPABILITY_ID, "名称", null, null, false, true, " icon-abcdefghijk2 ");

        verify(capabilities).updateCapabilityIconKey(CAPABILITY_ID, "icon-abcdefghijk2");
    }

    @Test
    void updateInfoClearsIconWhenPresentButBlank() {
        when(capabilities.findCapability(CAPABILITY_ID)).thenReturn(Optional.of(capabilityRow()));
        when(capabilities.findCapabilityInfo(CAPABILITY_ID))
                .thenReturn(Optional.of(new CapabilityRepository.CapabilityInfoRow(capabilityRow(), null)));

        service.updateInfo(CAPABILITY_ID, "名称", null, null, false, true, "");

        verify(capabilities).updateCapabilityIconKey(CAPABILITY_ID, null);
    }

    @Test
    void updateInfoWithoutIconFieldKeepsExistingIcon() {
        when(capabilities.findCapability(CAPABILITY_ID)).thenReturn(Optional.of(capabilityRow()));
        when(capabilities.findCapabilityInfo(CAPABILITY_ID))
                .thenReturn(Optional.of(new CapabilityRepository.CapabilityInfoRow(capabilityRow(), null)));

        service.updateInfo(CAPABILITY_ID, "名称", null, null);

        verify(capabilities, never()).updateCapabilityIconKey(any(), any());
    }

    @Test
    void updateInfoRejectsUnregisteredIconKey() {
        when(capabilities.findCapability(CAPABILITY_ID)).thenReturn(Optional.of(capabilityRow()));
        when(capabilities.findCapabilityInfo(CAPABILITY_ID))
                .thenReturn(Optional.of(new CapabilityRepository.CapabilityInfoRow(capabilityRow(), null)));
        when(icons.isValid("http://evil/x.png")).thenReturn(false);

        assertThatThrownBy(() ->
                service.updateInfo(CAPABILITY_ID, "名称", null, null, false, true, "http://evil/x.png"))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_ICON_KEY_INVALID));
        verify(capabilities, never()).updateCapabilityIconKey(any(), any());
    }

    // ---- 能力删除（D3） ----

    @Test
    void deleteDraftCapabilityRemovesRowsArtifactsAndDraftWorkspace() {
        when(capabilities.findCapabilityForUpdate(CAPABILITY_ID))
                .thenReturn(Optional.of(capabilityRow("draft")));
        when(capabilities.listVersions(CAPABILITY_ID, false)).thenReturn(List.of(versionRow()));

        Map<String, Object> result = service.deleteCapability(CAPABILITY_ID);

        assertThat(result.get("deleted")).isEqualTo(true);
        assertThat(result.get("versions_deleted")).isEqualTo(1);
        // M3：删除在持锁事务内重读（FOR UPDATE）后再列举/删除
        verify(capabilities).findCapabilityForUpdate(CAPABILITY_ID);
        verify(capabilities).deleteVersions(CAPABILITY_ID);
        verify(capabilities).deleteCapabilityRow(CAPABILITY_ID);
        verify(drafts).clear(CAPABILITY_ID);
        verify(audit).write(
                org.mockito.ArgumentMatchers.eq("admin.capability.deleted"),
                org.mockito.ArgumentMatchers.eq("capability"),
                org.mockito.ArgumentMatchers.eq(CAPABILITY_ID),
                any(), any());
    }

    @Test
    void publishLocksCapabilityRowBeforeStateCas() {
        when(capabilities.findCapabilityForUpdate(CAPABILITY_ID))
                .thenReturn(Optional.of(capabilityRow("draft")));
        when(capabilities.findVersion(CAPABILITY_ID, "1.0.0"))
                .thenReturn(Optional.of(versionRow()));
        when(capabilities.casVersionStatus(
                org.mockito.ArgumentMatchers.eq(CAPABILITY_ID),
                org.mockito.ArgumentMatchers.eq("1.0.0"), any(),
                org.mockito.ArgumentMatchers.eq("published"))).thenReturn(1);
        when(capabilities.findCapability(CAPABILITY_ID))
                .thenReturn(Optional.of(capabilityRow("draft")));
        when(capabilities.findVersion(CAPABILITY_ID, "1.0.0"))
                .thenReturn(Optional.of(versionRow()));

        service.publish(CAPABILITY_ID, "1.0.0");

        // M3：发布先锁能力行（与删除/上传串行），锁内重读版本后 CAS
        var order = inOrder(capabilities);
        order.verify(capabilities).findCapabilityForUpdate(CAPABILITY_ID);
        order.verify(capabilities).findVersion(CAPABILITY_ID, "1.0.0");
        order.verify(capabilities).casVersionStatus(
                org.mockito.ArgumentMatchers.eq(CAPABILITY_ID),
                org.mockito.ArgumentMatchers.eq("1.0.0"), any(),
                org.mockito.ArgumentMatchers.eq("published"));
    }

    @Test
    void deleteRetiredCapabilityAllowed() {
        when(capabilities.findCapabilityForUpdate(CAPABILITY_ID))
                .thenReturn(Optional.of(capabilityRow("retired")));
        when(capabilities.listVersions(CAPABILITY_ID, false)).thenReturn(List.of());

        service.deleteCapability(CAPABILITY_ID);

        verify(capabilities).deleteCapabilityRow(CAPABILITY_ID);
    }

    @Test
    void deletePublishedCapabilityRejectedWithRegisteredCode() {
        when(capabilities.findCapabilityForUpdate(CAPABILITY_ID))
                .thenReturn(Optional.of(capabilityRow("published")));

        assertThatThrownBy(() -> service.deleteCapability(CAPABILITY_ID))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_DELETE_STATE_INVALID));
        verify(capabilities, never()).deleteCapabilityRow(any());
        verify(drafts, never()).clear(any());
    }

    @Test
    void deleteReportsArtifactWarningsWithoutFailing() {
        when(capabilities.findCapabilityForUpdate(CAPABILITY_ID))
                .thenReturn(Optional.of(capabilityRow("draft")));
        when(capabilities.listVersions(CAPABILITY_ID, false)).thenReturn(List.of(versionRow()));
        doThrow(new IllegalStateException("磁盘不可写"))
                .when(storage).delete("artifact/" + CAPABILITY_ID + ".zip");

        Map<String, Object> result = service.deleteCapability(CAPABILITY_ID);

        assertThat(result.get("deleted")).isEqualTo(true);
        assertThat(String.valueOf(result.get("warnings"))).contains("磁盘不可写");
    }

    @Test
    void updateInfoClearsSummaryAndCategoryWithBlankValues() {
        when(capabilities.findCapability(CAPABILITY_ID)).thenReturn(Optional.of(capabilityRow()));
        when(capabilities.findCapabilityInfo(CAPABILITY_ID)).thenReturn(Optional.of(
                new CapabilityRepository.CapabilityInfoRow(capabilityRow(), "data-ai")));

        service.updateInfo(CAPABILITY_ID, "名称", "", "");

        verify(capabilities).updateCapabilityInfo(CAPABILITY_ID, "名称", null);
        verify(capabilities).updateCapabilityOverride(CAPABILITY_ID, null);
    }

    @Test
    void updateInfoSummaryWritesOverrideAndEmptyClears() {
        when(capabilities.findCapability(CAPABILITY_ID)).thenReturn(Optional.of(capabilityRow()));
        when(capabilities.findCapabilityInfo(CAPABILITY_ID)).thenReturn(Optional.of(
                new CapabilityRepository.CapabilityInfoRow(capabilityRow(), null)));

        service.updateInfo(CAPABILITY_ID, "技能创建", "运营覆盖", null, true, false, null);

        verify(capabilities).updateCapabilityOverride(CAPABILITY_ID, "运营覆盖");
        verify(capabilities).updateCapabilityInfo(CAPABILITY_ID, "技能创建", null);
        verify(capabilities, never()).updateCapabilityDerived(any(), any(), any());

        service.updateInfo(CAPABILITY_ID, "技能创建", "", null, true, false, null);

        verify(capabilities).updateCapabilityOverride(CAPABILITY_ID, null);
        verify(capabilities, never()).updateCapabilityDerived(any(), any(), any());
    }

    @Test
    void updateInfoWithoutSummaryFieldKeepsExistingOverride() {
        when(capabilities.findCapability(CAPABILITY_ID)).thenReturn(Optional.of(capabilityRow()));
        when(capabilities.findCapabilityInfo(CAPABILITY_ID)).thenReturn(Optional.of(
                new CapabilityRepository.CapabilityInfoRow(capabilityRow(), null)));

        // summaryPresent=false（请求未携带 summary 键）＝不触碰覆盖列
        service.updateInfo(CAPABILITY_ID, "名称", null, null, false, false, null);

        verify(capabilities, never()).updateCapabilityOverride(any(), any());
        verify(capabilities, never()).updateCapabilityDerived(any(), any(), any());
    }

    @Test
    void updateInfoKeepsHeldCategoryExemption() {
        // 存量持有但字典已下架：不改分类时仍可保存其余展示字段
        categoryStore.seed("legacy", List.of("plugin"), "unpublished");
        when(capabilities.findCapability(CAPABILITY_ID)).thenReturn(Optional.of(capabilityRow()));
        when(capabilities.findCapabilityInfo(CAPABILITY_ID)).thenReturn(Optional.of(
                new CapabilityRepository.CapabilityInfoRow(capabilityRow(), "legacy")));

        service.updateInfo(CAPABILITY_ID, "名称", "摘要", "legacy");

        verify(capabilities).updateCapabilityInfo(CAPABILITY_ID, "名称", "legacy");
        verify(capabilities).updateCapabilityOverride(CAPABILITY_ID, "摘要");
    }

    @Test
    void updateInfoRejectsBlankDisplayNameAndInvalidCategory() {
        when(capabilities.findCapability(CAPABILITY_ID)).thenReturn(Optional.of(capabilityRow()));
        when(capabilities.findCapabilityInfo(CAPABILITY_ID))
                .thenReturn(Optional.of(new CapabilityRepository.CapabilityInfoRow(capabilityRow(), null)));

        assertThatThrownBy(() -> service.updateInfo(CAPABILITY_ID, "  ", null, null))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("display_name");
        assertThatThrownBy(() -> service.updateInfo(CAPABILITY_ID, "名称", null, "ghost"))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_CATEGORY_INVALID));
        verify(capabilities, never()).updateCapabilityInfo(any(), any(), any());
    }

    private static CapabilityDO capabilityRow() {
        return capabilityRow("published");
    }

    private static CapabilityDO capabilityRow(String status) {
        return new CapabilityDO(CAPABILITY_ID, "plugin", "acme", "原名称", "原摘要", status,
                "manual", null, null, null, null, null, Timestamp.from(Instant.now()));
    }

    private static CapabilityVersionDO versionRow() {
        return new CapabilityVersionDO(
                "verabcdefgh1", CAPABILITY_ID, "1.0.0", "a".repeat(64),
                "artifact/" + CAPABILITY_ID + ".zip", "sig", "[]", "{}", "draft",
                null, Timestamp.from(Instant.now()));
    }

    /** 分类字典内存夹具（与 CapabilityCategoryServiceTest 同口径）。 */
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

    // ---- SEC2/M5＋SEC3/m1：同版本重传竞态与上传补偿 ----

    @Test
    void sameVersionReuploadRejectedBeforeStore() throws Exception {
        when(capabilities.findCapability(CAPABILITY_ID))
                .thenReturn(Optional.of(capabilityRow("draft")));
        when(capabilities.findCapabilityForUpdate(CAPABILITY_ID))
                .thenReturn(Optional.of(capabilityRow("draft")));
        when(capabilities.versionExists(CAPABILITY_ID, "1.0.0")).thenReturn(true);
        when(scanner.scan(any(), any())).thenReturn(
                new ArtifactScanner.ScanResult(manifestJson(CAPABILITY_ID, "plugin", "1.0.0"), 1, 8, false));

        assertThatThrownBy(() -> service.uploadBytes(
                CAPABILITY_ID, "1.0.0", new byte[] {1, 2, 3}))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_VERSION_EXISTS));
        // 输家在建行前即被拒：绝不触碰赢家已落盘的归档
        verify(storage, never()).put(any(), any());
        verify(storage, never()).delete(any());
    }

    @Test
    void uploadBytesRejectsManifestCapabilityIdMismatch() {
        when(capabilities.findCapability(CAPABILITY_ID))
                .thenReturn(Optional.of(capabilityRow("draft")));
        when(scanner.scan(any(), any())).thenReturn(new ArtifactScanner.ScanResult(
                manifestJson("skbbbbbbbbbb", "plugin", "1.0.0"), 1, 8, false));

        assertThatThrownBy(() -> service.uploadBytes(CAPABILITY_ID, "1.0.0", new byte[] {1, 2, 3}))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_MANIFEST_INVALID));
        verify(storage, never()).put(any(), any());
        verify(capabilities, never()).insertVersion(any());
    }

    @Test
    void uploadBytesRejectsManifestVersionMismatch() {
        when(capabilities.findCapability(CAPABILITY_ID))
                .thenReturn(Optional.of(capabilityRow("draft")));
        when(scanner.scan(any(), any())).thenReturn(new ArtifactScanner.ScanResult(
                manifestJson(CAPABILITY_ID, "plugin", "2.0.0"), 1, 8, false));

        assertThatThrownBy(() -> service.uploadBytes(CAPABILITY_ID, "1.0.0", new byte[] {1, 2, 3}))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_MANIFEST_INVALID));
        verify(storage, never()).put(any(), any());
        verify(capabilities, never()).insertVersion(any());
    }

    @Test
    void uploadBytesRejectsManifestKindMismatch() {
        when(capabilities.findCapability(CAPABILITY_ID))
                .thenReturn(Optional.of(capabilityRow("draft")));
        when(scanner.scan(any(), any())).thenReturn(new ArtifactScanner.ScanResult(
                manifestJson(CAPABILITY_ID, "skill", "1.0.0"), 1, 8, false));

        assertThatThrownBy(() -> service.uploadBytes(CAPABILITY_ID, "1.0.0", new byte[] {1, 2, 3}))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_MANIFEST_INVALID));
        verify(storage, never()).put(any(), any());
        verify(capabilities, never()).insertVersion(any());
    }

    @Test
    void uploadInsertFailureCompensatesArchiveAfterRollback() throws Exception {
        when(capabilities.findCapability(CAPABILITY_ID))
                .thenReturn(Optional.of(capabilityRow("draft")));
        when(capabilities.findCapabilityForUpdate(CAPABILITY_ID))
                .thenReturn(Optional.of(capabilityRow("draft")));
        when(capabilities.versionExists(CAPABILITY_ID, "1.0.0")).thenReturn(false);
        when(scanner.scan(any(), any())).thenReturn(
                new ArtifactScanner.ScanResult(manifestJson(CAPABILITY_ID, "plugin", "1.0.0"), 1, 8, false));
        when(signer.signDigest(any())).thenReturn("sig");
        when(storage.put(any(), any())).thenReturn("artifact/v1.zip");
        doThrow(new IllegalStateException("db down")).when(capabilities).insertVersion(any());

        assertThatThrownBy(() -> service.uploadBytes(
                CAPABILITY_ID, "1.0.0", new byte[] {1, 2, 3}))
                .isInstanceOf(IllegalStateException.class);
        // m1：回滚后新事务锁能力行重读版本（不存在）→ 补偿删除自写归档
        verify(capabilities, org.mockito.Mockito.times(2)).findCapabilityForUpdate(CAPABILITY_ID);
        verify(storage).delete("artifact/v1.zip");
    }

    /** SEC3 m1：commit 异常边界——回调成功但提交失败时仍补偿（版本确认不存在才删）。 */
    @Test
    void commitFailureCompensatesArchiveWhenVersionAbsent() throws Exception {
        stubSuccessfulUpload();
        // 首次提交失败（主事务）；补偿探针的新事务提交放行
        doThrow(new IllegalStateException("commit failed"))
                .doNothing().when(platformTx).commit(org.mockito.ArgumentMatchers.isNull());

        assertThatThrownBy(() -> service.uploadBytes(
                CAPABILITY_ID, "1.0.0", new byte[] {1, 2, 3}))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("commit failed");
        // 补偿前新事务锁能力行重读 versionExists=false → 删除归档
        verify(capabilities, org.mockito.Mockito.times(2)).findCapabilityForUpdate(CAPABILITY_ID);
        verify(storage).delete("artifact/v1.zip");
    }

    /** SEC3 m1：提交结果不明但版本已落库（并发同内容重传赢家已提交）→ 保留归档不误删。 */
    @Test
    void commitFailureKeepsArchiveWhenVersionPresent() throws Exception {
        stubSuccessfulUpload();
        // 主事务锁内复核 versionExists=false；补偿探针重读=true（视为赢家已提交/提交已生效）
        when(capabilities.versionExists(CAPABILITY_ID, "1.0.0")).thenReturn(false, true);
        doThrow(new IllegalStateException("commit uncertain"))
                .doNothing().when(platformTx).commit(org.mockito.ArgumentMatchers.isNull());

        assertThatThrownBy(() -> service.uploadBytes(
                CAPABILITY_ID, "1.0.0", new byte[] {1, 2, 3}))
                .isInstanceOf(IllegalStateException.class);
        verify(capabilities, org.mockito.Mockito.times(2)).findCapabilityForUpdate(CAPABILITY_ID);
        verify(storage, never()).delete(any());
    }

    /**
     * FINAL M3：补偿删除在探针事务的能力行锁内完成——versionExists=false 后、锁释放前删除，
     * 并发同内容重传被同一把锁串行，不会在赢家提交后误删其归档。
     * 以调用顺序证明：主事务 commit（失败）→ storage.delete（锁内）→ 探针事务 commit（锁释放）。
     */
    @Test
    void compensationDeletesInsideProbeLockBeforeCommit() throws Exception {
        stubSuccessfulUpload();
        doThrow(new IllegalStateException("commit failed"))
                .doNothing().when(platformTx).commit(org.mockito.ArgumentMatchers.isNull());

        assertThatThrownBy(() -> service.uploadBytes(
                CAPABILITY_ID, "1.0.0", new byte[] {1, 2, 3}))
                .isInstanceOf(IllegalStateException.class);

        org.mockito.InOrder order = inOrder(platformTx, storage);
        order.verify(platformTx).commit(org.mockito.ArgumentMatchers.isNull());  // 主事务（失败）
        order.verify(storage).delete("artifact/v1.zip");                          // 行锁内删除
        order.verify(platformTx).commit(org.mockito.ArgumentMatchers.isNull());  // 探针事务提交
    }

    private static String manifestJson(String capabilityId, String kind, String version) {
        return "{\"capability_id\":\"" + capabilityId + "\",\"kind\":\"" + kind
                + "\",\"version\":\"" + version + "\",\"display_name\":\"原名称\"}";
    }

    private void stubSuccessfulUpload() throws Exception {
        when(capabilities.findCapability(CAPABILITY_ID))
                .thenReturn(Optional.of(capabilityRow("draft")));
        when(capabilities.findCapabilityForUpdate(CAPABILITY_ID))
                .thenReturn(Optional.of(capabilityRow("draft")));
        when(capabilities.versionExists(CAPABILITY_ID, "1.0.0")).thenReturn(false);
        when(scanner.scan(any(), any())).thenReturn(
                new ArtifactScanner.ScanResult(manifestJson(CAPABILITY_ID, "plugin", "1.0.0"), 1, 8, false));
        when(signer.signDigest(any())).thenReturn("sig");
        when(storage.put(any(), any())).thenReturn("artifact/v1.zip");
    }
}
