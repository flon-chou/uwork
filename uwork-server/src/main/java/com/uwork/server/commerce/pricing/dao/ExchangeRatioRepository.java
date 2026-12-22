package com.uwork.server.commerce.pricing.dao;

import com.uwork.server.commerce.pricing.model.ExchangeRatioDO;
import java.math.BigDecimal;
import java.sql.Timestamp;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** system_exchange_ratio 读写（表 DDL 真源=软件设计 §2.7.1；取最大版本行；写入=版本化新行）。 */
@Repository
public class ExchangeRatioRepository {

    private final JdbcTemplate jdbc;

    public ExchangeRatioRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public Optional<ExchangeRatioDO> findLatest() {
        return jdbc.query(
                        "SELECT version, ratio, updated_by, created_at FROM system_exchange_ratio"
                                + " ORDER BY version DESC LIMIT 1",
                        (rs, i) -> new ExchangeRatioDO(
                                rs.getInt(1),
                                rs.getBigDecimal(2),
                                rs.getString(3),
                                toInstant(rs.getTimestamp(4))))
                .stream()
                .findFirst();
    }

    public void insert(int version, BigDecimal ratio, String updatedBy) {
        jdbc.update(
                "INSERT INTO system_exchange_ratio (version, ratio, updated_by) VALUES (?, ?, ?)",
                version,
                ratio,
                updatedBy);
    }

    private static java.time.Instant toInstant(Timestamp timestamp) {
        return timestamp == null ? null : timestamp.toInstant();
    }
}
