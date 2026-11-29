package com.uwork.server.identity.account.dao;

import java.sql.Timestamp;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** business_registration_ticket 读写（DDL 真源=软件设计 §2.7.1；验证码与重置链接共用）。 */
@Repository
public class RegistrationTicketRepository {

    private final JdbcTemplate jdbc;

    public RegistrationTicketRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public record TicketRow(
            String id,
            String tokenHash,
            String channel,
            String target,
            String payload,
            int attemptCount,
            Timestamp expiresAt,
            Timestamp consumedAt) {}

    /** 插入票据（T12：hvDigest＝人机验证证明摘要；NULL=未启用；uq_reg_ticket_hv 兜底防并发重复证明）。 */
    public void insertTicket(
            String channel,
            String id,
            String tokenHash,
            String target,
            String payload,
            Timestamp expiresAt,
            String hvDigest) {
        jdbc.update(
                "INSERT INTO business_registration_ticket (id, token_hash, channel, target,"
                        + " payload, expires_at, human_verification_digest)"
                        + " VALUES (?, ?, ?, ?, ?, ?, ?)",
                id,
                tokenHash,
                channel,
                target,
                payload,
                expiresAt,
                hvDigest);
    }

    public Optional<TicketRow> findLatestUnconsumed(String channel, String target) {
        List<TicketRow> rows =
                jdbc.query(
                        "SELECT id, token_hash, channel, target, payload, attempt_count,"
                                + " expires_at, consumed_at FROM business_registration_ticket"
                                + " WHERE channel = ? AND target = ? AND consumed_at IS NULL"
                                + " ORDER BY created_at DESC LIMIT 1",
                        (rs, i) ->
                                new TicketRow(
                                        rs.getString(1),
                                        rs.getString(2),
                                        rs.getString(3),
                                        rs.getString(4),
                                        rs.getString(5),
                                        rs.getInt(6),
                                        rs.getTimestamp(7),
                                        rs.getTimestamp(8)),
                        channel,
                        target);
        return rows.stream().findFirst();
    }

    public Optional<TicketRow> findByTokenHash(String channel, String tokenHash) {
        List<TicketRow> rows =
                jdbc.query(
                        "SELECT id, token_hash, channel, target, payload, attempt_count,"
                                + " expires_at, consumed_at FROM business_registration_ticket"
                                + " WHERE channel = ? AND token_hash = ? AND consumed_at IS NULL"
                                + " ORDER BY created_at DESC LIMIT 1",
                        (rs, i) ->
                                new TicketRow(
                                        rs.getString(1),
                                        rs.getString(2),
                                        rs.getString(3),
                                        rs.getString(4),
                                        rs.getString(5),
                                        rs.getInt(6),
                                        rs.getTimestamp(7),
                                        rs.getTimestamp(8)),
                        channel,
                        tokenHash);
        return rows.stream().findFirst();
    }

    public boolean hasRecentRequest(String channel, String target, Timestamp since) {
        Boolean recent =
                jdbc.queryForObject(
                        "SELECT COUNT(*) > 0 FROM business_registration_ticket"
                                + " WHERE channel = ? AND target = ? AND created_at > ?",
                        Boolean.class,
                        channel,
                        target,
                        since);
        return Boolean.TRUE.equals(recent);
    }

    public int countCreatedSince(String channel, String target, Timestamp since) {
        Integer count =
                jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_registration_ticket"
                                + " WHERE channel = ? AND target = ? AND created_at > ?",
                        Integer.class,
                        channel,
                        target,
                        since);
        return count == null ? 0 : count;
    }

    public void consume(String id) {
        jdbc.update(
                "UPDATE business_registration_ticket SET consumed_at = NOW(6) WHERE id = ?", id);
    }

    public int bumpAttempts(String id) {
        jdbc.update(
                "UPDATE business_registration_ticket SET attempt_count = attempt_count + 1"
                        + " WHERE id = ?",
                id);
        Integer count =
                jdbc.queryForObject(
                        "SELECT attempt_count FROM business_registration_ticket WHERE id = ?",
                        Integer.class,
                        id);
        return count == null ? 0 : count;
    }

    /**
     * 失败计数独立短事务提交（T02；F03）：注册主事务被拒回滚时，验证码错误次数不随回滚丢失。
     * 成功消费（consume）仍留在注册事务内，与建号、试用发放同事务（软件设计 §7.3.1）。
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public int bumpAttemptsIndependent(String id) {
        return bumpAttempts(id);
    }

    /** 达到阈值后的封禁消费同属失败路径，独立提交（不随注册回滚复活票据）。 */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void consumeIndependent(String id) {
        consume(id);
    }
}
