package com.uwork.server.audit;

import cn.hutool.json.JSONUtil;
import com.uwork.server.shared.ShortId;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** 云端审计最小面：system_audit_event 只追加（INSERT only；软件设计 §7.5「审计」行）。 */
@Service
public class AuditService {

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
        jdbc.update(
                "INSERT INTO system_audit_event (id, actor_type, actor_id, action, outcome,"
                        + " metadata) VALUES (?, 'account', ?, ?, ?, ?)",
                ShortId.next(),
                accountId,
                action,
                outcome,
                JSONUtil.toJsonStr(metadata));
    }
}
