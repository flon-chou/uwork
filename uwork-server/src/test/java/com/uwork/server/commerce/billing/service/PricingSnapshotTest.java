package com.uwork.server.commerce.billing.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.uwork.server.commerce.pricing.dto.DimensionPrices;
import com.uwork.server.commerce.pricing.model.PriceDimensionState;
import com.uwork.server.commerce.pricing.model.ProviderPriceTierDO;
import com.uwork.server.commerce.pricing.model.ProviderPriceTimeBandDO;
import com.uwork.server.commerce.pricing.model.ProviderPriceVersionDO;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalTime;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** 冻结价格快照（新三层价格结构）：系数/原价版本/阶梯/忙闲时段/思考模式输出价的序列化、解析与单次解析计价。 */
class PricingSnapshotTest {

    private static ProviderPriceVersionDO provider(PriceDimensionState inputState, BigDecimal inputPrice) {
        return new ProviderPriceVersionDO("pp-1", "m1", 1, "USD", "每百万tokens",
                inputState, inputPrice,
                PriceDimensionState.PRICED, new BigDecimal("0.5"),
                PriceDimensionState.PRICED, new BigDecimal("2"),
                PriceDimensionState.PRICED, new BigDecimal("4"),
                new BigDecimal("9"));
    }

    private static PricingSnapshot.ModelPriceSet priceSet(ProviderPriceVersionDO provider) {
        return new PricingSnapshot.ModelPriceSet(
                "m1", 1, new BigDecimal("2"), new BigDecimal("5"),
                new DimensionPrices(new BigDecimal("10"), new BigDecimal("40"),
                        new BigDecimal("5"), new BigDecimal("20")),
                new BigDecimal("90"), new BigDecimal("0.1"),
                provider,
                List.of(new ProviderPriceTierDO("t1", "m1", 1, 1000,
                        new BigDecimal("0.5"), new BigDecimal("0.25"), new BigDecimal("1"), new BigDecimal("2"))),
                List.of(new ProviderPriceTimeBandDO("b1", "m1", 1, "idle",
                        LocalTime.of(22, 0), LocalTime.of(6, 0), List.of(),
                        new BigDecimal("0.1"), new BigDecimal("0.05"), new BigDecimal("0.2"),
                        new BigDecimal("0.4"))),
                provider);
    }

    @Test
    void roundTripFreezesCoefficientProviderVersionTiersBandsAndThinkingPrice() {
        ProviderPriceVersionDO provider = provider(PriceDimensionState.PRICED, BigDecimal.ONE);
        PricingSnapshot.ModelPriceSet original = priceSet(provider);
        String json = PricingSnapshot.toJson(Map.of("m1", original));

        PricingSnapshot parsed = PricingSnapshot.fromJson(json);
        PricingSnapshot.ModelPriceSet set = parsed.model("m1");
        assertThat(set.rateVersion()).isEqualTo(1);
        assertThat(set.coefficient()).isEqualByComparingTo("2");
        assertThat(set.exchangeRatio()).isEqualByComparingTo("5");
        assertThat(set.prices().inputPerMtok()).isEqualByComparingTo("10");
        assertThat(set.thinkingOutputCreditsPerMtok()).isEqualByComparingTo("90");
        assertThat(set.minChargeCredits()).isEqualByComparingTo("0.1");
        assertThat(set.providerPrice().currency()).isEqualTo("USD");
        assertThat(set.providerPrice().thinkingOutputPrice()).isEqualByComparingTo("9");
        assertThat(set.tiers()).hasSize(1);
        assertThat(set.timeBands()).hasSize(1);
        assertThat(set.providerCost()).isNotNull();

        Instant noon = Instant.parse("2026-11-20T12:00:00Z");
        DimensionPrices base = set.resolvePrices(noon, 5000, false);
        assertThat(base.inputPerMtok()).isEqualByComparingTo("10");
        assertThat(base.outputPerMtok()).isEqualByComparingTo("40");
        assertThat(base.cacheReadPerMtok()).isEqualByComparingTo("5");
        assertThat(base.cacheWritePerMtok()).isEqualByComparingTo("20");

        // 阶梯命中（输入 800 ≤ 1000）：0.5/1/2/0.25 × 5 × 2（积分/百万 token）
        DimensionPrices tier = set.resolvePrices(noon, 800, false);
        assertThat(tier.inputPerMtok()).isEqualByComparingTo("5");
        assertThat(tier.outputPerMtok()).isEqualByComparingTo("20");
        assertThat(tier.cacheReadPerMtok()).isEqualByComparingTo("2.5");
        assertThat(tier.cacheWritePerMtok()).isEqualByComparingTo("10");

        // 跨零点忙闲时段按北京时间命中：UTC 15:00 = 北京时间 23:00
        DimensionPrices band = set.resolvePrices(Instant.parse("2026-11-20T15:00:00Z"), 5000, false);
        assertThat(band.inputPerMtok()).isEqualByComparingTo("1");
        assertThat(band.outputPerMtok()).isEqualByComparingTo("4");
        assertThat(band.cacheReadPerMtok()).isEqualByComparingTo("0.5");
        assertThat(band.cacheWritePerMtok()).isEqualByComparingTo("2");

        // 思考模式输出价：本轮输出思考过程 → 全部输出按模式价 9 × 5 × 2 = 90（积分/百万 token）
        DimensionPrices thinking = set.resolvePrices(noon, 5000, true);
        assertThat(thinking.outputPerMtok()).isEqualByComparingTo("90");

        // 逐尝试上游成本（原币）：1,000,000 输入 × 1 ÷ 1e6 = 1 USD
        assertThat(set.providerCostAmount(1_000_000, 0, 0, 0, true, noon, false))
                .isEqualByComparingTo("1");
        assertThat(set.providerCurrency()).isEqualTo("USD");
    }

