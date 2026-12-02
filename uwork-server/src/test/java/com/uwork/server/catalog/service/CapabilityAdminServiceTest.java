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
    private final TransactionTemplate tx = new TransactionTemplate(mock(PlatformTransactionManager.class));
    private final ArtifactStore store = mock(ArtifactStore.class);
    private final ArtifactScanner scanner = mock(ArtifactScanner.class);
    private final ArtifactSigner signer = mock(ArtifactSigner.class);
    private final CapabilityIconRegistry icons = mock(CapabilityIconRegistry.class);
    private final SkillDraftStore drafts = mock(SkillDraftStore.class);
    private final CapabilityAdminService service = new CapabilityAdminService(
            capabilities,
            tx,
            store,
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

        verify(capabilities).updateCapabilityInfo(CAPABILITY_ID, "新名称", "新摘要", "data-ai");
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

        service.updateInfo(CAPABILITY_ID, "名称", null, null, true, " icon-abcdefghijk2 ");

        verify(capabilities).updateCapabilityIconKey(CAPABILITY_ID, "icon-abcdefghijk2");
    }

    @Test
    void updateInfoClearsIconWhenPresentButBlank() {
        when(capabilities.findCapability(CAPABILITY_ID)).thenReturn(Optional.of(capabilityRow()));
        when(capabilities.findCapabilityInfo(CAPABILITY_ID))
                .thenReturn(Optional.of(new CapabilityRepository.CapabilityInfoRow(capabilityRow(), null)));

        service.updateInfo(CAPABILITY_ID, "名称", null, null, true, "");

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
                service.updateInfo(CAPABILITY_ID, "名称", null, null, true, "http://evil/x.png"))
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
                .when(store).delete("artifact/" + CAPABILITY_ID + ".zip");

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

        verify(capabilities).updateCapabilityInfo(CAPABILITY_ID, "名称", null, null);
    }

    @Test
    void updateInfoKeepsHeldCategoryExemption() {
        // 存量持有但字典已下架：不改分类时仍可保存其余展示字段
        categoryStore.seed("legacy", List.of("plugin"), "unpublished");
        when(capabilities.findCapability(CAPABILITY_ID)).thenReturn(Optional.of(capabilityRow()));
        when(capabilities.findCapabilityInfo(CAPABILITY_ID)).thenReturn(Optional.of(
                new CapabilityRepository.CapabilityInfoRow(capabilityRow(), "legacy")));

        service.updateInfo(CAPABILITY_ID, "名称", "摘要", "legacy");

        verify(capabilities).updateCapabilityInfo(CAPABILITY_ID, "名称", "摘要", "legacy");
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
        verify(capabilities, never()).updateCapabilityInfo(any(), any(), any(), any());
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

    // ---- SEC2/M5：同版本重传竞态与锁内补偿 ----

    @Test
    void sameVersionReuploadRejectedBeforeStore() throws Exception {
        when(capabilities.findCapability(CAPABILITY_ID))
                .thenReturn(Optional.of(capabilityRow("draft")));
        when(capabilities.findCapabilityForUpdate(CAPABILITY_ID))
                .thenReturn(Optional.of(capabilityRow("draft")));
        when(capabilities.versionExists(CAPABILITY_ID, "1.0.0")).thenReturn(true);

        assertThatThrownBy(() -> service.uploadBytes(
                CAPABILITY_ID, "1.0.0", new byte[] {1, 2, 3}))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_VERSION_EXISTS));
        // 输家在建行前即被拒：绝不触碰赢家已落盘的归档
        verify(store, never()).store(any(), any(), any());
        verify(store, never()).delete(any());
    }

    @Test
    void uploadInsertFailureCompensatesArchiveInsideLockedTx() throws Exception {
        when(capabilities.findCapability(CAPABILITY_ID))
                .thenReturn(Optional.of(capabilityRow("draft")));
        when(capabilities.findCapabilityForUpdate(CAPABILITY_ID))
                .thenReturn(Optional.of(capabilityRow("draft")));
        when(capabilities.versionExists(CAPABILITY_ID, "1.0.0")).thenReturn(false);
        when(scanner.scan(any(), any())).thenReturn(
                new ArtifactScanner.ScanResult("{}", 1, 8, false));
        when(signer.signDigest(any())).thenReturn("sig");
        when(store.store(CAPABILITY_ID, "1.0.0", new byte[] {1, 2, 3}))
                .thenReturn("artifact/v1.zip");
        doThrow(new IllegalStateException("db down")).when(capabilities).insertVersion(any());

        assertThatThrownBy(() -> service.uploadBytes(
                CAPABILITY_ID, "1.0.0", new byte[] {1, 2, 3}))
                .isInstanceOf(IllegalStateException.class);
        // 持锁事务内补偿删除自写归档（行未提交）
        verify(store).delete("artifact/v1.zip");
    }
}
