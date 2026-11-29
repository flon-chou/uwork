package com.uwork.server.commerce.pricing.dao;

import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalTime;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** 三张价格表＋分时带读写（business_model_price / business_provider_price / business_billing_item / business_model_time_band；DDL §2.7.1）。 */
@Repository
public class PriceRepository {

    public record PriceRow(
            String id,
            String modelId,
            String provider,
            boolean cacheInPromptTokens,
            int rateVersion,
            BigDecimal inputPerKtok,
            BigDecimal outputPerKtok,
            BigDecimal cacheReadPerKtok,
            BigDecimal cacheWritePerKtok,
            BigDecimal minChargeCredits,
            Instant effectiveFrom,
            Instant effectiveTo) {}

    public record BandRow(
            String id,
            String modelId,
            LocalTime bandStart,
            LocalTime bandEnd,
            List<Integer> weekdays,
            String pricingMode,
            BigDecimal multiplier,
            BigDecimal inputPerKtok,
            BigDecimal outputPerKtok,
            BigDecimal cacheReadPerKtok,
            BigDecimal cacheWritePerKtok,
            int rateVersion,
            Instant effectiveFrom,
            Instant effectiveTo,
            String status) {}

    private final JdbcTemplate jdbc;

    public PriceRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public List<String> listModelIds() {
        return jdbc.queryForList(
                "SELECT model_id FROM business_model_price UNION SELECT model_id FROM business_provider_price"
                        + " ORDER BY model_id",
                String.class);
    }

    public int nextRateVersion(String modelId) {
        Integer max = jdbc.queryForObject(
                "SELECT MAX(rate_version) FROM business_model_price WHERE model_id = ?",
                Integer.class,
                modelId);
        return (max == null ? 0 : max) + 1;
    }

    /**
     * 旧开放版本封口（SCD-2：发布即新版本，历史不追溯）。
     * 同一生效时刻发布更高版本时旧行也须封口（生效区间收为空集，由 rate_version 决胜）——
     * 严格小于会让同刻发布的旧行保持开放，与新行并存双生效（L7 复现，T02 批次修复）。
     */
    public void closeOpenVersions(String modelId, Instant effectiveTo) {
        jdbc.update(
                "UPDATE business_model_price SET effective_to = ? WHERE model_id = ?"
                        + " AND effective_to IS NULL AND effective_from <= ?",
                Timestamp.from(effectiveTo),
                modelId,
                Timestamp.from(effectiveTo));
    }

