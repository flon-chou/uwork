package com.uwork.server.audit;

import cn.hutool.json.JSONUtil;
import com.uwork.server.shared.ShortId;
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
        jdbc.update(
                "INSERT INTO system_audit_event (id, actor_type, actor_id, action, outcome,"
                        + " metadata) VALUES (?, 'account', ?, ?, ?, ?)",
                ShortId.next(),
                accountId,
                action,
                "success",
                JSONUtil.toJsonStr(detail == null ? Map.of() : detail));
    }

    /** 失败/拒绝审计独立提交（业务事务回滚不影响留痕）。 */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void appendDenied(
            String action, String accountId, String ip, Map<String, Object> detail) {
        jdbc.update(
                "INSERT INTO system_audit_event (id, actor_type, actor_id, action, outcome,"
                        + " metadata) VALUES (?, 'account', ?, ?, 'denied', ?)",
                ShortId.next(),
                accountId,
                action,
                JSONUtil.toJsonStr(detail == null ? Map.of() : detail));
    }
}
