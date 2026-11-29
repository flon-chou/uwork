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
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

/** 覆盖层发布先读普通快照，再原子写默认值、按需写显示名，最后持锁重读实际行。 */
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
                "find", "upsertDefaults", "updateDisplayName", "findForUpdate");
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
                "deepseek-chat", true, "high", "旧显示名",
                Timestamp.from(Instant.parse("2026-11-29T10:00:00Z")));
        overlays.persisted = new OverlayDO(
                "deepseek-chat", false, "off", "并发提交显示名",
                Timestamp.from(Instant.parse("2026-11-29T10:00:01Z")));
        when(models.metadata("deepseek-chat")).thenReturn(Optional.empty());

        OverlayDO returned = service.publish(
                "deepseek-chat", false, "off", null, false);

        assertThat(overlays.calls).containsExactly("find", "upsertDefaults", "findForUpdate");
        assertThat(overlays.defaultsModelId).isEqualTo("deepseek-chat");
        assertThat(overlays.defaultsAvailable).isFalse();
        assertThat(overlays.defaultsLevel).isEqualTo("off");
        assertThat(overlays.displayNameUpdates).isEmpty();
        assertThat(returned).isEqualTo(overlays.persisted);
        assertAudit(
                Map.of("is_available", true, "default_level", "high", "display_name", "旧显示名"),
                Map.of("is_available", false, "default_level", "off",
                        "display_name", "并发提交显示名"));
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
        private String defaultsModelId;
        private boolean defaultsAvailable;
        private String defaultsLevel;
        private final List<String> displayNameUpdates = new ArrayList<>();
        private final List<String> calls = new ArrayList<>();

        private StubOverlayRepository() {
            super(null);
        }

        @Override
        public Optional<OverlayDO> find(String modelId) {
            calls.add("find");
            return Optional.ofNullable(before);
        }

        @Override
        public void upsertDefaults(String modelId, boolean isAvailable, String defaultLevel) {
            calls.add("upsertDefaults");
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
            return Optional.ofNullable(persisted);
        }
    }
}
