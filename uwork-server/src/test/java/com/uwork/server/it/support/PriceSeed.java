package com.uwork.server.it.support;

import com.uwork.server.common.ShortId;
import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Instant;
import org.springframework.jdbc.core.JdbcTemplate;

/**
 * 新价格四表（V23）测试夹具：显式测试输入（默认系数 1、兑换比例 1000，平台价 = 原价 × 1000 积分/百万 token，
 * 仅验证公式与链路，不是平台兑换比例/默认值）。运行时与测试都不读写旧价格表。
 */
public final class PriceSeed {

    private static final Instant DEFAULT_FROM = Instant.parse("2026-01-01T00:00:00Z");

    private PriceSeed() {}

    /** 清空新价格四表（测试类内跨用例复位；不影响旧表）。 */
    public static void clear(JdbcTemplate jdbc) {
        jdbc.update("DELETE FROM business_model_price_version");
        jdbc.update("DELETE FROM business_provider_price_tier");
        jdbc.update("DELETE FROM business_provider_price_time_band");
        jdbc.update("DELETE FROM business_provider_price_version");
    }

    /** 四维全部 priced 的原价版本＋对应平台价版本（系数 1、兑换比例 1000，平台价 = 原价 × 1000 积分/百万 token）。 */
    public static void seedFullVersion(
            JdbcTemplate jdbc, String modelId, int rateVersion,
            String input, String output, String cacheRead, String cacheWrite,
            String minCharge, Instant effectiveFrom) {
        seedProviderAllPriced(jdbc, modelId, rateVersion, "USD", "每百万tokens",
                input, output, cacheRead, cacheWrite, null);
        seedModelVersion(jdbc, modelId, rateVersion, "1", "1000",
                timesThousand(input), timesThousand(cacheRead), timesThousand(cacheWrite),
                timesThousand(output), null, minCharge, effectiveFrom, null);
    }

    public static void seedFullVersion(
            JdbcTemplate jdbc, String modelId, int rateVersion,
            String input, String output, String cacheRead, String cacheWrite,
            String minCharge) {
        seedFullVersion(jdbc, modelId, rateVersion, input, output, cacheRead, cacheWrite, minCharge, DEFAULT_FROM);
    }

    public static void seedProviderAllPriced(
            JdbcTemplate jdbc, String modelId, int rateVersion, String currency, String priceUnit,
            String input, String output, String cacheRead, String cacheWrite, String thinkingOutput) {
        seedProviderVersion(jdbc, modelId, rateVersion, currency, priceUnit,
                "priced", input, "priced", cacheRead, "priced", cacheWrite, "priced", output, thinkingOutput);
    }

    public static void seedProviderVersion(
            JdbcTemplate jdbc, String modelId, int rateVersion, String currency, String priceUnit,
            String inputState, String inputPrice, String cacheReadState, String cacheReadPrice,
            String cacheWriteState, String cacheWritePrice, String outputState, String outputPrice,
            String thinkingOutput) {
        jdbc.update(
                "INSERT INTO business_provider_price_version (id, model_id, rate_version, currency, price_unit,"
                        + " input_uncached_state, input_uncached_price, cache_read_state, cache_read_price,"
                        + " cache_write_state, cache_write_price, output_state, output_price,"
                        + " thinking_output_price) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
                        + " ON DUPLICATE KEY UPDATE currency = VALUES(currency), price_unit = VALUES(price_unit),"
                        + " input_uncached_state = VALUES(input_uncached_state),"
                        + " input_uncached_price = VALUES(input_uncached_price),"
                        + " cache_read_state = VALUES(cache_read_state), cache_read_price = VALUES(cache_read_price),"
                        + " cache_write_state = VALUES(cache_write_state),"
                        + " cache_write_price = VALUES(cache_write_price),"
                        + " output_state = VALUES(output_state), output_price = VALUES(output_price),"
                        + " thinking_output_price = VALUES(thinking_output_price)",
                ShortId.next(), modelId, rateVersion, currency, priceUnit,
                inputState, decimal(inputPrice), cacheReadState, decimal(cacheReadPrice),
                cacheWriteState, decimal(cacheWritePrice), outputState, decimal(outputPrice),
                decimal(thinkingOutput));
    }