    @Test
    void providerCostDoesNotDoubleCountCacheReadUnderCacheInPrompt() {
        ProviderPriceVersionDO provider = provider(PriceDimensionState.PRICED, BigDecimal.ONE);
        PricingSnapshot.ModelPriceSet set = priceSet(provider);
        Instant noon = Instant.parse("2026-11-20T12:00:00Z");
        // OpenAI 缓存口径：inputTokens 5000 含缓存读 2000 → 未命中输入 3000；
        // 成本 = 3000×1 + 1000×4 + 2000×0.5 = 8000 / 1e6 = 0.008（修复前误按 5000 计输入 → 0.01）
        assertThat(set.providerCostAmount(5000, 1000, 2000, 0, true, noon, false))
                .isEqualByComparingTo("0.008");
        // Anthropic 形态 input 不含缓存读：5000×1 + 1000×4 + 2000×0.5 = 0.010
        assertThat(set.providerCostAmount(5000, 1000, 2000, 0, false, noon, false))
                .isEqualByComparingTo("0.010");
    }

    @Test
    void missingDimensionInSnapshotIsRejectedInsteadOfTreatedAsFree() {
        ProviderPriceVersionDO incomplete = provider(PriceDimensionState.MISSING, null);
        String json = PricingSnapshot.toJson(Map.of("m1", priceSet(incomplete)));
        assertThatThrownBy(() -> PricingSnapshot.fromJson(json))
                .isInstanceOf(ApiException.class)
                .hasMessageContaining("未补齐");
    }

    @Test
    void oldKtokSnapshotIsRejectedWithGatewayParamRejected() {
        String legacy = "{\"models\":{\"m1\":{\"rate_version\":1,\"coefficient\":\"2\","
                + "\"exchange_ratio\":\"5\",\"input_uncached_credits_per_ktok\":\"1.7\","
                + "\"output_credits_per_ktok\":\"5.1\",\"cache_read_credits_per_ktok\":\"0.17\","
                + "\"cache_write_credits_per_ktok\":\"2.0\",\"thinking_output_credits_per_ktok\":null,"
                + "\"min_charge_credits\":\"0.1\",\"provider_price\":{\"id\":\"pp-1\",\"rate_version\":1,"
                + "\"currency\":\"USD\",\"price_unit\":\"每百万tokens\",\"input_uncached_state\":\"priced\","
                + "\"input_uncached_price\":\"1.7\",\"cache_read_state\":\"priced\",\"cache_read_price\":\"0.17\","
                + "\"cache_write_state\":\"priced\",\"cache_write_price\":\"2.0\",\"output_state\":\"priced\","
                + "\"output_price\":\"5.1\",\"thinking_output_price\":null},\"tiers\":[],\"time_bands\":[]}}}";
        assertThatThrownBy(() -> PricingSnapshot.fromJson(legacy))
                .isInstanceOfSatisfying(ApiException.class, e -> {
                    assertThat(e.code()).isEqualTo(ApiError.GATEWAY_PARAM_REJECTED);
                    assertThat(e.getMessage()).contains("旧格式价格快照");
                });
    }

    @Test
    void oldFlatSnapshotIsRejected() {
        String legacy = "{\"models\":{\"m1\":{\"rate_version\":1,\"cache_in_prompt_tokens\":false,"
                + "\"input_credits_per_ktok\":\"1.7\",\"output_credits_per_ktok\":\"5.1\","
                + "\"cache_read_credits_per_ktok\":\"0.17\",\"cache_write_credits_per_ktok\":\"2.0\","
                + "\"min_charge_credits\":\"0.1\",\"bands\":[]}}}";
        assertThatThrownBy(() -> PricingSnapshot.fromJson(legacy))
                .isInstanceOf(ApiException.class);
    }
}
