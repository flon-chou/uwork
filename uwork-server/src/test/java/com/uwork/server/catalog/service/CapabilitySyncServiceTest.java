package com.uwork.server.catalog.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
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
    private final CapabilitySyncService service = new CapabilitySyncService(
            gateway, capabilities, new CapabilityPackageBuilder(new ObjectMapper()), admin,
            idempotency, tx, audit, ClockHolder.system(), categoryService);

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

    // ---- 夹具 ----

    private static CapabilityExternalDtos.SkillPackage skillPackage(String externalId, String version) {
        Map<String, Object> source = new LinkedHashMap<>();
        source.put("type", SOURCE);
        source.put("url", "https://example.invalid/" + externalId);
        return new CapabilityExternalDtos.SkillPackage(
                externalId, "演示技能", version, "MIT", null,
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
}