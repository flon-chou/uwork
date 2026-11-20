package com.uwork.server.billing;

import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business_settle_batch 读写（§5.5.1：一轮仅一个批次；预检先建 open，close 只封账）。 */
@Repository
public class SettleBatchRepository {

    public record BatchRow(
            String replyId,
            String accountId,
            String deviceId,
            String authSessionId,
            String spaceId,
            String ownerType,
            String ownerId,
            Integer membershipVersion,
            String quotaPeriod,
            String status,
            String stopReason,
            int rateVersion,
            int rulesVersion,
            String rulesSnapshot,
            String pricingSnapshot,
            BigDecimal accruedCredits,
            BigDecimal settledCredits,
            BigDecimal platformCoveredCredits,
            String finishedReason,
            Instant openedAt,
            Instant expiresAt,
            Instant settledAt) {}

    private final JdbcTemplate jdbc;

    public SettleBatchRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    private static final String COLUMNS =
            "reply_id, account_id, device_id, auth_session_id, space_id, owner_type, owner_id,"
                    + " membership_version, quota_period, status, stop_reason, rate_version,"
                    + " rules_version, rules_snapshot, pricing_snapshot, accrued_credits,"
                    + " settled_credits, platform_covered_credits, finished_reason, opened_at,"
                    + " expires_at, settled_at";

    public void insert(BatchRow row) {
        jdbc.update(
                "INSERT INTO business_settle_batch (reply_id, account_id, device_id, auth_session_id,"
                        + " space_id, owner_type, owner_id, membership_version, quota_period, status,"
                        + " rate_version, rules_version, rules_snapshot, pricing_snapshot, opened_at,"
                        + " expires_at, last_activity_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open',"
                        + " ?, ?, ?, ?, ?, ?, ?)",
                row.replyId(),
                row.accountId(),
                row.deviceId(),
                row.authSessionId(),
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
                Timestamp.from(row.openedAt()));
    }

    public Optional<BatchRow> findByReplyId(String replyId) {
        return jdbc.query(
                        "SELECT " + COLUMNS + " FROM business_settle_batch WHERE reply_id = ?",
                        this::mapRow,
                        replyId)
                .stream()
                .findFirst();
    }

    /** 主体行锁下定位 open 批次（§5.5.2-1 同主体串行化锚内）。 */
    public Optional<BatchRow> lockByReplyId(String replyId) {
        return jdbc.query(
                        "SELECT " + COLUMNS + " FROM business_settle_batch WHERE reply_id = ? FOR UPDATE",
                        this::mapRow,
                        replyId)
                .stream()
                .findFirst();
    }

    public int close(String replyId, String finishedReason, Instant settledAt) {
        return jdbc.update(
                "UPDATE business_settle_batch SET status = 'closed', finished_reason = ?,"
                        + " settled_at = ?, last_activity_at = ? WHERE reply_id = ? AND status = 'open'",
                finishedReason,
                Timestamp.from(settledAt),
                Timestamp.from(settledAt),
                replyId);
    }

    public int markStopped(String replyId, String stopReason, Instant at) {
        return jdbc.update(
                "UPDATE business_settle_batch SET stop_reason = ?, last_activity_at = ?"
                        + " WHERE reply_id = ? AND stop_reason IS NULL",
                stopReason,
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
     * 顶层执行占用数（§5.5.2-0；T06 守卫-3）：open、未停止且租期未过的轮＝占用一个
     * max_concurrent_runs 名额；停止位/封账/租期过期即释放（过期轮由恢复任务收敛行状态，
     * 名额不被无限 lease 拖住）。调用方须持主体行锁（预检事务内）。
     */
    public int countOccupied(String ownerType, String ownerId, Instant now) {
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_settle_batch"
                        + " WHERE owner_type = ? AND owner_id = ? AND status = 'open'"
                        + " AND stop_reason IS NULL AND expires_at >= ?",
                Integer.class,
                ownerType,
                ownerId,
                Timestamp.from(now));
        return count == null ? 0 : count;
    }

    private BatchRow mapRow(java.sql.ResultSet rs, int i) throws java.sql.SQLException {
        return new BatchRow(
                rs.getString(1),
                rs.getString(2),
                rs.getString(3),
                rs.getString(4),
                rs.getString(5),
                rs.getString(6),
                rs.getString(7),
                rs.getInt(8) == 0 && rs.wasNull() ? null : rs.getInt(8),
                rs.getString(9),
                rs.getString(10),
                rs.getString(11),
                rs.getInt(12),
                rs.getInt(13),
                rs.getString(14),
                rs.getString(15),
                rs.getBigDecimal(16),
                rs.getBigDecimal(17),
                rs.getBigDecimal(18),
                rs.getString(19),
                rs.getTimestamp(20).toInstant(),
                rs.getTimestamp(21).toInstant(),
                rs.getTimestamp(22) == null ? null : rs.getTimestamp(22).toInstant());
    }
}
