package com.uwork.server.commerce.pricing.dao;

import com.uwork.server.commerce.pricing.model.ModelPriceVersionDO;
import com.uwork.server.commerce.pricing.model.PriceDimensionState;
import com.uwork.server.commerce.pricing.model.ProviderPriceTierDO;
import com.uwork.server.commerce.pricing.model.ProviderPriceTimeBandDO;
import com.uwork.server.commerce.pricing.model.ProviderPriceVersionDO;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Time;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import tools.jackson.databind.ObjectMapper;

/**
 * 新价格四表读写（V23 独立命名表，§5.4.1）：供应商原价版本、阶梯原价、忙闲时段原价、平台价版本。
 * 不读写旧价格表（旧表留待第 4 批守卫退役）。
 */
@Repository
public class PriceModelRepository {

    private static final String PROVIDER_COLUMNS = "id, model_id, rate_version, currency, price_unit,"
            + " input_uncached_state, input_uncached_price, cache_read_state, cache_read_price,"
            + " cache_write_state, cache_write_price, output_state, output_price, thinking_output_price";
    private static final String MODEL_COLUMNS = "id, model_id, rate_version, coefficient, exchange_ratio,"
            + " input_uncached_credits_per_ktok, cache_read_credits_per_ktok, cache_write_credits_per_ktok,"
            + " output_credits_per_ktok, thinking_output_credits_per_ktok, min_charge_credits,"
            + " effective_from, effective_to";

    private final JdbcTemplate jdbc;
    private final ObjectMapper mapper;

    public PriceModelRepository(JdbcTemplate jdbc, ObjectMapper mapper) {
        this.jdbc = jdbc;
        this.mapper = mapper;
    }

    public void insertProviderPrice(ProviderPriceVersionDO row) {
        jdbc.update("INSERT INTO business_provider_price_version (" + PROVIDER_COLUMNS
                        + ") VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                row.id(), row.modelId(), row.rateVersion(), row.currency(), row.priceUnit(),
                row.inputUncachedState().code(), row.inputUncachedPrice(),
                row.cacheReadState().code(), row.cacheReadPrice(),
                row.cacheWriteState().code(), row.cacheWritePrice(),
                row.outputState().code(), row.outputPrice(), row.thinkingOutputPrice());
    }

    public Optional<ProviderPriceVersionDO> findProviderPrice(String modelId, int rateVersion) {
        return jdbc.query("SELECT " + PROVIDER_COLUMNS + " FROM business_provider_price_version"
                        + " WHERE model_id = ? AND rate_version = ?", (rs, i) -> mapProvider(rs), modelId, rateVersion)
                .stream().findFirst();
    }

    public List<ProviderPriceVersionDO> listProviderPrices(String modelId) {
        return jdbc.query("SELECT " + PROVIDER_COLUMNS + " FROM business_provider_price_version"
                + " WHERE model_id = ? ORDER BY rate_version", (rs, i) -> mapProvider(rs), modelId);
    }

    public Optional<ProviderPriceVersionDO> findLatestProviderPrice(String modelId) {
        return jdbc.query("SELECT " + PROVIDER_COLUMNS + " FROM business_provider_price_version"
                        + " WHERE model_id = ? ORDER BY rate_version DESC LIMIT 1",
                (rs, i) -> mapProvider(rs), modelId).stream().findFirst();
    }

    public void insertTier(ProviderPriceTierDO row) {
        jdbc.update("INSERT INTO business_provider_price_tier (id, model_id, rate_version, up_to_input_tokens,"
                        + " input_uncached_price, cache_read_price, cache_write_price, output_price)"
                        + " VALUES (?,?,?,?,?,?,?,?)",
                row.id(), row.modelId(), row.rateVersion(), row.upToInputTokens(),
                row.inputUncachedPrice(), row.cacheReadPrice(), row.cacheWritePrice(), row.outputPrice());
    }

    public List<ProviderPriceTierDO> findTiers(String modelId, int rateVersion) {
        return jdbc.query("SELECT id, model_id, rate_version, up_to_input_tokens, input_uncached_price,"
                        + " cache_read_price, cache_write_price, output_price FROM business_provider_price_tier"
                        + " WHERE model_id = ? AND rate_version = ? ORDER BY up_to_input_tokens",
                (rs, i) -> new ProviderPriceTierDO(rs.getString(1), rs.getString(2), rs.getInt(3), rs.getLong(4),
                        rs.getBigDecimal(5), rs.getBigDecimal(6), rs.getBigDecimal(7), rs.getBigDecimal(8)),
                modelId, rateVersion);
    }

