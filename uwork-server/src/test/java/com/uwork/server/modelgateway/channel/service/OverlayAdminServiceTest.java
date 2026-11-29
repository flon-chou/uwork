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

/** 覆盖层发布先建行后锁再写，并以数据库实际行生成返回值与审计后值。 */
class OverlayAdminServiceTest {

    private final StubOverlayRepository overlays = new StubOverlayRepository();
    private final ModelAdapterService models = mock(ModelAdapterService.class);
    private final AuditPort audit = mock(AuditPort.class);
    private final OverlayAdminService service = new OverlayAdminService(overlays, models, audit);

    @Test
    void publishLocksBeforeWritingAndUsesPersistedRowForReturnAndAudit() {
        overlays.locked = new OverlayDO(
                "deepseek-chat", true, "high", "旧显示名",
                Timestamp.from(Instant.parse("2026-11-29T10:00:00Z")));
        overlays.persisted = new OverlayDO(
                "deepseek-chat", false, "off", "数据库实际显示名",
                Timestamp.from(Instant.parse("2026-11-29T10:00:01Z")));
        when(models.metadata("deepseek-chat")).thenReturn(Optional.empty());

        OverlayDO returned = service.publish(
                "deepseek-chat", false, "off", "请求显示名", true);

        assertThat(overlays.calls).containsExactly("ensureRow", "findForUpdate", "upsert", "find");
        assertThat(overlays.displayNamePresent).isTrue();
        assertThat(returned).isEqualTo(overlays.persisted);
        assertThat(returned.updatedAt())
                .isEqualTo(Timestamp.from(Instant.parse("2026-11-29T10:00:01Z")));
        @SuppressWarnings("unchecked")
        ArgumentCaptor<Map<String, Object>> before = ArgumentCaptor.forClass((Class) Map.class);
        @SuppressWarnings("unchecked")
        ArgumentCaptor<Map<String, Object>> after = ArgumentCaptor.forClass((Class) Map.class);
        verify(audit).write(
                eq("admin.model.defaults.updated"), eq("model_overlay"), eq("deepseek-chat"),
                before.capture(), after.capture());
        assertThat(before.getValue())
                .containsEntry("is_available", true)
                .containsEntry("default_level", "high")
                .containsEntry("display_name", "旧显示名");
        assertThat(after.getValue())
                .containsEntry("is_available", false)
                .containsEntry("default_level", "off")
                .containsEntry("display_name", "数据库实际显示名");
    }

    private static final class StubOverlayRepository extends OverlayRepository {
        private OverlayDO locked;
        private OverlayDO persisted;
        private boolean displayNamePresent;
        private final List<String> calls = new ArrayList<>();

        private StubOverlayRepository() {
            super(null);
        }

        @Override
        public boolean ensureRow(String modelId) {
            calls.add("ensureRow");
            return false;
        }

        @Override
        public Optional<OverlayDO> findForUpdate(String modelId) {
            calls.add("findForUpdate");
            return Optional.ofNullable(locked);
        }

        @Override
        public Optional<OverlayDO> find(String modelId) {
            calls.add("find");
            return Optional.ofNullable(persisted);
        }

        @Override
        public void upsert(OverlayDO row, boolean displayNamePresent) {
            calls.add("upsert");
            this.displayNamePresent = displayNamePresent;
        }
    }
}
