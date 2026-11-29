package com.uwork.server.platform.audit.service;

import com.uwork.server.common.AuditPort;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import cn.hutool.json.JSONConfig;
import cn.hutool.json.JSONUtil;
import com.uwork.server.common.ShortId;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** 云端审计最小面：system_audit_event 只追加（INSERT only；软件设计 §7.5「审计」行）。 */
@Service
public class AuditService implements com.uwork.server.common.AuditPort {

    /** 登录入口审计 action：公共登录／运营登录（§7.10；IP 限流按入口分别计，账号失败锁定合计）。 */


    /** 端侧批次事件（链已校验；T04：chainIndex 为跨批续接的绝对链位置）。 */
    public record DeviceEventEntry(
            String actorId, String action, Instant occurredAt, String entryHash,
            String prevHash, long chainIndex, String metadataJson) {}

    private final JdbcTemplate jdbc;

    /** 自身代理（T3 端口合并后方法内转发须经代理，否则 REQUIRES_NEW 独立提交语义失效）。 */
    private final AuditService self;

    public AuditService(JdbcTemplate jdbc, @org.springframework.context.annotation.Lazy AuditService self) {
        this.jdbc = jdbc;
        this.self = self;
    }

    public void append(String action, String accountId, String ip, Map<String, Object> detail) {
        insert(action, accountId, "success", ip, detail);
    }

    /** 失败/拒绝审计独立提交（业务事务回滚不影响留痕）。 */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void appendDenied(
            String action, String accountId, String ip, Map<String, Object> detail) {
        insert(action, accountId, "denied", ip, detail);
    }

    /** operator 变更审计（P-3）：actor_type='operator'、subject 列、metadata 内 before/after 前后值。 */
    public void appendOperator(
            String action,
            String operatorId,
            String subjectType,
            String subjectId,
            Map<String, Object> before,
            Map<String, Object> after) {
        insertActor("operator", operatorId, action, subjectType, subjectId, before, after);
    }

    /** operator 拒绝审计（独立提交：业务事务回滚不影响留痕，如常量项置关被拒）。 */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void appendOperatorDenied(
            String action,
            String operatorId,
            String subjectType,
            String subjectId,
            Map<String, Object> detail) {
        Map<String, Object> metadata = new LinkedHashMap<>();
        if (detail != null) {
            metadata.putAll(detail);
        }
        insertFull(
                action, "operator", operatorId, "denied", subjectType, subjectId,
                null, null, null, null, null, JSONUtil.toJsonStr(metadata));
    }

    /** system 审计（部署脚本 bootstrap＝actorId 'bootstrap'；非 HTTP 直调播种＝'direct'；§7.10 P-1）。 */
    public void appendSystem(
            String actorId,
            String action,
            String subjectType,
            String subjectId,
            Map<String, Object> before,
            Map<String, Object> after) {
        insertActor("system", actorId, action, subjectType, subjectId, before, after);
    }

    private void insertActor(
            String actorType,
            String actorId,
            String action,
            String subjectType,
            String subjectId,
            Map<String, Object> before,
            Map<String, Object> after) {
        Map<String, Object> metadata = new LinkedHashMap<>();
        if (before != null && !before.isEmpty()) {
            metadata.put("before", before);
        }
        if (after != null && !after.isEmpty()) {
            metadata.put("after", after);
        }
        insertFull(
                action,
                actorType,
                actorId,
                "success",
                subjectType,
                subjectId,
                null,
                null,
                null,
                null,
                null,
                JSONUtil.toJsonStr(
                        metadata, JSONConfig.create().setIgnoreNullValue(false)));
    }

    /** 端侧设备批次整批入库（链已由 AuditChainValidator 校验；断链批次在入口整体拒绝）。 */
    @Transactional
    public void appendDeviceEvents(String accountId, String deviceId, String batchId, List<DeviceEventEntry> events) {
        for (int i = 0; i < events.size(); i++) {
            DeviceEventEntry e = events.get(i);
            jdbc.update(
                    "INSERT INTO system_audit_event (id, occurred_at, actor_type, actor_id, action,"
                            + " subject_type, subject_id, outcome, source_device, batch_id, chain_index,"
                            + " entry_hash, prev_hash, metadata) VALUES (?, ?, 'account', ?, ?, 'device', ?,"
                            + " 'success', ?, ?, ?, ?, ?, ?)",
                    ShortId.next(),
                    Timestamp.from(e.occurredAt()),
                    e.actorId(),
                    e.action(),
                    deviceId,
                    deviceId,
                    batchId,
                    e.chainIndex(),
                    e.entryHash(),
                    e.prevHash(),
                    e.metadataJson());
        }
    }

