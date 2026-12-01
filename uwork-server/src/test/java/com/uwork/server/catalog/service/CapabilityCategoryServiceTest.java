package com.uwork.server.catalog.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;

import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.AuditPort;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;

/**
 * 分类字典服务单测（§3.17 校验口径）：空选择放行、合法单选通过、不存在/未发布/appliesTo 不覆盖拒绝、
 * 存量已持有 code 豁免、下架与恢复、code 唯一校验与管理面引用计数透出。仓储经内存夹具注入，无真库。
 */
class CapabilityCategoryServiceTest {

    private final InMemoryStore store = new InMemoryStore();
    private final AuditPort audit = mock(AuditPort.class);
    private final CapabilityCategoryService service = new CapabilityCategoryService(store, audit);

    @Test
    void emptySelectionPassesAsUnclassified() {
        assertThatCode(() -> service.validateSingle("skill", null, null)).doesNotThrowAnyException();
        assertThatCode(() -> service.validateSingle("skill", "  ", "old")).doesNotThrowAnyException();
    }

    @Test
    void validPublishedCategoryPasses() {
        store.seed("data-ai", List.of("plugin", "skill", "connector"), "published");
        assertThatCode(() -> service.validateSingle("skill", "data-ai", null)).doesNotThrowAnyException();
    }

    @Test
    void unknownCategoryRejected() {
        assertInvalid(() -> service.validateSingle("skill", "ghost", null), "分类不存在");
    }

    @Test
    void unpublishedCategoryRejected() {
        store.seed("legacy", List.of("skill"), "unpublished");
        assertInvalid(() -> service.validateSingle("skill", "legacy", null), "已下架");
    }

    @Test
    void appliesToMismatchRejected() {
        store.seed("game-spatial", List.of("plugin", "skill"), "published");
        assertInvalid(() -> service.validateSingle("connector", "game-spatial", null), "不适用");
    }

    @Test
    void heldCodeExemptEvenIfUnpublishedOrMismatched() {
        store.seed("legacy", List.of("skill"), "unpublished");
        assertThatCode(() -> service.validateSingle("connector", "legacy", "legacy"))
                .doesNotThrowAnyException();
    }

    @Test
    void unknownKindRejected() {
        assertInvalid(() -> service.validateSingle("tool", "data-ai", null), "未知能力类型");
        assertInvalid(() -> service.listPublished("tool"), "未知能力类型");
    }

    @Test
    void createValidatesCodeLabelAndAppliesTo() {
        store.seed("data-ai", List.of("skill"), "published");
        assertInvalid(() -> service.create("data-ai", "重复", null, List.of("skill"), 1), "已存在");
        assertInvalid(() -> service.create("Bad Code", "非法", null, List.of("skill"), 1), "code");
        assertInvalid(() -> service.create("new-one", " ", null, List.of("skill"), 1), "显示名");
        assertInvalid(() -> service.create("new-one", "新类", null, List.of(), 1), "至少适用");
        assertInvalid(() -> service.create("new-one", "新类", null, List.of("tool"), 1), "未知能力类型");
    }

    @Test
    void createWritesPublishedRowAndAudits() {
        CapabilityCategoryService.CategoryRow row =
                service.create("new-one", "新类", "判定口径", List.of("skill", "connector"), null);

        assertThat(row.status()).isEqualTo("published");
        assertThat(row.sortOrder()).isZero();
        assertThat(store.findByCode("new-one")).isPresent();
        verify(audit).write(
                eq("admin.capability_category.created"),
                eq("capability_category"),
                eq("new-one"),
                isNull(),
                any());
    }

    @Test
    void updateKeepsCodeAndAuditsBeforeAfter() {
        store.seed("data-ai", List.of("skill"), "published");

        CapabilityCategoryService.CategoryRow row =
                service.update("data-ai", "数据智能", "新口径", List.of("plugin", "skill"), 4);

        assertThat(row.code()).isEqualTo("data-ai");
        assertThat(row.label()).isEqualTo("数据智能");
        assertThat(row.appliesTo()).containsExactly("plugin", "skill");
        assertThat(store.findByCode("data-ai")).get()
                .extracting(CapabilityCategoryService.CategoryRow::label)
                .isEqualTo("数据智能");
        verify(audit).write(
                eq("admin.capability_category.updated"),
                eq("capability_category"),
                eq("data-ai"),
                any(),
                any());
    }

