package com.uwork.server.modelgateway.channel.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.uwork.server.common.AuditPort;
import com.uwork.server.modelgateway.adapter.service.ModelAdapterService;
import com.uwork.server.modelgateway.channel.dao.OverlayRepository;
import com.uwork.server.modelgateway.channel.model.OverlayDO;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

/** 覆盖层发布先原子建行/取排他锁，再持锁读 before、写业务值，最后重读实际行。 */
class OverlayAdminServiceTest {

    private final StubOverlayRepository overlays = new StubOverlayRepository();
    private final ModelAdapterService models = mock(ModelAdapterService.class);
    private final AuditPort audit = mock(AuditPort.class);
    private final OverlayAdminService service = new OverlayAdminService(overlays, models, audit);

    @Test
    void publishWritesDefaultsThenExplicitDisplayNameAndUsesPersistedRowForReturnAndAudit() {
        overlays.before = new OverlayDO(
                "deepseek-chat", true, "high", "旧显示名",
                Timestamp.from(Instant.parse("2026-11-29T10:00:00Z")));
        overlays.persisted = new OverlayDO(
                "deepseek-chat", false, "off", "数据库实际显示名",
                Timestamp.from(Instant.parse("2026-11-29T10:00:01Z")));
        when(models.metadata("deepseek-chat")).thenReturn(Optional.empty());

        OverlayDO returned = service.publish(
                "deepseek-chat", false, "off", "请求显示名", true);

        assertThat(overlays.calls).containsExactly(
                "ensureRowForUpdate", "findForUpdate", "updateDefaults",
                "updateDisplayName", "findForUpdate");
        assertThat(overlays.ensuredModelId).isEqualTo("deepseek-chat");
        assertThat(overlays.defaultsModelId).isEqualTo("deepseek-chat");
        assertThat(overlays.defaultsAvailable).isFalse();
        assertThat(overlays.defaultsLevel).isEqualTo("off");
        assertThat(overlays.displayNameUpdates).containsExactly("请求显示名");
        assertThat(returned).isEqualTo(overlays.persisted);
        assertThat(returned.updatedAt())
                .isEqualTo(Timestamp.from(Instant.parse("2026-11-29T10:00:01Z")));
        assertAudit(
                Map.of("is_available", true, "default_level", "high", "display_name", "旧显示名"),
                Map.of("is_available", false, "default_level", "off",
                        "display_name", "数据库实际显示名"));
    }

    @Test
    void publishOmittedDisplayNameSkipsNameWriteAndAuditsActualLockedRow() {
        overlays.before = new OverlayDO(
                "deepseek-chat", true, "high", "并发提交显示名",
                Timestamp.from(Instant.parse("2026-11-29T10:00:00Z")));
        overlays.persisted = new OverlayDO(
                "deepseek-chat", false, "off", "并发提交显示名",
                Timestamp.from(Instant.parse("2026-11-29T10:00:01Z")));
        when(models.metadata("deepseek-chat")).thenReturn(Optional.empty());

        OverlayDO returned = service.publish(
                "deepseek-chat", false, "off", null, false);

        assertThat(overlays.calls).containsExactly(
                "ensureRowForUpdate", "findForUpdate", "updateDefaults", "findForUpdate");
        assertThat(overlays.ensuredModelId).isEqualTo("deepseek-chat");
        assertThat(overlays.defaultsModelId).isEqualTo("deepseek-chat");
        assertThat(overlays.defaultsAvailable).isFalse();
        assertThat(overlays.defaultsLevel).isEqualTo("off");
        assertThat(overlays.displayNameUpdates).isEmpty();
        assertThat(returned).isEqualTo(overlays.persisted);
        assertAudit(
                Map.of("is_available", true, "default_level", "high",
                        "display_name", "并发提交显示名"),
                Map.of("is_available", false, "default_level", "off",
                        "display_name", "并发提交显示名"));
    }

    @Test
    void firstPublishAuditsDatabaseDefaultRowReadUnderLock() {
        overlays.before = new OverlayDO(
                "deepseek-chat", false, "medium", null,
                Timestamp.from(Instant.parse("2026-11-29T10:00:00Z")));
        overlays.persisted = new OverlayDO(
                "deepseek-chat", true, "high", null,
                Timestamp.from(Instant.parse("2026-11-29T10:00:01Z")));
        when(models.metadata("deepseek-chat")).thenReturn(Optional.empty());

        OverlayDO returned = service.publish(
                "deepseek-chat", true, "high", null, false);

        assertThat(overlays.calls).containsExactly(
                "ensureRowForUpdate", "findForUpdate", "updateDefaults", "findForUpdate");
        assertThat(returned).isEqualTo(overlays.persisted);
        Map<String, Object> defaultBefore = new LinkedHashMap<>();
        defaultBefore.put("is_available", false);
        defaultBefore.put("default_level", "medium");
        defaultBefore.put("display_name", null);
        Map<String, Object> publishedAfter = new LinkedHashMap<>();
        publishedAfter.put("is_available", true);
        publishedAfter.put("default_level", "high");
        publishedAfter.put("display_name", null);
        assertAudit(defaultBefore, publishedAfter);
    }

    private void assertAudit(Map<String, Object> expectedBefore, Map<String, Object> expectedAfter) {
        @SuppressWarnings("unchecked")
        ArgumentCaptor<Map<String, Object>> before = ArgumentCaptor.forClass((Class) Map.class);
        @SuppressWarnings("unchecked")
        ArgumentCaptor<Map<String, Object>> after = ArgumentCaptor.forClass((Class) Map.class);
        verify(audit).write(
                eq("admin.model.defaults.updated"), eq("model_overlay"), eq("deepseek-chat"),
                before.capture(), after.capture());
        assertThat(before.getValue()).isEqualTo(expectedBefore);
        assertThat(after.getValue()).isEqualTo(expectedAfter);
    }

    private static final class StubOverlayRepository extends OverlayRepository {
        private OverlayDO before;
        private OverlayDO persisted;
        private String ensuredModelId;
        private String defaultsModelId;
        private boolean defaultsAvailable;
        private String defaultsLevel;
        private final List<String> displayNameUpdates = new ArrayList<>();
        private final List<String> calls = new ArrayList<>();
        private int lockedReads;

        private StubOverlayRepository() {
            super(null);
        }

        @Override
        public void ensureRowForUpdate(String modelId) {
            calls.add("ensureRowForUpdate");
            ensuredModelId = modelId;
        }

        @Override
        public void updateDefaults(String modelId, boolean isAvailable, String defaultLevel) {
            calls.add("updateDefaults");
            defaultsModelId = modelId;
            defaultsAvailable = isAvailable;
            defaultsLevel = defaultLevel;
        }

        @Override
        public void updateDisplayName(String modelId, String value) {
            calls.add("updateDisplayName");
            displayNameUpdates.add(value);
        }

        @Override
        public Optional<OverlayDO> findForUpdate(String modelId) {
            calls.add("findForUpdate");
            OverlayDO row = lockedReads++ == 0 ? before : persisted;
            return Optional.ofNullable(row);
        }
    }
}
