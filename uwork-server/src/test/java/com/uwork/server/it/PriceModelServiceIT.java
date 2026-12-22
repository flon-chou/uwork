package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.uwork.server.commerce.pricing.dao.ExchangeRatioRepository;
import com.uwork.server.commerce.pricing.dao.PriceModelRepository;
import com.uwork.server.commerce.pricing.dto.ProviderPriceInput;
import com.uwork.server.commerce.pricing.dto.ProviderPriceInput.DimensionInput;
import com.uwork.server.commerce.pricing.dto.ProviderPriceInput.TimeBandInput;
import com.uwork.server.commerce.pricing.dto.ProviderPriceInput.TierInput;
import com.uwork.server.commerce.pricing.model.ModelPriceVersionDO;
import com.uwork.server.commerce.pricing.model.PriceDimensionState;
import com.uwork.server.commerce.pricing.model.ProviderPriceVersionDO;
import com.uwork.server.commerce.pricing.service.ModelPriceAdminService;
import com.uwork.server.commerce.pricing.service.PriceModelQueryService;
import com.uwork.server.commerce.pricing.service.ProviderPriceAdminService;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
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

/** 新表价格服务层与版本发布：三态/0 语义、系数必填、改原价或改系数生成新版本、封口回放与 upcoming。 */
@Tag("it")
@SpringBootTest
class PriceModelServiceIT extends ItBase {

    private static final String MODEL = "dashscope/demo";

    @Autowired ProviderPriceAdminService providerAdmin;
    @Autowired ModelPriceAdminService modelAdmin;
    @Autowired PriceModelQueryService queries;
    @Autowired PriceModelRepository repository;
    @Autowired ExchangeRatioRepository exchangeRatios;
    @Autowired JdbcTemplate jdbc;

    @BeforeEach
    void clean() {
        jdbc.update("DELETE FROM business_provider_price_version");
        jdbc.update("DELETE FROM business_provider_price_tier");
        jdbc.update("DELETE FROM business_provider_price_time_band");
        jdbc.update("DELETE FROM business_model_price_version");
        jdbc.update("DELETE FROM system_exchange_ratio");
    }

    /** 显式测试输入（仅用于验证公式，不是平台默认值）。 */
    private void setRatio(String value) {
        exchangeRatios.insert(1, new BigDecimal(value), "it");
    }

    private static DimensionInput priced(String price) {
        return new DimensionInput(PriceDimensionState.PRICED, new BigDecimal(price));
    }

    private ProviderPriceInput providerInput(String outputPrice) {
        return new ProviderPriceInput("USD", "per 1M tokens",
                priced("0"), new DimensionInput(PriceDimensionState.MISSING, null),
                new DimensionInput(PriceDimensionState.DECLARED_FREE, null), priced(outputPrice),
                new BigDecimal("9"),
                List.of(new TierInput(1000, new BigDecimal("2"), BigDecimal.ONE, BigDecimal.ONE, new BigDecimal("4"))),
                List.of(new TimeBandInput("idle", LocalTime.of(22, 0), LocalTime.of(6, 0), List.of(1, 2, 3, 4, 5),
                        new BigDecimal("1.5"), BigDecimal.ONE, BigDecimal.ONE, new BigDecimal("3"))));
    }

