package com.uwork.server.commerce.pricing.service;

import com.uwork.server.commerce.pricing.dto.DimensionPrices;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoField;
import java.util.Comparator;
import java.util.List;
import java.util.Set;

/**
 * 分时规则匹配（软件设计 §5.4.2 前置步骤唯一真源：model_id/rate_version/weekdays/[band_start, band_end)
 * 跨零点环绕判定；多条命中取生效区间最新、multiplier 更小者；无命中回落基础价）。时刻统一 UTC。
 */
public final class TimeBandMatcher {

    private TimeBandMatcher() {}

    /** business_model_time_band 行快照（absolute 模式 multiplier 为 null，四维单价列反之）。 */
    public record TimeBandRule(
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
            String status) {

        public TimeBandRule withModelId(String newModelId) {
            return new TimeBandRule(newModelId, bandStart, bandEnd, weekdays, pricingMode, multiplier,
                    inputPerKtok, outputPerKtok, cacheReadPerKtok, cacheWritePerKtok, rateVersion,
                    effectiveFrom, effectiveTo, status);
        }

        public TimeBandRule withRateVersion(int newRateVersion) {
            return new TimeBandRule(modelId, bandStart, bandEnd, weekdays, pricingMode, multiplier,
                    inputPerKtok, outputPerKtok, cacheReadPerKtok, cacheWritePerKtok, newRateVersion,
                    effectiveFrom, effectiveTo, status);
        }

        public TimeBandRule withStatus(String newStatus) {
            return new TimeBandRule(modelId, bandStart, bandEnd, weekdays, pricingMode, multiplier,
                    inputPerKtok, outputPerKtok, cacheReadPerKtok, cacheWritePerKtok, rateVersion,
                    effectiveFrom, effectiveTo, newStatus);
        }

        public TimeBandRule withEffectiveFrom(Instant newFrom) {
            return new TimeBandRule(modelId, bandStart, bandEnd, weekdays, pricingMode, multiplier,
                    inputPerKtok, outputPerKtok, cacheReadPerKtok, cacheWritePerKtok, rateVersion,
                    newFrom, effectiveTo, status);
        }
    }

    public static DimensionPrices resolve(
            Instant t, String modelId, int rateVersion, List<TimeBandRule> rules, DimensionPrices basePrices) {
        List<TimeBandRule> hits = rules.stream()
                .filter(rule -> matchesRule(t, modelId, rateVersion, rule))
                .sorted(Comparator.comparing(TimeBandRule::effectiveFrom)
                        .reversed()
                        .thenComparing(rule -> rule.multiplier() == null
                                ? BigDecimal.valueOf(Long.MAX_VALUE)
                                : rule.multiplier()))
                .toList();
        if (hits.isEmpty()) {
            return basePrices;
        }
        TimeBandRule hit = hits.get(0);
        if ("absolute".equals(hit.pricingMode())) {
            return new DimensionPrices(
                    hit.inputPerKtok(), hit.outputPerKtok(), hit.cacheReadPerKtok(), hit.cacheWritePerKtok());
        }
        return basePrices.multiply(hit.multiplier());
    }

    private static boolean matchesRule(Instant t, String modelId, int rateVersion, TimeBandRule rule) {
        if (!rule.modelId().equals(modelId) || rule.rateVersion() != rateVersion) {
            return false;
        }
        if (!"active".equals(rule.status())) {
            return false;
        }
        if (t.isBefore(rule.effectiveFrom())) {
            return false;
        }
        if (rule.effectiveTo() != null && !t.isBefore(rule.effectiveTo())) {
            return false;
        }
        Set<Integer> weekdays = rule.weekdays() == null ? Set.of() : Set.copyOf(rule.weekdays());
        if (!weekdays.isEmpty() && !weekdays.contains(t.atZone(ZoneOffset.UTC).get(ChronoField.DAY_OF_WEEK))) {
            return false;
        }
        return matchesBand(LocalTime.ofInstant(t, ZoneOffset.UTC), rule);
    }

    /** [band_start, band_end) 判定；band_start > band_end 为跨零点环绕区间，起点等于终点视为全天。 */
    public static boolean matchesBand(LocalTime time, TimeBandRule rule) {
        LocalTime start = rule.bandStart();
        LocalTime end = rule.bandEnd();
        if (start.equals(end)) {
            return true;
        }
        if (start.isBefore(end)) {
            return !time.isBefore(start) && time.isBefore(end);
        }
        return !time.isBefore(start) || time.isBefore(end);
    }
}
