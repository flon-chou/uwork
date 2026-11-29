package com.uwork.server.commerce.pricing.service;

import com.uwork.server.commerce.pricing.dao.PriceRepository;
import com.uwork.server.platform.audit.OperatorAuditWriter;
import com.uwork.server.commerce.pricing.dao.PriceRepository.BandRow;
import com.uwork.server.commerce.pricing.dao.PriceRepository.PriceRow;
import com.uwork.server.commerce.pricing.dto.DimensionPrices;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.ShortId;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.stereotype.Service;

/** 单价/供应商价/计费项发布与当前价解析（US-PLT-07 后端半边；版本化发布不可变，发布即新 rate_version）。 */
@Service
public class PriceAdminService {

    private static final Set<String> MODES = Set.of("multiplier", "absolute");

    private final PriceRepository prices;
    private final OperatorAuditWriter audit;
    private final ClockHolder clock;

    public PriceAdminService(PriceRepository prices, OperatorAuditWriter audit, ClockHolder clock) {
        this.prices = prices;
        this.audit = audit;
        this.clock = clock;
    }

    public PriceRow publishModelPrice(
            String modelId,
            String provider,
            boolean cacheInPromptTokens,
            BigDecimal input,
            BigDecimal output,
            BigDecimal cacheRead,
            BigDecimal cacheWrite,
            BigDecimal minCharge,
            Instant effectiveFrom,
            Instant effectiveTo) {
        requireText(modelId, "model_id");
        requireText(provider, "provider");
        requireNonNegative(input, "input_credits_per_ktok");
        requireNonNegative(output, "output_credits_per_ktok");
        if (effectiveFrom == null) {
            throw new IllegalArgumentException("effective_from 必填");
        }
        int rateVersion = prices.nextRateVersion(modelId);
        prices.closeOpenVersions(modelId, effectiveFrom);
        PriceRow row = new PriceRow(
                ShortId.next(),
                modelId,
                provider,
                cacheInPromptTokens,
                rateVersion,
                input,
                output,
                cacheRead == null ? BigDecimal.ZERO : cacheRead,
                cacheWrite == null ? BigDecimal.ZERO : cacheWrite,
                minCharge == null ? BigDecimal.ZERO : minCharge,
                effectiveFrom,
                effectiveTo);
        prices.insertPrice(row);
        audit.write(
                "admin.price.published",
                "model_price",
                modelId,
                null,
                Map.of("model_id", modelId, "rate_version", rateVersion));
        return row;
    }

    public void publishProviderPrice(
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
        requireText(provider, "provider");
        requireText(modelId, "model_id");
        requireText(currency, "currency");
        requireNonNegative(inputPerMtok, "input_per_mtok");
        requireNonNegative(outputPerMtok, "output_per_mtok");
        if (effectiveFrom == null) {
            throw new IllegalArgumentException("effective_from 必填");
        }
        prices.insertProviderPrice(
                ShortId.next(),
                provider,
                modelId,
                currency,
                inputPerMtok,
                outputPerMtok,
                cacheReadPerMtok == null ? BigDecimal.ZERO : cacheReadPerMtok,
                cacheWritePerMtok == null ? BigDecimal.ZERO : cacheWritePerMtok,
                sourceUrl,
                effectiveFrom,
                effectiveTo);
        audit.write(
                "admin.provider-price.published",
                "provider_price",
                provider + ":" + modelId,
                null,
                Map.of("provider", provider, "model_id", modelId));
    }

    public void publishBillingItem(
            String itemKey, BigDecimal creditsPerUnit, String unit, Integer rateVersion, Instant effectiveFrom) {
        requireText(itemKey, "item_key");
        requireNonNegative(creditsPerUnit, "credits_per_unit");
        if (effectiveFrom == null) {
            throw new IllegalArgumentException("effective_from 必填");
        }
        int version = rateVersion == null ? prices.nextItemRateVersion(itemKey) : rateVersion;
        prices.insertBillingItem(
                ShortId.next(), itemKey, version, creditsPerUnit, unit == null ? "count" : unit, effectiveFrom);
        audit.write(
                "admin.billing-item.published",
                "billing_item",
                itemKey,
                null,
                Map.of("item_key", itemKey, "rate_version", version));
    }

    /** 当前时刻（或指定时刻）该模型的生效四维单价（含分时带匹配；预检按当前时段估价用，§5.6）。 */
    public DimensionPrices currentPrices(String modelId, Instant at) {
        PriceRow price = prices
                .findEffective(modelId, at)
                .orElseThrow(() -> new IllegalArgumentException("模型无生效价格：" + modelId));
        return resolveWithBands(price, at);
    }

    public DimensionPrices resolveWithBands(PriceRow price, Instant at) {
        DimensionPrices base = new DimensionPrices(
                price.inputPerKtok(),
                price.outputPerKtok(),
                price.cacheReadPerKtok(),
                price.cacheWritePerKtok());
        List<BandRow> bands = prices.listEffectiveBands(price.modelId(), price.rateVersion(), at);
        return TimeBandMatcher.resolve(at, price.modelId(), price.rateVersion(), BandRules.toRules(bands), base);
    }

    private static void requireText(String value, String field) {
        if (value == null || value.isBlank()) {
            throw new IllegalArgumentException(field + " 必须是非空字符串");
        }
    }

    private static void requireNonNegative(BigDecimal value, String field) {
        if (value == null || value.signum() < 0) {
            throw new IllegalArgumentException(field + " 必须是非负数");
        }
    }
}