    public void insertTimeBand(ProviderPriceTimeBandDO row) {
        jdbc.update("INSERT INTO business_provider_price_time_band (id, model_id, rate_version, band_name,"
                        + " band_start, band_end, weekdays, input_uncached_price, cache_read_price,"
                        + " cache_write_price, output_price) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                row.id(), row.modelId(), row.rateVersion(), row.bandName(),
                Time.valueOf(row.bandStart()), Time.valueOf(row.bandEnd()),
                mapper.writeValueAsString(row.weekdays()),
                row.inputUncachedPrice(), row.cacheReadPrice(), row.cacheWritePrice(), row.outputPrice());
    }

    public List<ProviderPriceTimeBandDO> findTimeBands(String modelId, int rateVersion) {
        return jdbc.query("SELECT id, model_id, rate_version, band_name, band_start, band_end, weekdays,"
                        + " input_uncached_price, cache_read_price, cache_write_price, output_price"
                        + " FROM business_provider_price_time_band WHERE model_id = ? AND rate_version = ?",
                (rs, i) -> new ProviderPriceTimeBandDO(rs.getString(1), rs.getString(2), rs.getInt(3),
                        rs.getString(4), rs.getTime(5).toLocalTime(), rs.getTime(6).toLocalTime(),
                        readWeekdays(rs.getString(7)), rs.getBigDecimal(8),
                        rs.getBigDecimal(9), rs.getBigDecimal(10), rs.getBigDecimal(11)),
                modelId, rateVersion);
    }

    /** 平台价下一版本号：改原价或改系数都生成新 rate_version（历史版本不追溯）。 */
    /** 共享价格版本号：原价版本与平台价版本按同一 rate_version 成对固化（取两表最大值 +1）。 */
    public int nextSharedRateVersion(String modelId) {
        Integer max = jdbc.queryForObject(
                "SELECT GREATEST(COALESCE((SELECT MAX(rate_version) FROM business_provider_price_version"
                        + " WHERE model_id = ?), 0), COALESCE((SELECT MAX(rate_version) FROM business_model_price_version"
                        + " WHERE model_id = ?), 0))",
                Integer.class, modelId, modelId);
        return (max == null ? 0 : max) + 1;
    }

    /** 旧开放版本封口：新版本发布时把已生效的开放版本 effective_to 收口到新版本生效时刻。 */
    public void closeOpenModelVersions(String modelId, Instant effectiveTo) {
        jdbc.update("UPDATE business_model_price_version SET effective_to = ? WHERE model_id = ?"
                        + " AND effective_to IS NULL AND effective_from <= ?",
                Timestamp.from(effectiveTo), modelId, Timestamp.from(effectiveTo));
    }

    public void insertModelPrice(ModelPriceVersionDO row) {
        jdbc.update("INSERT INTO business_model_price_version (" + MODEL_COLUMNS
                        + ") VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                row.id(), row.modelId(), row.rateVersion(), row.coefficient(), row.exchangeRatio(),
                row.inputUncachedCreditsPerKtok(), row.cacheReadCreditsPerKtok(),
                row.cacheWriteCreditsPerKtok(), row.outputCreditsPerKtok(),
                row.thinkingOutputCreditsPerKtok(), row.minChargeCredits(),
                Timestamp.from(row.effectiveFrom()),
                row.effectiveTo() == null ? null : Timestamp.from(row.effectiveTo()));
    }

    public Optional<Instant> findMaxModelPriceEffectiveFrom(String modelId) {
        Timestamp max = jdbc.queryForObject(
                "SELECT MAX(effective_from) FROM business_model_price_version WHERE model_id = ?",
                Timestamp.class, modelId);
        return max == null ? Optional.empty() : Optional.of(max.toInstant());
    }

    public Optional<ModelPriceVersionDO> findLatestModelPrice(String modelId) {
        return jdbc.query("SELECT " + MODEL_COLUMNS + " FROM business_model_price_version"
                        + " WHERE model_id = ? ORDER BY rate_version DESC LIMIT 1",
                (rs, i) -> mapModel(rs), modelId).stream().findFirst();
    }

    public Optional<ModelPriceVersionDO> findModelPrice(String modelId, int rateVersion) {
        return jdbc.query("SELECT " + MODEL_COLUMNS + " FROM business_model_price_version"
                        + " WHERE model_id = ? AND rate_version = ?", (rs, i) -> mapModel(rs), modelId, rateVersion)
                .stream().findFirst();
    }

