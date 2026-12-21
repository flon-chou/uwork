package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.uwork.server.commerce.pricing.dao.PriceModelRepository;
import com.uwork.server.commerce.pricing.model.ModelPriceVersionDO;
import com.uwork.server.commerce.pricing.model.PriceDimensionState;
import com.uwork.server.commerce.pricing.model.ProviderPriceTierDO;
import com.uwork.server.commerce.pricing.model.ProviderPriceTimeBandDO;
import com.uwork.server.commerce.pricing.model.ProviderPriceVersionDO;
import com.uwork.server.commerce.pricing.service.PriceModelCalculator;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalTime;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;

/** 新价格四表读写（V23 独立新表）：三态回放、阶梯/时段、系数必填与改系数新版本、立即/指定时间生效；不触碰旧价格表。 */
@Tag("it")
@SpringBootTest
class PriceModelStorageIT extends ItBase {

    @Autowired PriceModelRepository repository;
    @Autowired JdbcTemplate jdbc;

    @BeforeEach
    void clean() {
        jdbc.update("DELETE FROM business_provider_price_version");
        jdbc.update("DELETE FROM business_provider_price_tier");
        jdbc.update("DELETE FROM business_provider_price_time_band");
        jdbc.update("DELETE FROM business_model_price_version");
    }

    /** 显式测试输入，仅用于验证公式，不是平台兑换比例。 */
    private static BigDecimal ratioInput() {
        return new BigDecimal("7");
    }

    private ProviderPriceVersionDO provider(String id, int version) {
        return new ProviderPriceVersionDO(id, "dashscope/demo", version, "USD", "per 1M tokens",
                PriceDimensionState.PRICED, new BigDecimal("3"),
                PriceDimensionState.MISSING, null,
                PriceDimensionState.DECLARED_FREE, null,
                PriceDimensionState.PRICED, new BigDecimal("6"), new BigDecimal("9"));
    }

    private ModelPriceVersionDO modelPrice(int version, String coefficient, Instant from, Instant to) {
        ProviderPriceVersionDO provider = provider("prov-1", 1);
        var platform = PriceModelCalculator.derivePlatformPrices(provider, ratioInput(), new BigDecimal(coefficient));
        return new ModelPriceVersionDO("mp-" + version, "dashscope/demo", version, new BigDecimal(coefficient),
                ratioInput(), platform.inputUncached(), platform.cacheRead(), platform.cacheWrite(),
                platform.output(), platform.thinkingOutput(), new BigDecimal("0.1"), from, to);
    }

    @Test
    void providerVersionTiersBandsRoundTripWithTriState() {
        ProviderPriceVersionDO provider = provider("prov-1", 1);
        repository.insertProviderPrice(provider);
        repository.insertTier(new ProviderPriceTierDO("tier-1", "dashscope/demo", 1, 1000,
                new BigDecimal("2"), BigDecimal.ONE, BigDecimal.ONE, new BigDecimal("4")));
        repository.insertTimeBand(new ProviderPriceTimeBandDO("band-1", "dashscope/demo", 1, "空闲",
                LocalTime.of(22, 0), LocalTime.of(6, 0), List.of(1, 2, 3, 4, 5),
                new BigDecimal("1.5"), BigDecimal.ONE, BigDecimal.ONE, new BigDecimal("3")));

        ProviderPriceVersionDO read = repository.findProviderPrice("dashscope/demo", 1).orElseThrow();
        assertThat(read.id()).isEqualTo("prov-1");
        assertThat(read.modelId()).isEqualTo("dashscope/demo");
        assertThat(read.rateVersion()).isEqualTo(1);
        assertThat(read.inputUncachedPrice()).isEqualByComparingTo("3");
        assertThat(read.outputPrice()).isEqualByComparingTo("6");
        assertThat(read.inputUncachedState()).isEqualTo(PriceDimensionState.PRICED);
        assertThat(read.cacheReadState()).isEqualTo(PriceDimensionState.MISSING);
        assertThat(read.cacheReadPrice()).isNull();
        assertThat(read.cacheWriteState()).isEqualTo(PriceDimensionState.DECLARED_FREE);
        assertThat(read.thinkingOutputPrice()).isEqualByComparingTo("9");
        assertThat(read.currency()).isEqualTo("USD");
        assertThat(read.priceUnit()).isEqualTo("per 1M tokens");
        assertThat(repository.findTiers("dashscope/demo", 1)).hasSize(1);
        ProviderPriceTimeBandDO band = repository.findTimeBands("dashscope/demo", 1).getFirst();
        assertThat(band.bandStart()).isEqualTo(LocalTime.of(22, 0));
        assertThat(band.bandEnd()).isEqualTo(LocalTime.of(6, 0));
        assertThat(band.weekdays()).containsExactly(1, 2, 3, 4, 5);
    }