    public static void seedModelVersion(
            JdbcTemplate jdbc, String modelId, int rateVersion, String coefficient, String exchangeRatio,
            String input, String cacheRead, String cacheWrite, String output, String thinking,
            String minCharge, Instant effectiveFrom, Instant effectiveTo) {
        jdbc.update(
                "INSERT INTO business_model_price_version (id, model_id, rate_version, coefficient,"
                        + " exchange_ratio, input_uncached_credits_per_mtok, cache_read_credits_per_mtok,"
                        + " cache_write_credits_per_mtok, output_credits_per_mtok,"
                        + " thinking_output_credits_per_mtok, min_charge_credits, effective_from, effective_to)"
                        + " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)"
                        + " ON DUPLICATE KEY UPDATE coefficient = VALUES(coefficient),"
                        + " exchange_ratio = VALUES(exchange_ratio),"
                        + " input_uncached_credits_per_mtok = VALUES(input_uncached_credits_per_mtok),"
                        + " cache_read_credits_per_mtok = VALUES(cache_read_credits_per_mtok),"
                        + " cache_write_credits_per_mtok = VALUES(cache_write_credits_per_mtok),"
                        + " output_credits_per_mtok = VALUES(output_credits_per_mtok),"
                        + " thinking_output_credits_per_mtok = VALUES(thinking_output_credits_per_mtok),"
                        + " min_charge_credits = VALUES(min_charge_credits),"
                        + " effective_from = VALUES(effective_from), effective_to = VALUES(effective_to)",
                ShortId.next(), modelId, rateVersion, decimal(coefficient), decimal(exchangeRatio),
                decimal(input), decimal(cacheRead), decimal(cacheWrite), decimal(output), decimal(thinking),
                decimal(minCharge), Timestamp.from(effectiveFrom),
                effectiveTo == null ? null : Timestamp.from(effectiveTo));
    }

    public static void seedTier(
            JdbcTemplate jdbc, String modelId, int rateVersion, long upToInputTokens,
            String input, String output, String cacheRead, String cacheWrite) {
        jdbc.update(
                "INSERT INTO business_provider_price_tier (id, model_id, rate_version, up_to_input_tokens,"
                        + " input_uncached_price, cache_read_price, cache_write_price, output_price)"
                        + " VALUES (?,?,?,?,?,?,?,?)"
                        + " ON DUPLICATE KEY UPDATE input_uncached_price = VALUES(input_uncached_price),"
                        + " cache_read_price = VALUES(cache_read_price),"
                        + " cache_write_price = VALUES(cache_write_price), output_price = VALUES(output_price)",
                ShortId.next(), modelId, rateVersion, upToInputTokens,
                decimal(input), decimal(cacheRead), decimal(cacheWrite), decimal(output));
    }

    public static void seedBand(
            JdbcTemplate jdbc, String modelId, int rateVersion, String name,
            String start, String end, String weekdaysJson,
            String input, String output, String cacheRead, String cacheWrite) {
        jdbc.update(
                "INSERT INTO business_provider_price_time_band (id, model_id, rate_version, band_name,"
                        + " band_start, band_end, weekdays, input_uncached_price,"
                        + " cache_read_price, cache_write_price, output_price)"
                        + " VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                ShortId.next(), modelId, rateVersion, name, start, end, weekdaysJson,
                decimal(input), decimal(cacheRead), decimal(cacheWrite), decimal(output));
    }

    /** 新格式冻结价格快照（系数 1、兑换比例 1000：平台价 = 原价 × 1000 积分/百万 token；withProviderCost 为逐尝试子集附原价快照）。 */
    public static String modelSnapshotJson(
            String modelId, String input, String output, String cacheRead, String cacheWrite,
            String minCharge, boolean withProviderCost) {
        String provider = "{\"id\":\"pp-snap\",\"rate_version\":1,\"currency\":\"USD\","
                + "\"price_unit\":\"每百万tokens\","
                + "\"input_uncached_state\":\"priced\",\"input_uncached_price\":\"" + input + "\","
                + "\"cache_read_state\":\"priced\",\"cache_read_price\":\"" + cacheRead + "\","
                + "\"cache_write_state\":\"priced\",\"cache_write_price\":\"" + cacheWrite + "\","
                + "\"output_state\":\"priced\",\"output_price\":\"" + output + "\","
                + "\"thinking_output_price\":null}";
        return "{\"models\":{\"" + modelId + "\":{\"rate_version\":1,\"coefficient\":\"1\","
                + "\"exchange_ratio\":\"1000\","
                + "\"input_uncached_credits_per_mtok\":\"" + timesThousand(input) + "\","
                + "\"output_credits_per_mtok\":\"" + timesThousand(output) + "\","
                + "\"cache_read_credits_per_mtok\":\"" + timesThousand(cacheRead) + "\","
                + "\"cache_write_credits_per_mtok\":\"" + timesThousand(cacheWrite) + "\","
                + "\"thinking_output_credits_per_mtok\":null,"
                + "\"min_charge_credits\":\"" + minCharge + "\","
                + "\"provider_price\":" + provider + ",\"tiers\":[],\"time_bands\":[]"
                + (withProviderCost ? ",\"provider_cost\":" + provider : "") + "}}}";
    }

    private static BigDecimal decimal(String value) {
        return value == null ? null : new BigDecimal(value);
    }

    private static String timesThousand(String value) {
        return new BigDecimal(value).multiply(BigDecimal.valueOf(1000)).toPlainString();
    }
}