    public Optional<ModelPriceVersionDO> findEffectiveModelPrice(String modelId, Instant at) {
        return jdbc.query("SELECT " + MODEL_COLUMNS + " FROM business_model_price_version"
                        + " WHERE model_id = ? AND effective_from <= ? AND (effective_to IS NULL OR effective_to > ?)"
                        + " ORDER BY rate_version DESC LIMIT 1",
                (rs, i) -> mapModel(rs), modelId, Timestamp.from(at), Timestamp.from(at))
                .stream().findFirst();
    }

    public List<ModelPriceVersionDO> listEffectiveModelPrices(Instant at) {
        return jdbc.query("SELECT " + MODEL_COLUMNS + " FROM business_model_price_version"
                        + " WHERE effective_from <= ? AND (effective_to IS NULL OR effective_to > ?)",
                (rs, i) -> mapModel(rs), Timestamp.from(at), Timestamp.from(at));
    }

    public List<String> listModelIds() {
        return jdbc.queryForList(
                "SELECT model_id FROM business_provider_price_version"
                        + " UNION SELECT model_id FROM business_model_price_version ORDER BY model_id",
                String.class);
    }

    /** 已有平台价版本的模型（比例变更平台级重估的候选面）。 */
    public List<String> listModelIdsWithPlatformPrice() {
        return jdbc.queryForList(
                "SELECT DISTINCT model_id FROM business_model_price_version ORDER BY model_id",
                String.class);
    }

    /** 平台移除渠道模型时清理该模型的当前价格配置（历史账务与调用记录的价格快照不受影响）。 */
    public void deleteModelPrices(String modelId) {
        jdbc.update("DELETE FROM business_provider_price_tier WHERE model_id = ?", modelId);
        jdbc.update("DELETE FROM business_provider_price_time_band WHERE model_id = ?", modelId);
        jdbc.update("DELETE FROM business_provider_price_version WHERE model_id = ?", modelId);
        jdbc.update("DELETE FROM business_model_price_version WHERE model_id = ?", modelId);
    }

    public Optional<ModelPriceVersionDO> findNextUpcomingModelPrice(String modelId, Instant from) {
        return jdbc.query("SELECT " + MODEL_COLUMNS + " FROM business_model_price_version"
                        + " WHERE model_id = ? AND effective_from > ? ORDER BY effective_from LIMIT 1",
                (rs, i) -> mapModel(rs), modelId, Timestamp.from(from))
                .stream().findFirst();
    }

    public List<ModelPriceVersionDO> listUpcomingModelPrices(Instant fromExclusive, Instant toInclusive) {
        return jdbc.query("SELECT " + MODEL_COLUMNS + " FROM business_model_price_version"
                        + " WHERE effective_from > ? AND effective_from <= ? ORDER BY effective_from, model_id",
                (rs, i) -> mapModel(rs), Timestamp.from(fromExclusive), Timestamp.from(toInclusive));
    }

    private ProviderPriceVersionDO mapProvider(ResultSet rs) throws SQLException {
        return new ProviderPriceVersionDO(
                rs.getString(1), rs.getString(2), rs.getInt(3), rs.getString(4), rs.getString(5),
                PriceDimensionState.ofCode(rs.getString(6)), rs.getBigDecimal(7),
                PriceDimensionState.ofCode(rs.getString(8)), rs.getBigDecimal(9),
                PriceDimensionState.ofCode(rs.getString(10)), rs.getBigDecimal(11),
                PriceDimensionState.ofCode(rs.getString(12)), rs.getBigDecimal(13), rs.getBigDecimal(14));
    }

    private ModelPriceVersionDO mapModel(ResultSet rs) throws SQLException {
        return new ModelPriceVersionDO(
                rs.getString(1), rs.getString(2), rs.getInt(3), rs.getBigDecimal(4), rs.getBigDecimal(5),
                rs.getBigDecimal(6), rs.getBigDecimal(7), rs.getBigDecimal(8), rs.getBigDecimal(9),
                rs.getBigDecimal(10), rs.getBigDecimal(11),
                rs.getTimestamp(12).toInstant(),
                rs.getTimestamp(13) == null ? null : rs.getTimestamp(13).toInstant());
    }

    private List<Integer> readWeekdays(String json) {
        List<Integer> values = new ArrayList<>();
        for (var node : mapper.readTree(json)) values.add(node.asInt());
        return List.copyOf(values);
    }
}
