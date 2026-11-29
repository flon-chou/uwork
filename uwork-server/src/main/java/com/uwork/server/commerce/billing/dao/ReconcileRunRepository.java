package com.uwork.server.commerce.billing.dao;

import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.ShortId;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

/**
 * system_reconcile_run 读写（T09；§3.5 整改计划；2026-11-20 T01 DDL 登记）：对账任务结果专用记录——
 * 同周期唯一（uq_reconcile_run）、双实例工作领取（INSERT IGNORE 恰一＋超期租期 CAS 抢占）、
 * 崩溃后可续（status='running' 且租期过期的行可被重新领取重算）、结果持久（result_meta 只含
 * 元数据/计量汇总/差异引用，不含请求响应正文）。只服务既有每日/每小时/未配对对账，
 * 不扩成通用调度平台。
 */
@Repository
public class ReconcileRunRepository {

    public record RunRow(
            String id,
            String jobKind,
            String periodKey,
            String status,
            String leaseOwner,
            Instant leaseExpiresAt,
            String resultMeta,
            Instant startedAt,
            Instant finishedAt) {}

    private static final RowMapper<RunRow> MAPPER = (rs, i) -> new RunRow(
            rs.getString(1),
            rs.getString(2),
            rs.getString(3),
            rs.getString(4),
            rs.getString(5),
            rs.getTimestamp(6) == null ? null : rs.getTimestamp(6).toInstant(),
            rs.getString(7),
            rs.getTimestamp(8).toInstant(),
            rs.getTimestamp(9) == null ? null : rs.getTimestamp(9).toInstant());

    private static final String COLUMNS =
            "id, job_kind, period_key, status, lease_owner, lease_expires_at, result_meta,"
                    + " started_at, finished_at";

    private final JdbcTemplate jdbc;
    private final ClockHolder clock;

    public ReconcileRunRepository(JdbcTemplate jdbc, ClockHolder clock) {
        this.jdbc = jdbc;
        this.clock = clock;
    }

    /**
     * 工作领取：同周期恰一实例执行——新周期 INSERT IGNORE 恰一成功；已有行 succeeded/failed
     * 不再领取（同周期不重复告警）；running 且租期未过不领（他实例在算）；租期过期（实例崩溃）
     * CAS 抢占重算。返回是否获得执行权。
     */
    public boolean tryClaim(String jobKind, String periodKey, String leaseOwner, Duration lease) {
        Instant now = clock.now();
        int inserted = jdbc.update(
                "INSERT IGNORE INTO system_reconcile_run (id, job_kind, period_key, status,"
                        + " lease_owner, lease_expires_at, result_meta, started_at)"
                        + " VALUES (?, ?, ?, 'running', ?, ?, '{}', ?)",
                ShortId.next(),
                jobKind,
                periodKey,
                leaseOwner,
                Timestamp.from(now.plus(lease)),
                Timestamp.from(now));
        if (inserted > 0) {
            return true;
        }
        // 崩溃实例的过期租期可被抢占（工作领取与租期；§3.5）
        return jdbc.update(
                "UPDATE system_reconcile_run SET lease_owner = ?, lease_expires_at = ?,"
                        + " started_at = ? WHERE job_kind = ? AND period_key = ?"
                        + " AND status = 'running' AND lease_expires_at < ?",
                leaseOwner,
                Timestamp.from(now.plus(lease)),
                Timestamp.from(now),
                jobKind,
                periodKey,
                Timestamp.from(now)) > 0;
    }

    /** 收尾（仅租期持有者可写）：status=succeeded/failed＋result_meta＋finished_at。 */
    public void finish(
            String jobKind, String periodKey, String leaseOwner, String resultMetaJson, boolean failed) {
        jdbc.update(
                "UPDATE system_reconcile_run SET status = ?, result_meta = ?, finished_at = ?"
                        + " WHERE job_kind = ? AND period_key = ? AND lease_owner = ?"
                        + " AND status = 'running'",
                failed ? "failed" : "succeeded",
                resultMetaJson,
                Timestamp.from(clock.now()),
                jobKind,
                periodKey,
                leaseOwner);
    }

    /** 周期游标落库（有界扫描续扫证据）。 */
    public void updateCursor(String jobKind, String periodKey, String cursorJson) {
        jdbc.update(
                "UPDATE system_reconcile_run SET scan_cursor = ? WHERE job_kind = ? AND period_key = ?",
                cursorJson,
                jobKind,
                periodKey);
    }

    public Optional<RunRow> find(String jobKind, String periodKey) {
        return jdbc.query(
                        "SELECT " + COLUMNS + " FROM system_reconcile_run"
                                + " WHERE job_kind = ? AND period_key = ?",
                        MAPPER,
                        jobKind,
                        periodKey)
                .stream()
                .findFirst();
    }

    /** 周期区间读取（GET 只读已保存任务结果）。 */
    public List<RunRow> list(String jobKind, String fromPeriod, String toPeriod, int limit) {
        return jdbc.query(
                "SELECT " + COLUMNS + " FROM system_reconcile_run"
                        + " WHERE job_kind = ? AND period_key BETWEEN ? AND ?"
                        + " ORDER BY period_key DESC LIMIT ?",
                MAPPER,
                jobKind,
                fromPeriod,
                toPeriod,
                limit);
    }

    /** 周期区间读取（Map 形态；查询投影用）。 */
    public List<Map<String, Object>> listRows(String jobKind, String fromPeriod, String toPeriod, int limit) {
        return jdbc.queryForList(
                "SELECT " + COLUMNS + " FROM system_reconcile_run"
                        + " WHERE job_kind = ? AND period_key BETWEEN ? AND ?"
                        + " ORDER BY period_key DESC LIMIT ?",
                jobKind,
                fromPeriod,
                toPeriod,
                limit);
    }
}
