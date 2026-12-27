package com.uwork.server.commerce.billing.dao;

import com.uwork.server.commerce.billing.model.SettleBatchDO;
import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/**
 * business_settle_batch 读写（§5.5.1：一轮仅一个批次；预检先建 open，close 只封账）。
 * V10 轮契约扩列（2026-11-29 聊天窗口重设计）：session_id/execution_state/state_version/
 * closing_since 随行读写；执行容量与释放以 execution_state 为准（§5.5.2-0 修订）。
 */
@Repository
public class SettleBatchRepository {


    private final JdbcTemplate jdbc;

    public SettleBatchRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    private static final String COLUMNS =
            "reply_id, account_id, device_id, auth_session_id, session_id, space_id, owner_type,"
                    + " owner_id, membership_version, quota_period, status, execution_state,"
                    + " state_version, closing_since, stop_reason, rate_version, rules_version,"
                    + " rules_snapshot, pricing_snapshot, accrued_credits, settled_credits,"
                    + " platform_covered_credits, finished_reason, opened_at, expires_at,"
                    + " last_activity_at, settled_at, round_kind, concurrency_group";

    public void insert(SettleBatchDO row) {
        jdbc.update(
                "INSERT INTO business_settle_batch (reply_id, account_id, device_id, auth_session_id,"
                        + " session_id, space_id, owner_type, owner_id, membership_version,"
                        + " quota_period, status, execution_state, state_version, rate_version,"
                        + " rules_version, rules_snapshot, pricing_snapshot, opened_at, expires_at,"
                        + " last_activity_at, round_kind, concurrency_group) VALUES (?, ?, ?, ?, ?,"
                        + " ?, ?, ?, ?, ?, 'open', 'running', 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                row.replyId(),
                row.accountId(),
                row.deviceId(),
                row.authSessionId(),
                row.sessionId(),
                row.spaceId(),
                row.ownerType(),
                row.ownerId(),
                row.membershipVersion(),
                row.quotaPeriod(),
                row.rateVersion(),
                row.rulesVersion(),
                row.rulesSnapshot(),
                row.pricingSnapshot(),
                Timestamp.from(row.openedAt()),
                Timestamp.from(row.expiresAt()),
                Timestamp.from(row.openedAt()),
                row.roundKind(),
                row.concurrencyGroup());
    }

    public Optional<SettleBatchDO> findByReplyId(String replyId) {
        return jdbc.query(
                        "SELECT " + COLUMNS + " FROM business_settle_batch WHERE reply_id = ?",
                        this::mapRow,
                        replyId)
                .stream()
                .findFirst();
    }

    /** 主体行锁下定位批次（§5.5.2-1 同主体串行化锚内；固定锁序 主体→轮次）。 */
    public Optional<SettleBatchDO> lockByReplyId(String replyId) {
        return jdbc.query(
                        "SELECT " + COLUMNS + " FROM business_settle_batch WHERE reply_id = ? FOR UPDATE",
                        this::mapRow,
                        replyId)
                .stream()
                .findFirst();
    }

    /**
     * 结束请求进入 closing（T08 恢复-3 ＋ 2026-11-29 轮契约修订）：同事务写 finished_reason、
     * stop_reason（可空、COALESCE 保留既有停止位）、terminal 执行态、closing_since 与
     * state_version+1——terminal 执行态即刻释放顶层执行名额（§5.5.2-0）。
     * 仅 status='open' 时生效（重复 close 幂等：closing/closed 不再改写）。
     */
    public int beginClosing(String replyId, String finishedReason, String stopReason, Instant at) {
        return jdbc.update(
                "UPDATE business_settle_batch SET status = 'closing', finished_reason = ?,"
                        + " stop_reason = COALESCE(?, stop_reason), execution_state = 'terminal',"
                        + " closing_since = ?, state_version = state_version + 1, last_activity_at = ?"
                        + " WHERE reply_id = ? AND status = 'open'",
                finishedReason,
                stopReason,
                Timestamp.from(at),
                Timestamp.from(at),
                replyId);
    }

    /** closing 收尾终结（条件更新：仍 closing 才写 closed＋digest＋settled_at，幂等只写一次）。 */
    public int finalizeClose(String replyId, String usageDigest, Instant settledAt) {
        return jdbc.update(
                "UPDATE business_settle_batch SET status = 'closed', usage_digest = ?,"
                        + " settled_at = ?, last_activity_at = ? WHERE reply_id = ? AND status = 'closing'",
                usageDigest,
                Timestamp.from(settledAt),
                Timestamp.from(settledAt),
                replyId);
    }

    /** closing 批次候选（恢复扫描收尾用）。 */
    public List<String> closingReplyIds(int limit) {
        return jdbc.queryForList(
                "SELECT reply_id FROM business_settle_batch WHERE status = 'closing'"
                        + " ORDER BY opened_at LIMIT ?",
                String.class,
                limit);
    }

    public int markStopped(String replyId, String stopReason, Instant at) {
        return jdbc.update(
                "UPDATE business_settle_batch SET stop_reason = ?, last_activity_at = ?"
                        + " WHERE reply_id = ? AND stop_reason IS NULL",
                stopReason,
                Timestamp.from(at),
                replyId);
    }

