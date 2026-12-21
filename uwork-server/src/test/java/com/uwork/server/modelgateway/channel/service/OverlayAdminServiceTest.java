package com.uwork.server.modelgateway.channel.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.uwork.server.common.AuditPort;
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
    private final AuditPort audit = mock(AuditPort.class);
    private final ModelSyncSnapshotService snapshots = mock(ModelSyncSnapshotService.class);

    private final OverlayAdminService service = newService();

    private OverlayAdminService newService() {
        when(snapshots.supportedLevels(anyString()))
                .thenReturn(List.of("low", "medium", "high", "xhigh", "max"));
        return new OverlayAdminService(overlays, audit, snapshots);
    }

    @Test
    void publishRejectsLevelOutsideSupportedLevels() {
        when(snapshots.supportedLevels("limited-model")).thenReturn(List.of("low", "high"));
        OverlayAdminService limited = new OverlayAdminService(overlays, audit, snapshots);

        org.assertj.core.api.Assertions.assertThatThrownBy(
                        () -> limited.publish("limited-model", true, "max", null, false))
                .isInstanceOf(com.uwork.server.common.ApiException.class)
                .hasMessageContaining("default_level 必须属于模型支持档位");
        org.assertj.core.api.Assertions.assertThatThrownBy(
                        () -> limited.publish("limited-model", true, "xhigh", null, false))
                .hasMessageContaining("default_level 必须属于模型支持档位");
        // 无档位信息的模型不接受非空默认档；null 始终允许
        when(snapshots.supportedLevels("unknown-model")).thenReturn(null);
        org.assertj.core.api.Assertions.assertThatThrownBy(
                        () -> limited.publish("unknown-model", true, "high", null, false))
                .hasMessageContaining("default_level 必须属于模型支持档位");
        overlays.before = new OverlayDO("unknown-model", false, null, null, null);
        overlays.persisted = new OverlayDO("unknown-model", true, null, null, null);
        assertThat(limited.publish("unknown-model", true, null, null, false)).isNotNull();
    }

    @Test
    void publishAcceptsPlatformLevelWithoutMetadata() {
        overlays.before = new OverlayDO("new-model", false, "medium", null, null);
        overlays.persisted = new OverlayDO("new-model", true, "low", null, null);

        OverlayDO returned = service.publish("new-model", true, "low", null, false);

        assertThat(returned.defaultLevel()).isEqualTo("low");
    }

    @Test
    void publishWritesDefaultsThenExplicitDisplayNameAndUsesPersistedRowForReturnAndAudit() {
        overlays.before = new OverlayDO(
                "deepseek-chat", true, "high", "旧显示名",
                Timestamp.from(Instant.parse("2026-11-29T10:00:00Z")));
        overlays.persisted = new OverlayDO(
                "deepseek-chat", false, "low", "数据库实际显示名",
                Timestamp.from(Instant.parse("2026-11-29T10:00:01Z")));

        OverlayDO returned = service.publish(
                "deepseek-chat", false, "low", "请求显示名", true);

        assertThat(overlays.calls).containsExactly(
                "ensureRowForUpdate", "findForUpdate", "updateDefaults",
                "updateDisplayName", "findForUpdate");
        assertThat(overlays.ensuredModelId).isEqualTo("deepseek-chat");
        assertThat(overlays.defaultsModelId).isEqualTo("deepseek-chat");
        assertThat(overlays.defaultsAvailable).isFalse();
        assertThat(overlays.defaultsLevel).isEqualTo("low");
        assertThat(overlays.displayNameUpdates).containsExactly("请求显示名");
        assertThat(returned).isEqualTo(overlays.persisted);
        assertThat(returned.updatedAt())
                .isEqualTo(Timestamp.from(Instant.parse("2026-11-29T10:00:01Z")));
        assertAudit(
                Map.of("is_available", true, "default_level", "high", "display_name", "旧显示名"),
                Map.of("is_available", false, "default_level", "low",
                        "display_name", "数据库实际显示名"));
    }

    @Test
    void publishOmittedDisplayNameSkipsNameWriteAndAuditsActualLockedRow() {
        overlays.before = new OverlayDO(
                "deepseek-chat", true, "high", "并发提交显示名",
                Timestamp.from(Instant.parse("2026-11-29T10:00:00Z")));
        overlays.persisted = new OverlayDO(
                "deepseek-chat", false, "low", "并发提交显示名",
                Timestamp.from(Instant.parse("2026-11-29T10:00:01Z")));

        OverlayDO returned = service.publish(
                "deepseek-chat", false, "low", null, false);

        assertThat(overlays.calls).containsExactly(
                "ensureRowForUpdate", "findForUpdate", "updateDefaults", "findForUpdate");
        assertThat(overlays.ensuredModelId).isEqualTo("deepseek-chat");
        assertThat(overlays.defaultsModelId).isEqualTo("deepseek-chat");
        assertThat(overlays.defaultsAvailable).isFalse();
        assertThat(overlays.defaultsLevel).isEqualTo("low");
        assertThat(overlays.displayNameUpdates).isEmpty();
        assertThat(returned).isEqualTo(overlays.persisted);
        assertAudit(
                Map.of("is_available", true, "default_level", "high",
                        "display_name", "并发提交显示名"),
                Map.of("is_available", false, "default_level", "low",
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