    /** 端侧批次上送结果（T04：幂等重传确认）。 */
    public record IngestResult(String batchId, int accepted, boolean duplicate) {}

    /**
     * 设备行锁下的跨批续接＋整批写入（T04/F12；§2.6.1 链协议段）：
     * 续接位置＝该设备当前最大 chain_index＋1（无记录→1/创世）；完全相同的重传
     * （同链位置同摘要）只确认不追加；不同摘要占同链位置 → 整批拒绝。
     */
    @Transactional
    public IngestResult ingestDeviceBatch(
            String accountId, String deviceId, List<tools.jackson.databind.JsonNode> events,
            AuditChainValidator chainValidator) {
        // 设备行锁（SELECT ... FOR UPDATE）：双实例并发上送串行化
        jdbc.queryForMap(
                "SELECT id FROM business_device WHERE id = ? FOR UPDATE", deviceId);
        Long maxIndex = jdbc.queryForObject(
                "SELECT MAX(chain_index) FROM system_audit_event WHERE source_device = ?",
                Long.class,
                deviceId);
        String lastHash = null;
        if (maxIndex != null) {
            lastHash = jdbc.queryForObject(
                    "SELECT entry_hash FROM system_audit_event"
                            + " WHERE source_device = ? AND chain_index = ?",
                    String.class,
                    deviceId,
                    maxIndex);
        }
        long startIndex = maxIndex == null ? 1 : maxIndex + 1;
        String startPrev = lastHash == null ? AuditChainValidator.GENESIS_HASH : lastHash;
        // 幂等重传：批内首条链位置已存在且摘要一致 → 整批视为重传（不追加）
        if (maxIndex != null && !events.isEmpty()) {
            Long firstIndex = events.get(0).path("chain_index").isNumber()
                    ? events.get(0).path("chain_index").asLong()
                    : null;
            String firstHash = events.get(0).path("entry_hash").isTextual()
                    ? events.get(0).path("entry_hash").asString()
                    : null;
            if (firstIndex != null && firstIndex <= maxIndex) {
                String existingHash = jdbc.queryForObject(
                        "SELECT entry_hash FROM system_audit_event"
                                + " WHERE source_device = ? AND chain_index = ?",
                        String.class,
                        deviceId,
                        firstIndex);
                if (firstHash != null && firstHash.equals(existingHash)) {
                    return new IngestResult(ShortId.next(), 0, true);
                }
                throw new ApiException(
                        ApiError.AUDIT_CHAIN_BROKEN,
                        org.springframework.http.HttpStatus.CONFLICT,
                        "链位置已被不同摘要占用（整批拒绝）");
            }
        }
        List<AuditChainValidator.ValidatedEntry> validated =
                chainValidator.validateBatch(events, startIndex, startPrev);
        String batchId = ShortId.next();
        List<DeviceEventEntry> entries = new java.util.ArrayList<>();
        for (AuditChainValidator.ValidatedEntry v : validated) {
            entries.add(
                    new DeviceEventEntry(
                            accountId,
                            v.action(),
                            java.time.Instant.parse(v.occurredAt()),
                            v.entryHash(),
                            v.prevHash(),
                            v.chainIndex(),
                            v.metadata().toString()));
        }
        appendDeviceEventsAt(deviceId, batchId, entries);
        return new IngestResult(batchId, entries.size(), false);
    }