    @Test
    void delistHidesCategoryFromPublishedAndRestoreBringsItBack() {
        store.seed("data-ai", List.of("skill"), "published");

        CapabilityCategoryService.CategoryRow delisted = service.delist("data-ai");
        assertThat(delisted.status()).isEqualTo("unpublished");
        assertThat(service.listPublished(null)).isEmpty();
        assertThat(service.manage()).singleElement()
                .extracting(CapabilityCategoryService.CategoryRow::status)
                .isEqualTo("unpublished");

        CapabilityCategoryService.CategoryRow restored = service.restore("data-ai");
        assertThat(restored.status()).isEqualTo("published");
        assertThat(service.listPublished("skill")).singleElement()
                .extracting(CapabilityCategoryService.CategoryRow::code)
                .isEqualTo("data-ai");
    }

    @Test
    void unknownCodeOnUpdateDelistRestoreRejected() {
        assertInvalid(() -> service.update("ghost", "名", null, List.of("skill"), 0), "不存在");
        assertInvalid(() -> service.delist("ghost"), "不存在");
        assertInvalid(() -> service.restore("ghost"), "不存在");
    }

    @Test
    void listPublishedFiltersByKindAndManageCarriesReferenceCount() {
        store.seed("data-ai", List.of("skill", "connector"), "published");
        store.seed("game-spatial", List.of("plugin", "skill"), "published");
        store.seed("legacy", List.of("skill"), "unpublished");
        store.rows.put("data-ai", new CapabilityCategoryService.CategoryRow(
                "data-ai", "data-ai", null, List.of("skill", "connector"), 1, "published", 7L));

        assertThat(service.listPublished("plugin")).extracting(CapabilityCategoryService.CategoryRow::code)
                .containsExactly("game-spatial");
        assertThat(service.manage()).filteredOn(row -> row.code().equals("data-ai"))
                .singleElement()
                .extracting(CapabilityCategoryService.CategoryRow::referenceCount)
                .isEqualTo(7L);
        assertThat(service.manage()).filteredOn(row -> row.code().equals("legacy"))
                .singleElement()
                .extracting(CapabilityCategoryService.CategoryRow::status)
                .isEqualTo("unpublished");
    }

    private static void assertInvalid(Runnable action, String detailFragment) {
        assertThatThrownBy(action::run)
                .isInstanceOfSatisfying(ApiException.class, error -> {
                    assertThat(error.code()).isEqualTo(ApiError.CAPABILITY_CATEGORY_INVALID);
                    assertThat(error.status().value()).isEqualTo(400);
                    assertThat(error.getMessage()).contains(detailFragment);
                });
    }

    /** 内存仓储夹具：按 code 存取，published 过滤与 kind 过滤与真库语义一致。 */
    private static final class InMemoryStore implements CapabilityCategoryStore {

        final Map<String, CapabilityCategoryService.CategoryRow> rows = new LinkedHashMap<>();

        void seed(String code, List<String> appliesTo, String status) {
            rows.put(code, new CapabilityCategoryService.CategoryRow(
                    code, code, null, appliesTo, rows.size() + 1, status, null));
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
            return new ArrayList<>(rows.values());
        }

        @Override
        public void insert(CapabilityCategoryService.CategoryRow row) {
            rows.put(row.code(), row);
        }

        @Override
        public void updateMeta(
                String code, String label, String description, List<String> appliesTo, int sortOrder) {
            CapabilityCategoryService.CategoryRow existing = rows.get(code);
            rows.put(code, new CapabilityCategoryService.CategoryRow(
                    code, label, description, appliesTo, sortOrder,
                    existing.status(), existing.referenceCount()));
        }

        @Override
        public void updateStatus(String code, String status) {
            CapabilityCategoryService.CategoryRow existing = rows.get(code);
            rows.put(code, new CapabilityCategoryService.CategoryRow(
                    code, existing.label(), existing.description(), existing.appliesTo(),
                    existing.sortOrder(), status, existing.referenceCount()));
        }
    }
}