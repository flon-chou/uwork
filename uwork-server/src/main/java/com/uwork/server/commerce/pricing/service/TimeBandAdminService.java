package com.uwork.server.commerce.pricing.service;

import com.uwork.server.commerce.pricing.model.PriceDO;
import com.uwork.server.commerce.pricing.dao.PriceRepository;
import com.uwork.server.common.AuditPort;
import com.uwork.server.commerce.pricing.model.PriceBandDO;
import com.uwork.server.common.ShortId;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalTime;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.stereotype.Service;

/** 分时带发布（US-PLT-08 后端半边）：二选一模式校验＋同模型同版本时段带重叠服务端拦截（含跨零点展平）。 */
@Service
public class TimeBandAdminService {

    private final PriceRepository prices;
    private final AuditPort audit;

    public TimeBandAdminService(PriceRepository prices, AuditPort audit) {
        this.prices = prices;
        this.audit = audit;
    }

    public PriceBandDO publish(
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
            Integer rateVersion,
            Instant effectiveFrom,
            Instant effectiveTo) {
        if (modelId == null || modelId.isBlank()) {
            throw new IllegalArgumentException("model_id 必须是非空字符串");
        }
        if (bandStart == null || bandEnd == null || bandStart.equals(bandEnd)) {
            throw new IllegalArgumentException("band_start/band_end 必填且不得相等（相等无法表达区间）");
        }
        if (weekdays != null) {
            for (Integer day : weekdays) {
                if (day == null || day < 1 || day > 7) {
                    throw new IllegalArgumentException("weekdays 元素必须在 [1,7]（ISO 星期）");
                }
            }
        }
        if (pricingMode == null || !Set.of("multiplier", "absolute").contains(pricingMode)) {
            throw new IllegalArgumentException("pricing_mode 仅允许 multiplier/absolute");
        }
        if ("multiplier".equals(pricingMode)) {
            if (multiplier == null || multiplier.signum() <= 0) {
                throw new IllegalArgumentException("multiplier 模式必须提供大于 0 的 multiplier");
            }
            if (inputPerKtok != null || outputPerKtok != null || cacheReadPerKtok != null || cacheWritePerKtok != null) {
                throw new IllegalArgumentException("multiplier 模式不得携带绝对单价（二选一）");
            }
        } else {
            if (multiplier != null) {
                throw new IllegalArgumentException("absolute 模式不得携带 multiplier（二选一）");
            }
            if (inputPerKtok == null || outputPerKtok == null) {
                throw new IllegalArgumentException("absolute 模式必须提供输入/输出单价");
            }
            requireNonNegative(inputPerKtok);
            requireNonNegative(outputPerKtok);
            requireNonNegative(cacheReadPerKtok);
            requireNonNegative(cacheWritePerKtok);
        }
        if (effectiveFrom == null) {
            throw new IllegalArgumentException("effective_from 必填");
        }
        int version = resolveRateVersion(modelId, rateVersion, effectiveFrom);

        List<PriceBandDO> candidates = prices.listBandsOverlappingWindow(modelId, version, effectiveFrom, effectiveTo);
        for (PriceBandDO existing : candidates) {
            if (timeOverlaps(bandStart, bandEnd, existing.bandStart(), existing.bandEnd())
                    && weekdayOverlaps(weekdays, existing.weekdays())) {
                throw new IllegalArgumentException(
                        "同模型同版本时段带重叠（REQ-BILLING-11）：与 " + existing.id() + " ["
                                + existing.bandStart() + "," + existing.bandEnd() + ") 相交");
            }
        }

        PriceBandDO row = new PriceBandDO(
                ShortId.next(),
                modelId,
                bandStart,
                bandEnd,
                weekdays == null ? List.of() : weekdays,
                pricingMode,
                multiplier,
                inputPerKtok,
                outputPerKtok,
                cacheReadPerKtok,
                cacheWritePerKtok,
                version,
                effectiveFrom,
                effectiveTo,
                "active");
        prices.insertBand(row);
        audit.write(
                "admin.time-band.published",
                "model_time_band",
                row.id(),
                null,
                Map.of(
                        "model_id", modelId,
                        "rate_version", version,
                        "band", bandStart + "-" + bandEnd));
        return row;
    }

    private int resolveRateVersion(String modelId, Integer rateVersion, Instant effectiveFrom) {
        int effectiveVersion = prices
                .findEffective(modelId, effectiveFrom)
                .map(PriceDO::rateVersion)
                .orElseThrow(
                        () -> new IllegalArgumentException("模型在分时价生效时刻无价格版本：" + modelId));
        if (rateVersion != null && rateVersion != effectiveVersion) {
            throw new IllegalArgumentException(
                    "rate_version 与分时价生效时刻的价格版本不一致：" + modelId);
        }
        return effectiveVersion;
    }

    /** 时间区间相交（跨零点展平比较：[s,e) 展为 [s,24)∪[0,e)）。 */
    static boolean timeOverlaps(LocalTime startA, LocalTime endA, LocalTime startB, LocalTime endB) {
        return intervals(normalize(startA, endA), normalize(startB, endB));
    }

    private static List<long[]> normalize(LocalTime start, LocalTime end) {
        long s = start.toSecondOfDay() / 60; // 分钟
        long e = end.toSecondOfDay() / 60;
        if (s < e) {
            return List.of(new long[] {s, e});
        }
        // 跨零点：[s,1440) 与 [0,e)
        return List.of(new long[] {s, 1440}, new long[] {0, e});
    }

    private static boolean intervals(List<long[]> a, List<long[]> b) {
        for (long[] x : a) {
            for (long[] y : b) {
                if (x[0] < y[1] && y[0] < x[1]) {
                    return true;
                }
            }
        }
        return false;
    }

    /** 星期集合相交（空集＝每天）。 */
    static boolean weekdayOverlaps(List<Integer> a, List<Integer> b) {
        Set<Integer> daysA = a == null || a.isEmpty() ? Set.of(1, 2, 3, 4, 5, 6, 7) : Set.copyOf(a);
        Set<Integer> daysB = b == null || b.isEmpty() ? Set.of(1, 2, 3, 4, 5, 6, 7) : Set.copyOf(b);
        return !java.util.Collections.disjoint(daysA, daysB);
    }

    private static void requireNonNegative(BigDecimal value) {
        if (value != null && value.signum() < 0) {
            throw new IllegalArgumentException("absolute 单价必须是非负数");
        }
    }
}