    public void insertPrice(PriceRow row) {
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok, min_charge_credits,"
                        + " effective_from, effective_to) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                row.id(),
                row.modelId(),
                row.provider(),
                row.cacheInPromptTokens(),
                row.rateVersion(),
                row.inputPerKtok(),
                row.outputPerKtok(),
                row.cacheReadPerKtok(),
                row.cacheWritePerKtok(),
                row.minChargeCredits(),
                Timestamp.from(row.effectiveFrom()),
                row.effectiveTo() == null ? null : Timestamp.from(row.effectiveTo()));
    }

    public Optional<PriceRow> findEffective(String modelId, Instant at) {
        List<PriceRow> rows = queryPrices(
                " WHERE model_id = ? AND effective_from <= ? AND (effective_to IS NULL OR effective_to > ?)"
                        + " ORDER BY rate_version DESC LIMIT 1",
                at,
                modelId);
        return rows.stream().findFirst();
    }

    public List<PriceRow> listEffective(Instant at) {
        return queryPrices(
                " WHERE effective_from <= ? AND (effective_to IS NULL OR effective_to > ?)", at, null);
    }

    /** 未来生效价格行（upcoming 公告数据半边，Q-8）：effective_from ∈ (from, to]。 */
    public List<PriceRow> listUpcoming(Instant from, Instant to) {
        return jdbc.query(
                "SELECT id, model_id, provider, cache_in_prompt_tokens, rate_version,"
                        + " input_credits_per_ktok, output_credits_per_ktok, cache_read_credits_per_ktok,"
                        + " cache_write_credits_per_ktok, min_charge_credits, effective_from, effective_to"
                        + " FROM business_model_price WHERE effective_from > ? AND effective_from <= ?"
                        + " ORDER BY effective_from, model_id",
                (rs, i) ->
                        new PriceRow(
                                rs.getString(1),
                                rs.getString(2),
                                rs.getString(3),
                                rs.getBoolean(4),
                                rs.getInt(5),
                                rs.getBigDecimal(6),
                                rs.getBigDecimal(7),
                                rs.getBigDecimal(8),
                                rs.getBigDecimal(9),
                                rs.getBigDecimal(10),
                                rs.getTimestamp(11).toInstant(),
                                rs.getTimestamp(12) == null ? null : rs.getTimestamp(12).toInstant()),
                Timestamp.from(from),
                Timestamp.from(to));
    }

    public Optional<PriceRow> findNextUpcoming(String modelId, Instant from) {
        return jdbc.query(
                        "SELECT id, model_id, provider, cache_in_prompt_tokens, rate_version,"
                                + " input_credits_per_ktok, output_credits_per_ktok, cache_read_credits_per_ktok,"
                                + " cache_write_credits_per_ktok, min_charge_credits, effective_from, effective_to"
                                + " FROM business_model_price WHERE model_id = ? AND effective_from > ?"
                                + " ORDER BY effective_from ASC LIMIT 1",
                        (rs, i) ->
                                new PriceRow(
                                        rs.getString(1),
                                        rs.getString(2),
                                        rs.getString(3),
                                        rs.getBoolean(4),
                                        rs.getInt(5),
                                        rs.getBigDecimal(6),
                                        rs.getBigDecimal(7),
                                        rs.getBigDecimal(8),
                                        rs.getBigDecimal(9),
                                        rs.getBigDecimal(10),
                                        rs.getTimestamp(11).toInstant(),
                                        rs.getTimestamp(12) == null ? null : rs.getTimestamp(12).toInstant()),
                        modelId,
                        Timestamp.from(from))
                .stream()
                .findFirst();
    }

    private List<PriceRow> queryPrices(String where, Instant at, String modelId) {
        String sql =
                "SELECT id, model_id, provider, cache_in_prompt_tokens, rate_version,"
                        + " input_credits_per_ktok, output_credits_per_ktok, cache_read_credits_per_ktok,"
                        + " cache_write_credits_per_ktok, min_charge_credits, effective_from, effective_to"
                        + " FROM business_model_price"
                        + where;
        Object[] args =
                modelId == null
                        ? new Object[] {Timestamp.from(at), Timestamp.from(at)}
                        : new Object[] {modelId, Timestamp.from(at), Timestamp.from(at)};
        return jdbc.query(
                sql,
                (rs, i) ->
                        new PriceRow(
                                rs.getString(1),
                                rs.getString(2),
                                rs.getString(3),
                                rs.getBoolean(4),
                                rs.getInt(5),
                                rs.getBigDecimal(6),
                                rs.getBigDecimal(7),
                                rs.getBigDecimal(8),
                                rs.getBigDecimal(9),
                                rs.getBigDecimal(10),
                                rs.getTimestamp(11).toInstant(),
                                rs.getTimestamp(12) == null ? null : rs.getTimestamp(12).toInstant()),
                args);
    }

    public void insertProviderPrice(
            String id,
            String provider,
            String modelId,
            String currency,
            BigDecimal inputPerMtok,
            BigDecimal outputPerMtok,
            BigDecimal cacheReadPerMtok,
            BigDecimal cacheWritePerMtok,
            String sourceUrl,
            Instant effectiveFrom,
            Instant effectiveTo) {
        jdbc.update(
                "INSERT INTO business_provider_price (id, provider, model_id, currency, input_per_mtok,"
                        + " output_per_mtok, cache_read_per_mtok, cache_write_per_mtok, source_url,"
                        + " effective_from, effective_to) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                id,
                provider,
                modelId,
                currency,
                inputPerMtok,
                outputPerMtok,
                cacheReadPerMtok,
                cacheWritePerMtok,
                sourceUrl,
                Timestamp.from(effectiveFrom),
                effectiveTo == null ? null : Timestamp.from(effectiveTo));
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

    public void insertBand(BandRow row) {
        jdbc.update(
                "INSERT INTO business_model_time_band (id, model_id, band_start, band_end, weekdays,"
                        + " pricing_mode, multiplier, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok, rate_version,"
                        + " effective_from, effective_to, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                row.id(),
                row.modelId(),
                row.bandStart(),
                row.bandEnd(),
                weekdaysJson(row.weekdays()),
                row.pricingMode(),
                row.multiplier(),
                row.inputPerKtok(),
                row.outputPerKtok(),
                row.cacheReadPerKtok(),
                row.cacheWritePerKtok(),
                row.rateVersion(),
                Timestamp.from(row.effectiveFrom()),
                row.effectiveTo() == null ? null : Timestamp.from(row.effectiveTo()),
                row.status());
    }

    /** 同模型同版本、生效窗口与 [from,to) 相交的活跃带（重叠检测候选；to null＝开放区间）。 */
    public List<BandRow> listBandsOverlappingWindow(String modelId, int rateVersion, Instant from, Instant to) {
        return queryBands(
                " WHERE model_id = ? AND rate_version = ? AND status = 'active'"
                        + " AND (? IS NULL OR effective_from < ?)"
                        + " AND (effective_to IS NULL OR effective_to > ?)",
                modelId,
                rateVersion,
                to == null ? null : Timestamp.from(to),
                to == null ? null : Timestamp.from(to),
                Timestamp.from(from));
    }

    /** 生效窗口包含 at 的活跃带（目录视图与结算匹配）。 */
    /**
     * 供应商成本行（T05；§3.3）：按渠道 provider＋模型＋生效期取当前行——
     * 逐尝试冻结其快照（upstream_cost 由 T08 据此写入；备渠道/重试不沿用主渠道成本）。
     */
    public java.util.Optional<ProviderPriceRow> findEffectiveProvider(
            String provider, String modelId, Instant at) {
        java.util.List<ProviderPriceRow> rows = jdbc.query(
                "SELECT id, provider, model_id, currency, input_per_mtok, output_per_mtok,"
                        + " cache_read_per_mtok, cache_write_per_mtok, effective_from, effective_to"
                        + " FROM business_provider_price WHERE provider = ? AND model_id = ?"
                        + " AND effective_from <= ? AND (effective_to IS NULL OR effective_to > ?)"
                        + " ORDER BY effective_from DESC LIMIT 1",
                PriceRepository::providerPriceRow,
                provider,
                modelId,
                java.sql.Timestamp.from(at),
                java.sql.Timestamp.from(at));
        return rows.stream().findFirst();
    }

    public List<ProviderPriceRow> listCurrentAndUpcomingProviderPrices(String modelId, Instant at) {
        return jdbc.query(
                "SELECT id, provider, model_id, currency, input_per_mtok, output_per_mtok,"
                        + " cache_read_per_mtok, cache_write_per_mtok, effective_from, effective_to"
                        + " FROM business_provider_price WHERE model_id = ?"
                        + " AND (effective_to IS NULL OR effective_to > ?)"
                        + " ORDER BY (effective_from <= ?) DESC, effective_from DESC",
                PriceRepository::providerPriceRow,
                modelId,
                Timestamp.from(at),
                Timestamp.from(at));
    }

    private static ProviderPriceRow providerPriceRow(java.sql.ResultSet rs, int rowNum)
            throws java.sql.SQLException {
        return new ProviderPriceRow(
                rs.getString(1),
                rs.getString(2),
                rs.getString(3),
                rs.getString(4),
                rs.getBigDecimal(5),
                rs.getBigDecimal(6),
                rs.getBigDecimal(7),
                rs.getBigDecimal(8),
                rs.getTimestamp(9).toInstant(),
                rs.getTimestamp(10) == null ? null : rs.getTimestamp(10).toInstant());
    }

    public record ProviderPriceRow(
            String id,
            String provider,
            String modelId,
            String currency,
            java.math.BigDecimal inputPerMtok,
            java.math.BigDecimal outputPerMtok,
            java.math.BigDecimal cacheReadPerMtok,
            java.math.BigDecimal cacheWritePerMtok,
            Instant effectiveFrom,
            Instant effectiveTo) {}

    public List<BandRow> listEffectiveBands(String modelId, int rateVersion, Instant at) {
        return queryBands(
                " WHERE model_id = ? AND rate_version = ? AND status = 'active'"
                        + " AND effective_from <= ? AND (effective_to IS NULL OR effective_to > ?)",
                modelId,
                rateVersion,
                Timestamp.from(at),
                Timestamp.from(at));
    }

    private List<BandRow> queryBands(String where, Object... args) {
        return jdbc.query(
                "SELECT id, model_id, band_start, band_end, weekdays, pricing_mode, multiplier,"
                        + " input_credits_per_ktok, output_credits_per_ktok, cache_read_credits_per_ktok,"
                        + " cache_write_credits_per_ktok, rate_version, effective_from, effective_to, status"
                        + " FROM business_model_time_band"
                        + where,
                (rs, i) ->
                        new BandRow(
                                rs.getString(1),
                                rs.getString(2),
                                rs.getObject(3, LocalTime.class),
                                rs.getObject(4, LocalTime.class),
                                parseWeekdays(rs.getString(5)),
                                rs.getString(6),
                                rs.getBigDecimal(7),
                                rs.getBigDecimal(8),
                                rs.getBigDecimal(9),
                                rs.getBigDecimal(10),
                                rs.getBigDecimal(11),
                                rs.getInt(12),
                                rs.getTimestamp(13).toInstant(),
                                rs.getTimestamp(14) == null ? null : rs.getTimestamp(14).toInstant(),
                                rs.getString(15)),
                args);
    }

    static String weekdaysJson(List<Integer> weekdays) {
        if (weekdays == null || weekdays.isEmpty()) {
            return "[]";
        }
        StringBuilder sb = new StringBuilder("[");
        for (int i = 0; i < weekdays.size(); i++) {
            if (i > 0) {
                sb.append(',');
            }
            sb.append(weekdays.get(i));
        }
        return sb.append(']').toString();
    }

    static List<Integer> parseWeekdays(String json) {
        List<Integer> out = new java.util.ArrayList<>();
        if (json == null) {
            return out;
        }
        for (String part : json.replaceAll("[\\[\\] ]", "").split(",")) {
            if (!part.isEmpty()) {
                out.add(Integer.parseInt(part));
            }
        }
        return out;
    }
}