    @Test
    void coefficientIsRequiredAndChangingItCreatesNewVersionWithImmediateOrScheduledEffect() {
        repository.insertProviderPrice(provider("prov-1", 1));
        Instant now = Instant.now().minusSeconds(60);
        Instant future = Instant.now().plusSeconds(3600);
        // 版本 1：当前立即生效
        repository.insertModelPrice(modelPrice(1, "2", now.minusSeconds(3600), null));
        // 必填：系数/兑换比例缺失拒绝落库
        assertThatThrownBy(() -> repository.insertModelPrice(modelPrice(2, "0", future, null)))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> repository.insertModelPrice(new ModelPriceVersionDO("x", "dashscope/demo", 2,
                null, ratioInput(), null, null, null, null, null, BigDecimal.ZERO, future, null)))
                .isInstanceOf(IllegalArgumentException.class);
        assertThat(repository.nextSharedRateVersion("dashscope/demo")).isEqualTo(2);

        // 改系数：封口旧开放版本并生成新版本（指定时间生效）
        repository.closeOpenModelVersions("dashscope/demo", future);
        repository.insertModelPrice(modelPrice(2, "3", future, null));

        ModelPriceVersionDO effectiveNow = repository.findEffectiveModelPrice("dashscope/demo", Instant.now()).orElseThrow();
        assertThat(effectiveNow.rateVersion()).isEqualTo(1);
        assertThat(effectiveNow.coefficient()).isEqualByComparingTo("2");
        assertThat(effectiveNow.effectiveTo()).isEqualTo(future);
        ModelPriceVersionDO effectiveFuture = repository.findEffectiveModelPrice("dashscope/demo", future.plusSeconds(1)).orElseThrow();
        assertThat(effectiveFuture.rateVersion()).isEqualTo(2);
        assertThat(effectiveFuture.coefficient()).isEqualByComparingTo("3");
        // 平台价按新系数重算并随版本固化；missing 维度保持 null、declared_free 为 0
        assertThat(effectiveNow.inputUncachedCreditsPerKtok()).isEqualByComparingTo("0.042000"); // 3/1000*7*2
        assertThat(effectiveNow.cacheReadCreditsPerKtok()).isNull();
        assertThat(effectiveNow.cacheWriteCreditsPerKtok()).isEqualByComparingTo("0");
        assertThat(effectiveNow.outputCreditsPerKtok()).isEqualByComparingTo("0.084000");
        assertThat(effectiveNow.thinkingOutputCreditsPerKtok()).isEqualByComparingTo("0.126000");
        assertThat(effectiveFuture.inputUncachedCreditsPerKtok()).isEqualByComparingTo("0.063000"); // 3/1000*7*3
        assertThat(repository.listUpcomingModelPrices(Instant.now(), future.plusSeconds(1)))
                .extracting(ModelPriceVersionDO::rateVersion).containsExactly(2);
        // 旧版本历史记录不被改写（仅封口生效区间）
        assertThat(repository.findModelPrice("dashscope/demo", 1).orElseThrow().coefficient())
                .isEqualByComparingTo("2");
        assertThat(repository.findModelPrice("dashscope/demo", 1).orElseThrow().inputUncachedCreditsPerKtok())
                .isEqualByComparingTo("0.042000");
    }

    @Test
    void repositoryNeverTouchesRetiredPriceTables() {
        repository.insertProviderPrice(provider("prov-1", 1));
        repository.insertModelPrice(modelPrice(1, "2", Instant.now().minusSeconds(60), null));
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM business_provider_price_version", Integer.class)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()"
                + " AND table_name IN ('business_provider_price','business_model_price','business_model_time_band',"
                + "'business_discount_rule','business_exchange_rate')", Integer.class)).isZero();
    }
}