    @Test
    void publishVersionsImmediateAndScheduledWithSealingReplayAndUpcoming() {
        Instant now = Instant.now();
        setRatio("7");
        ProviderPriceVersionDO providerV1 = providerAdmin.publish(MODEL, providerInput("6"));
        assertThat(providerV1.rateVersion()).isEqualTo(1);
        assertThat(providerV1.currency()).isEqualTo("USD");
        assertThat(providerV1.priceUnit()).isEqualTo("per 1M tokens");
        assertThat(providerV1.inputUncachedState()).isEqualTo(PriceDimensionState.PRICED);
        assertThat(providerV1.inputUncachedPrice()).isEqualByComparingTo("0");
        assertThat(providerV1.cacheReadState()).isEqualTo(PriceDimensionState.MISSING);
        assertThat(providerV1.cacheWriteState()).isEqualTo(PriceDimensionState.DECLARED_FREE);
        assertThat(repository.findTiers(MODEL, 1)).hasSize(1);
        assertThat(repository.findTimeBands(MODEL, 1)).hasSize(1);

        // 系数必填、无缺省值：null/0 均拒绝；发行新版本必须指定生效时间与已有原价
        assertThatThrownBy(() -> modelAdmin.publish(MODEL, null, BigDecimal.ZERO, now))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> modelAdmin.publish(MODEL, BigDecimal.ZERO, BigDecimal.ZERO, now))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> modelAdmin.publish(MODEL, new BigDecimal("2"), BigDecimal.ZERO, null))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> modelAdmin.publish("unknown/model", new BigDecimal("2"),
                BigDecimal.ZERO, now)).isInstanceOf(IllegalArgumentException.class);

        // 版本 1：立即生效；平台价由原价 ÷ 1000 × 当前平台比例 × 系数推导（missing 保持空、declared_free 为 0）
        ModelPriceVersionDO v1 = modelAdmin.publish(MODEL, new BigDecimal("2"),
                new BigDecimal("0.1"), now.minusSeconds(60));
        assertThat(v1.rateVersion()).isEqualTo(1);
        assertThat(v1.inputUncachedCreditsPerKtok()).isEqualByComparingTo("0");
        assertThat(v1.cacheReadCreditsPerKtok()).isNull();
        assertThat(v1.cacheWriteCreditsPerKtok()).isEqualByComparingTo("0");
        assertThat(v1.outputCreditsPerKtok()).isEqualByComparingTo("0.084000"); // 6/1000*7*2
        assertThat(v1.thinkingOutputCreditsPerKtok()).isEqualByComparingTo("0.126000"); // 9/1000*7*2

        // 改系数：生成新版本（原价版本/阶梯/时段复制到新共享版本），指定时间生效；旧版本封口
        Instant scheduled = now.plusSeconds(3600);
        ModelPriceVersionDO v2 = modelAdmin.publish(MODEL, new BigDecimal("3"),
                new BigDecimal("0.2"), scheduled);
        assertThat(v2.rateVersion()).isEqualTo(2);
        assertThat(v2.coefficient()).isEqualByComparingTo("3");
        assertThat(repository.findProviderPrice(MODEL, 2)).isPresent();
        assertThat(repository.findTiers(MODEL, 2)).hasSize(1);
        assertThat(repository.findTimeBands(MODEL, 2)).hasSize(1);
        assertThat(v2.outputCreditsPerKtok()).isEqualByComparingTo("0.126000"); // 6/1000*7*3

        // 封口与回放：当前仍 v1；指定时间后 v2；v1 历史记录不被改写
        assertThat(queries.effectiveAt(MODEL, now).orElseThrow().platformPrice().rateVersion()).isEqualTo(1);
        assertThat(repository.findModelPrice(MODEL, 1).orElseThrow().effectiveTo()).isEqualTo(scheduled);
        var afterSchedule = queries.effectiveAt(MODEL, scheduled.plusSeconds(1)).orElseThrow();
        assertThat(afterSchedule.platformPrice().rateVersion()).isEqualTo(2);
        assertThat(afterSchedule.providerPrice().rateVersion()).isEqualTo(2);
        assertThat(afterSchedule.tiers()).hasSize(1);
        assertThat(afterSchedule.timeBands()).hasSize(1);
        assertThat(repository.findModelPrice(MODEL, 1).orElseThrow().outputCreditsPerKtok())
                .isEqualByComparingTo("0.084000");
        // upcoming 查询
        assertThat(queries.upcoming(MODEL, now, scheduled.plusSeconds(1)))
                .extracting(ModelPriceVersionDO::rateVersion).containsExactly(2);

        // 改原价：新原价版本（v3）发布后生成新平台价版本并即时生效，v2 在生效前被新版本封口
        Instant later = scheduled.plusSeconds(3600);
        ProviderPriceVersionDO providerV2 = providerAdmin.publish(MODEL, providerInput("10"));
        assertThat(providerV2.rateVersion()).isEqualTo(3);
        ModelPriceVersionDO v3 = modelAdmin.publish(MODEL, new BigDecimal("3"),
                new BigDecimal("0.2"), later);
        assertThat(v3.rateVersion()).isEqualTo(3);
        assertThat(v3.outputCreditsPerKtok()).isEqualByComparingTo("0.210000"); // 10/1000*7*3
        assertThat(queries.effectiveAt(MODEL, scheduled.plusSeconds(1)).orElseThrow().platformPrice().rateVersion())
                .isEqualTo(2);
        assertThat(queries.effectiveAt(MODEL, later.plusSeconds(1)).orElseThrow().platformPrice().rateVersion())
                .isEqualTo(3);
        assertThat(queries.providerPriceAt(MODEL, later.plusSeconds(1)).orElseThrow().outputPrice())
                .isEqualByComparingTo("10");
        assertThat(repository.findModelPrice(MODEL, 2).orElseThrow().effectiveTo()).isEqualTo(later);
    }

    @Test
    void publishRejectsEffectiveTimeNotStrictlyAfterLatestVersion() {
        Instant now = Instant.now();
        setRatio("7");
        providerAdmin.publish(MODEL, providerInput("6"));
        modelAdmin.publish(MODEL, new BigDecimal("2"), BigDecimal.ZERO, now.minusSeconds(60));
        Instant scheduled = now.plusSeconds(3600);
        modelAdmin.publish(MODEL, new BigDecimal("3"), BigDecimal.ZERO, scheduled);

        // 新建平台价版本生效时间必须严格晚于现有最新版本，乱序（更早或相同）拒绝
        assertThatThrownBy(() -> modelAdmin.publish(MODEL, new BigDecimal("4"),
                BigDecimal.ZERO, scheduled.minusSeconds(600)))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("严格晚于");
        assertThatThrownBy(() -> modelAdmin.publish(MODEL, new BigDecimal("4"),
                BigDecimal.ZERO, scheduled))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("严格晚于");
        // 无被覆盖的乱序版本写入，预告仅现有 v2
        assertThat(queries.upcoming(MODEL, now, scheduled.plusSeconds(60)))
                .extracting(ModelPriceVersionDO::rateVersion).containsExactly(2);
    }

    @Test
    void publishRequiresPlatformExchangeRatioAndFreezesItIntoVersion() {
        Instant now = Instant.now();
        providerAdmin.publish(MODEL, providerInput("6"));
        assertThatThrownBy(() -> modelAdmin.publish(MODEL, new BigDecimal("2"), BigDecimal.ZERO,
                now.minusSeconds(60)))
                .isInstanceOfSatisfying(ApiException.class,
                        e -> assertThat(e.code()).isEqualTo(ApiError.EXCHANGE_RATIO_UNSET));
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_model_price_version", Integer.class)).isZero();

        setRatio("7");
        ModelPriceVersionDO published = modelAdmin.publish(MODEL, new BigDecimal("2"), BigDecimal.ZERO,
                now.minusSeconds(60));
        assertThat(published.exchangeRatio()).isEqualByComparingTo("7");
        assertThat(published.outputCreditsPerKtok()).isEqualByComparingTo("0.084000"); // 6/1000*7*2
    }

    @Test
    void serviceNeverWritesRetiredPriceTables() {
        setRatio("7");
        providerAdmin.publish(MODEL, providerInput("6"));
        modelAdmin.publish(MODEL, new BigDecimal("2"), BigDecimal.ZERO, Instant.now().minusSeconds(60));
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM business_model_price_version", Integer.class)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM business_provider_price_version", Integer.class)).isEqualTo(1);
        // 旧价格表与死表已由 V24 退役（DROP TABLE），运行路径不再存在旧表
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()"
                + " AND table_name IN ('business_provider_price','business_model_price','business_model_time_band',"
                + "'business_discount_rule','business_exchange_rate')", Integer.class)).isZero();
    }
}