    /** 按 validated chain_index 写入（跨批续接；uq_audit_chain 兜底）。 */
    private void appendDeviceEventsAt(String deviceId, String batchId, List<DeviceEventEntry> entries) {
        for (int i = 0; i < entries.size(); i++) {
            DeviceEventEntry e = entries.get(i);
            jdbc.update(
                    "INSERT INTO system_audit_event (id, occurred_at, actor_type, actor_id, action,"
                            + " subject_type, subject_id, outcome, source_device, batch_id, chain_index,"
                            + " entry_hash, prev_hash, metadata) VALUES (?, ?, 'account', ?, ?, 'device', ?,"
                            + " 'success', ?, ?, ?, ?, ?, ?)",
                    ShortId.next(),
                    Timestamp.from(e.occurredAt()),
                    e.actorId(),
                    e.action(),
                    deviceId,
                    deviceId,
                    batchId,
                    e.chainIndex(),
                    e.entryHash(),
                    e.prevHash(),
                    e.metadataJson());
        }
    }

    /**
     * 15 分钟窗口内某账号登录失败次数（锁定判定依据；软件设计 §7.5「限流」行）：
     * 公共登录与运营登录两入口失败合计（同一密码面，换入口不清零）。
     */
    public int countLoginDeniedSince(String accountId, Instant since) {
        Integer count =
                jdbc.queryForObject(
                        "SELECT COUNT(*) FROM system_audit_event WHERE action IN (?, ?)"
                                + " AND outcome = 'denied' AND actor_id = ? AND occurred_at > ?",
                        Integer.class,
                        AUDIT_LOGIN,
                        AUDIT_ADMIN_LOGIN,
                        accountId,
                        Timestamp.from(since));
        return count == null ? 0 : count;
    }

    /** 小时窗口内某 IP 经指定登录入口的尝试次数（单 IP 20 次/小时；软件设计 §7.5；按入口分别计）。 */
    public int countLoginAttemptsFromIp(String auditAction, Instant since, String ip) {
        Integer count =
                jdbc.queryForObject(
                        "SELECT COUNT(*) FROM system_audit_event WHERE action = ?"
                                + " AND occurred_at > ? AND metadata->>'$.ip' = ?",
                        Integer.class,
                        auditAction,
                        Timestamp.from(since),
                        ip);
        return count == null ? 0 : count;
    }

    private void insert(
            String action, String accountId, String outcome, String ip, Map<String, Object> detail) {
        Map<String, Object> metadata = new LinkedHashMap<>();
        metadata.put("ip", ip == null ? "" : ip);
        if (detail != null) {
            metadata.putAll(detail);
        }
        insertFull(
                action, "account", accountId, outcome, null, null, null, null,
                null, null, null, JSONUtil.toJsonStr(metadata));
    }


    private void insertFull(
            String action,
            String actorType,
            String actorId,
            String outcome,
            String subjectType,
            String subjectId,
            String sourceDevice,
            String batchId,
            Integer chainIndex,
            String entryHash,
            String prevHash,
            String metadataJson) {
        jdbc.update(
                "INSERT INTO system_audit_event (id, actor_type, actor_id, action, subject_type,"
                        + " subject_id, outcome, source_device, batch_id, chain_index, entry_hash,"
                        + " prev_hash, metadata) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                ShortId.next(),
                actorType,
                actorId,
                action,
                subjectType,
                subjectId,
                outcome,
                sourceDevice,
                batchId,
                chainIndex,
                entryHash,
                prevHash,
                metadataJson);
    }

    @Override
    public void write(
            String action,
            String subjectType,
            String subjectId,
            Map<String, Object> before,
            Map<String, Object> after) {
        String operator = OperatorContext.operatorIdOrNull();
        if (operator != null) {
            appendOperator(action, operator, subjectType, subjectId, before, after);
        } else {
            // 非 HTTP 管理面直调（IT 播种/内部装配）：如实记 system 直调，不冒认 operator
            appendSystem("direct", action, subjectType, subjectId, before, after);
        }
    }

    @Override
    public void deniedAccess(String accountId, String path) {
        self.appendDenied("admin.access.denied", accountId, "", Map.of("path", path));
    }

    @Override
    public void denied(String action, String subjectType, String subjectId, Map<String, Object> detail) {
        String operator = OperatorContext.operatorIdOrNull();
        self.appendOperatorDenied(action, operator == null ? "unknown" : operator, subjectType, subjectId, detail);
    }
}
