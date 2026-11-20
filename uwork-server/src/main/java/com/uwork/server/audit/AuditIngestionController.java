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
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

/**
 * 端侧审计上送（POST /api/v1/audit/events；§2.6.1 Q-1 裁定登记＋T04 链协议）：
 * 登录态 Bearer＋设备一致校验（批次设备须为该账号名下 active 设备），批次格式
 * chain_index/prev_hash/entry_hash/payload_json；在设备行锁下校验跨批续接并
 * 整批写入（uq_audit_chain 数据库兜底链位置唯一）。完全相同的重传只确认不追加；
 * 不同摘要占同链位置或断链 → 整批拒绝并写告警审计；载荷白名单失败整批拒绝
 * AUDIT_PAYLOAD_INVALID 且零正文落库（错误响应不回显非法正文）。端侧接线归阶段 5。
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
            // 设备行锁下：续接位置查询→链校验→整批写入（同事务；双实例竞争串行化）
            AuditService.IngestResult result =
                    audit.ingestDeviceBatch(principal.accountId(), deviceId, events, chainValidator);
            if (result.duplicate()) {
                // 完全相同的重传：只确认，不追加
                return Map.of("accepted", 0, "batch_id", result.batchId(), "duplicate", true);
            }
            return Map.of("accepted", result.accepted(), "batch_id", result.batchId());
        } catch (ApiException e) {
            if (ApiError.AUDIT_CHAIN_BROKEN.equals(e.code())) {
                audit.appendDenied(
                        "audit.chain.broken", principal.accountId(), "",
                        Map.of("device_id", deviceId, "reason", e.getMessage()));
            }
            throw e;
        }
    }

    static ApiException conflict(String reason) {
        return new ApiException(ApiError.AUDIT_CHAIN_BROKEN, HttpStatus.CONFLICT, reason);
    }
}
