package com.uwork.server.audit;

import cn.hutool.json.JSONUtil;
import com.uwork.server.shared.ShortId;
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
public class AuditService {

    /** 端侧批次事件（链已校验；§2.6.1 端侧上送关联段）。 */
    public record DeviceEventEntry(
            String action, Instant occurredAt, String entryHash, String prevHash, String metadataJson) {}

    private final JdbcTemplate jdbc;

    public AuditService(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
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
                JSONUtil.toJsonStr(metadata));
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
                    accountId,
                    e.action(),
                    deviceId,
                    deviceId,
                    batchId,
                    i,
                    e.entryHash(),
                    e.prevHash(),
                    e.metadataJson());
        }
    }

    /** 15 分钟窗口内某账号登录失败次数（锁定判定依据；软件设计 §7.5「限流」行）。 */
    public int countDeniedSince(String action, String accountId, Instant since) {
        Integer count =
                jdbc.queryForObject(
                        "SELECT COUNT(*) FROM system_audit_event WHERE action = ?"
                                + " AND outcome = 'denied' AND actor_id = ? AND occurred_at > ?",
                        Integer.class,
                        action,
                        accountId,
                        Timestamp.from(since));
        return count == null ? 0 : count;
    }

    /** 小时窗口内某 IP 登录尝试次数（单 IP 20 次/小时；软件设计 §7.5）。 */
    public int countLoginAttemptsFromIp(Instant since, String ip) {
        Integer count =
                jdbc.queryForObject(
                        "SELECT COUNT(*) FROM system_audit_event WHERE action = 'auth.login'"
                                + " AND occurred_at > ? AND metadata->>'$.ip' = ?",
                        Integer.class,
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
}
