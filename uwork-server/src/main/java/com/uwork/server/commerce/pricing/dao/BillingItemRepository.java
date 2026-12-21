package com.uwork.server.commerce.pricing.dao;

import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Instant;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** 非 token 计费项（business_billing_item）读写。 */
@Repository
public class BillingItemRepository {

    private final JdbcTemplate jdbc;

    public BillingItemRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public int nextItemRateVersion(String itemKey) {
        Integer max = jdbc.queryForObject(
                "SELECT MAX(rate_version) FROM business_billing_item WHERE item_key = ?",
                Integer.class,
                itemKey);
        return (max == null ? 0 : max) + 1;
    }

    public void insertBillingItem(
            String id, String itemKey, int rateVersion, BigDecimal creditsPerUnit, String unit, Instant effectiveFrom) {
        jdbc.update(
                "INSERT INTO business_billing_item (id, item_key, rate_version, credits_per_unit, unit,"
                        + " effective_from) VALUES (?, ?, ?, ?, ?, ?)",
                id,
                itemKey,
                rateVersion,
                creditsPerUnit,
                unit,
                Timestamp.from(effectiveFrom));
    }
}
