package com.uwork.server.audit;

import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import com.uwork.server.auth.SessionAuth;
import com.uwork.server.auth.dto.SessionPrincipal;
import com.uwork.server.gateway.DeviceRepository;
import com.uwork.server.shared.ShortId;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

/**
 * 端侧审计上送（POST /api/v1/audit/events；§2.6.1 Q-1 裁定登记）：登录态 Bearer＋设备一致校验
 * （批次设备须为该账号名下 active 设备；形制同 §7.14 设备注册），逐条验 entry_hash/prev_hash 链，
 * 断链批次整体拒绝 AUDIT_CHAIN_BROKEN 并写告警审计。端侧接线归阶段 5。
 */
@RestController
public class AuditIngestionController {

    private final SessionAuth sessionAuth;
    private final DeviceRepository devices;
    private final AuditChainValidator chainValidator;
    private final AuditService audit;

    public AuditIngestionController(
            SessionAuth sessionAuth,
            DeviceRepository devices,
            AuditChainValidator chainValidator,
            AuditService audit) {
        this.sessionAuth = sessionAuth;
        this.devices = devices;
        this.chainValidator = chainValidator;
        this.audit = audit;
    }

    @PostMapping("/api/v1/audit/events")
    Map<String, Object> ingest(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @RequestBody JsonNode body) {
        SessionPrincipal principal = sessionAuth.resolve(authorization);
        String deviceId = body.path("device_id").asString(null);
        if (deviceId == null || deviceId.isBlank()) {
            throw new IllegalArgumentException("device_id 必填");
        }
        DeviceRepository.DeviceRow device =
                devices.findById(deviceId)
                        .filter(row -> principal.accountId().equals(row.accountId()))
                        .filter(row -> "active".equals(row.status()))
                        .orElseThrow(() -> new IllegalArgumentException("设备与登录账号不一致"));
        if (principal.deviceId() != null && !principal.deviceId().equals(deviceId)) {
            throw new IllegalArgumentException("设备与登录会话不一致");
        }
        List<JsonNode> events = new ArrayList<>();
        body.path("events").forEach(events::add);
        try {
            chainValidator.validate(events);
        } catch (ApiException e) {
            if (ApiError.AUDIT_CHAIN_BROKEN.equals(e.code())) {
                audit.appendDenied(
                        "audit.chain.broken", principal.accountId(), "",
                        Map.of("device_id", deviceId, "reason", e.getMessage()));
            }
            throw e;
        }
        String batchId = ShortId.next();
        List<AuditService.DeviceEventEntry> entries = new ArrayList<>();
        for (JsonNode event : events) {
            entries.add(
                    new AuditService.DeviceEventEntry(
                            event.path("action").asString(),
                            java.time.Instant.parse(event.path("occurred_at").asString()),
                            event.path("entry_hash").asString(),
                            event.path("prev_hash").isTextual()
                                    ? event.path("prev_hash").asString()
                                    : null,
                            event.path("metadata").toString()));
        }
        audit.appendDeviceEvents(principal.accountId(), deviceId, batchId, entries);
        return Map.of("accepted", entries.size(), "batch_id", batchId);
    }
}
