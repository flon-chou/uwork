package com.uwork.server.commerce.billing.dao;

import java.math.BigDecimal;
import java.util.List;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business_credit_ledger_entry 只追加读写（§5.5.1：账本只准 SELECT/INSERT，触发器拒 UPDATE/DELETE）。 */
@Repository
public class LedgerRepository {

    private final JdbcTemplate jdbc;

    public LedgerRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public boolean entryExists(String idempotencyKey) {
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_ledger_entry WHERE idempotency_key = ?",
                Integer.class,
                idempotencyKey);
        return count != null && count > 0;
    }

    public void insertConsume(
            String lotId,
            String ownerType,
            String ownerId,
            BigDecimal negatedDelta,
            BigDecimal balanceAfter,
            String refType,
            String refId,
            int rateVersion,
            String idempotencyKey) {
        jdbc.update(
                "INSERT INTO business_credit_ledger_entry (lot_id, owner_type, owner_id, entry_type,"
                        + " delta, balance_after, ref_type, ref_id, rate_version, idempotency_key)"
                        + " VALUES (?, ?, ?, 'consume', ?, ?, ?, ?, ?, ?)",
                lotId,
                ownerType,
                ownerId,
                negatedDelta,
                balanceAfter,
                refType,
                refId,
                rateVersion,
                idempotencyKey);
    }

    public int countByRef(String refType, String refId) {
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_ledger_entry WHERE ref_type = ? AND ref_id = ?",
                Integer.class,
                refType,
                refId);
        return count == null ? 0 : count;
    }

    public BigDecimal sumDeltaByRef(String refType, String refId) {
        BigDecimal sum = jdbc.queryForObject(
                "SELECT COALESCE(SUM(delta), 0) FROM business_credit_ledger_entry"
                        + " WHERE ref_type = ? AND ref_id = ? AND entry_type = 'consume'",
                BigDecimal.class,
                refType,
                refId);
        return sum == null ? BigDecimal.ZERO : sum;
    }

    /**
     * lot 级流水聚合分页（T09 对账-1；每日恒等有界扫描）：SQL 聚合＋游标分页，
     * 不把全历史流水搬入 Java Map 后再聚合。
     */
    public List<Map<String, Object>> lotLedgerSumsAfter(String cursorLotId, int limit) {
        return jdbc.queryForList(
                "SELECT e.lot_id, SUM(e.delta) AS ledger_sum, l.remaining"
                        + " FROM business_credit_ledger_entry e"
                        + " JOIN business_credit_lot l ON l.id = e.lot_id"
                        + " WHERE e.lot_id > ? GROUP BY e.lot_id, l.remaining"
                        + " ORDER BY e.lot_id LIMIT ?",
                cursorLotId,
                limit);
    }

    /** 流水引用未知批次（孤儿）清单（有界）。 */
    public List<String> orphanLotIds(int limit) {
        return jdbc.queryForList(
                "SELECT e.lot_id FROM business_credit_ledger_entry e"
                        + " LEFT JOIN business_credit_lot l ON l.id = e.lot_id"
                        + " WHERE l.id IS NULL GROUP BY e.lot_id LIMIT ?",
                String.class,
                limit);
    }
}