    /**
     * 执行状态 CAS 转换（§5.6 execution-state 端点；2026-11-29 登记）：expected_state_version
     * 必填，仅版本一致时写入目标执行态并 version+1；版本不匹配返回 0 行（调用方回读当前版本
     * 返回 409）。容量转换失败置 waiting_admission 亦复用本 CAS。
     */
    public int transitionExecution(String replyId, String targetState, long expectedVersion) {
        return jdbc.update(
                "UPDATE business_settle_batch SET execution_state = ?,"
                        + " state_version = state_version + 1 WHERE reply_id = ? AND state_version = ?",
                targetState,
                replyId,
                expectedVersion);
    }

    /**
     * open 租期超时原子收敛（§5.5.2-7 ＋ 2026-11-29 轮契约修订）：一条 UPDATE 同事务写
     * stop_reason='expired'、finished_reason='interrupted'、terminal 执行态、closing 批次与
     * closing_since/version+1——先入 closing 让在途调用经恢复扫描清算（零额也走统一收尾），
     * 不再直接跳写 closed。
     */
    public int sweepExpiredOpen(String replyId, Instant at) {
        return jdbc.update(
                "UPDATE business_settle_batch SET status = 'closing', stop_reason = 'expired',"
                        + " finished_reason = 'interrupted', execution_state = 'terminal',"
                        + " closing_since = ?, state_version = state_version + 1, last_activity_at = ?"
                        + " WHERE reply_id = ? AND status = 'open'",
                Timestamp.from(at),
                Timestamp.from(at),
                replyId);
    }

    public int touchActivity(String replyId, Instant at) {
        return jdbc.update(
                "UPDATE business_settle_batch SET last_activity_at = ? WHERE reply_id = ?",
                Timestamp.from(at),
                replyId);
    }

    /** open 租期超时候选（§5.5.2-7：以 interrupted/error 封账、无用量零额）。 */
    public List<String> expiredOpenReplyIds(Instant at, int limit) {
        return jdbc.queryForList(
                "SELECT reply_id FROM business_settle_batch WHERE status = 'open' AND expires_at < ?"
                        + " ORDER BY opened_at LIMIT ?",
                String.class,
                Timestamp.from(at),
                limit);
    }

    /**
     * 顶层执行占用数（§5.5.2-0 2026-11-29 修订；§5.5.2 团队并发组）：只计
     * execution_state='running' 且租期未过的批次；同非空 concurrency_group 共享 1 个名额
     * （团队成员轮共占 1 席），无组批次按 reply_id 各自占 1 席；转 awaiting_permission/
     * waiting_admission/terminal 即释放（容量不是财务预占，崩溃残留随 expires_at 过期释放）。
     * 调用方须持主体行锁。
     */
    public int countOccupied(String ownerType, String ownerId, Instant now) {
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(DISTINCT COALESCE(concurrency_group, reply_id))"
                        + " FROM business_settle_batch"
                        + " WHERE owner_type = ? AND owner_id = ? AND execution_state = 'running'"
                        + " AND expires_at >= ?",
                Integer.class,
                ownerType,
                ownerId,
                Timestamp.from(now));
        return count == null ? 0 : count;
    }

    /** 指定并发组是否已有运行中批次（同组共享名额，加入/恢复不再另占席）。 */
    public boolean hasOccupiedGroup(String ownerType, String ownerId, String group, Instant now) {
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_settle_batch"
                        + " WHERE owner_type = ? AND owner_id = ? AND execution_state = 'running'"
                        + " AND expires_at >= ? AND concurrency_group = ?",
                Integer.class,
                ownerType,
                ownerId,
                Timestamp.from(now),
                group);
        return count != null && count > 0;
    }

    private SettleBatchDO mapRow(java.sql.ResultSet rs, int i) throws java.sql.SQLException {
        return new SettleBatchDO(
                rs.getString(1),
                rs.getString(2),
                rs.getString(3),
                rs.getString(4),
                rs.getString(5),
                rs.getString(6),
                rs.getString(7),
                rs.getString(8),
                rs.getInt(9) == 0 && rs.wasNull() ? null : rs.getInt(9),
                rs.getString(10),
                rs.getString(11),
                rs.getString(12),
                rs.getLong(13),
                rs.getTimestamp(14) == null ? null : rs.getTimestamp(14).toInstant(),
                rs.getString(15),
                rs.getInt(16),
                rs.getInt(17),
                rs.getString(18),
                rs.getString(19),
                rs.getBigDecimal(20),
                rs.getBigDecimal(21),
                rs.getBigDecimal(22),
                rs.getString(23),
                rs.getTimestamp(24).toInstant(),
                rs.getTimestamp(25).toInstant(),
                rs.getTimestamp(26) == null ? null : rs.getTimestamp(26).toInstant(),
                rs.getTimestamp(27) == null ? null : rs.getTimestamp(27).toInstant(),
                rs.getString(28),
                rs.getString(29));
    }
}
