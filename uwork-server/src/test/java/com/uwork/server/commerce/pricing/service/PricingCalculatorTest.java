package com.uwork.server.commerce.pricing.service;

import com.uwork.server.commerce.pricing.service.CreditMath;
import com.uwork.server.commerce.pricing.service.PricingCalculator;
import static org.assertj.core.api.Assertions.assertThat;

import com.uwork.server.commerce.pricing.dto.DimensionPrices;
import com.uwork.server.commerce.pricing.dto.NonTokenItem;
import com.uwork.server.commerce.pricing.dto.TokenUsage;
import java.math.BigDecimal;
import java.util.List;
import org.junit.jupiter.api.Test;

/** §5.10 算例 1/2/3 数值回归与 REQ-BILLING-02 最低费累计判据（数值以软件设计 §5.10 为准，不转录公式）。 */
class PricingCalculatorTest {

    /** 算例 1：模型 A 四维单价（积分/百万 token）。 */
    private static final DimensionPrices MODEL_A = new DimensionPrices(
            new BigDecimal("1700"), new BigDecimal("5100"), new BigDecimal("170"), new BigDecimal("2000"));

    /** 算例 2：模型 C 轻量示例价（无缓存计价）。 */
    private static final DimensionPrices MODEL_C = new DimensionPrices(
            new BigDecimal("210"), new BigDecimal("840"), BigDecimal.ZERO, BigDecimal.ZERO);

    @Test
    void 算例1_缓存命中与思考计入输出的厂商归一() {
        // usage：input=50000（含缓存读 35000 与缓存写 5000）、output=8000（含思考）
        TokenUsage usage = new TokenUsage(50000L, 8000L, 35000L, 5000L);
        BigDecimal credits = PricingCalculator.rawCredits(usage, MODEL_A, List.of(), true);
        assertThat(credits.compareTo(new BigDecimal("73.75"))).isZero();

        // 归一开关对照：cache_in_prompt_tokens=false 时输入按全量计
        BigDecimal noNormalize = PricingCalculator.rawCredits(usage, MODEL_A, List.of(), false);
        assertThat(noNormalize.compareTo(new BigDecimal("141.75"))).isZero();
    }

    @Test
    void 请求输入长度统一按计费输入加缓存读加缓存写() {
        // OpenAI 形态：prompt_tokens 含缓存读与缓存写，先扣减再合并缓存读/写 → 55000-35000-5000+35000+5000=55000
        assertThat(PricingCalculator.requestInputLength(new TokenUsage(55000L, 8000L, 35000L, 5000L), true))
                .isEqualTo(55000L);
        // Anthropic 形态：input_tokens 不含缓存读/写 → 15000+35000+5000=55000，与 OpenAI 形态一致
        assertThat(PricingCalculator.requestInputLength(new TokenUsage(15000L, 8000L, 35000L, 5000L), false))
                .isEqualTo(55000L);
    }

    @Test
    void 缓存读超过输入时计费输入下限为零不产生负输入费() {
        BigDecimal thousand = BigDecimal.valueOf(1000);
        DimensionPrices one = new DimensionPrices(thousand, thousand, thousand, thousand);
        // OpenAI 形态 input=100 < cacheRead=200：计费输入 max(0,100-200)=0，仅缓存读 200×1000/1000000=0.2
        BigDecimal raw = PricingCalculator.rawCredits(new TokenUsage(100L, 0L, 200L, 0L), one, List.of(), true);
        assertThat(raw).isEqualByComparingTo("0.2");
        assertThat(PricingCalculator.requestInputLength(new TokenUsage(100L, 0L, 200L, 0L), true))
                .isEqualTo(200L);
    }

    @Test
    void 算例2_工具循环两次调用与非token项合并一个结算批次() {
        TokenUsage call1 = new TokenUsage(12000L, 600L, null, null);
        TokenUsage call2 = new TokenUsage(13000L, 900L, null, null);
        BigDecimal raw1 = PricingCalculator.rawCredits(call1, MODEL_C, List.of(), false);
        BigDecimal raw2 = PricingCalculator.rawCredits(
                call2, MODEL_C, List.of(new NonTokenItem("web_search", new BigDecimal("2"), 3)), false);
        assertThat(raw1.compareTo(new BigDecimal("3.024"))).isZero();
        assertThat(raw2.compareTo(new BigDecimal("9.486"))).isZero();

        BigDecimal due = PricingCalculator.cumulativeDue(List.of(raw1, raw2), BigDecimal.ZERO);
        assertThat(due.compareTo(new BigDecimal("12.51"))).isZero();
    }

    @Test
    void 算例3_用户实扣与平台尾差的min语义() {
        // 该调用最终应计 82.25；组织 lot 合计 130、成员余量 50
        BigDecimal increment = PricingCalculator.increment(BigDecimal.ZERO, new BigDecimal("82.25"));
        assertThat(increment.compareTo(new BigDecimal("82.25"))).isZero();

        BigDecimal userCharge = PricingCalculator.userCharge(increment, new BigDecimal("130"), new BigDecimal("50"));
        assertThat(userCharge.compareTo(new BigDecimal("50"))).isZero();
        assertThat(PricingCalculator.platformTail(increment, userCharge).compareTo(new BigDecimal("32.25")))
                .isZero();

        // 个人对照：余额 130 时全扣；仅剩 50 时实扣 50、尾差平台承担
        assertThat(PricingCalculator.userCharge(increment, new BigDecimal("130"), null).compareTo(increment))
                .isZero();
        assertThat(PricingCalculator.userCharge(increment, new BigDecimal("50"), null)
                        .compareTo(new BigDecimal("50")))
                .isZero();
    }

    @Test
    void REQ_BILLING_02_最低费累计口径第二次差额为零() {
        BigDecimal raw1 = new BigDecimal("0.10001");
        BigDecimal raw2 = new BigDecimal("0.10001");
        BigDecimal roundMinCharge = BigDecimal.ONE;

        BigDecimal due1 = PricingCalculator.cumulativeDue(List.of(raw1), roundMinCharge);
        BigDecimal inc1 = PricingCalculator.increment(BigDecimal.ZERO, due1);
        assertThat(due1.compareTo(BigDecimal.ONE)).isZero();
        assertThat(inc1.compareTo(BigDecimal.ONE)).isZero();

        BigDecimal due2 = PricingCalculator.cumulativeDue(List.of(raw1, raw2), roundMinCharge);
        BigDecimal inc2 = PricingCalculator.increment(due1, due2);
        assertThat(due2.compareTo(BigDecimal.ONE)).isZero();
        assertThat(inc2.compareTo(BigDecimal.ZERO)).isZero();
    }

    @Test
    void ceil4边界_只向上不向下() {
        assertThat(CreditMath.ceil4(new BigDecimal("82.25")).compareTo(new BigDecimal("82.25"))).isZero();
        assertThat(CreditMath.ceil4(new BigDecimal("0.200021")).compareTo(new BigDecimal("0.2001"))).isZero();
        assertThat(CreditMath.ceil4(new BigDecimal("12.510001")).compareTo(new BigDecimal("12.5101"))).isZero();
        assertThat(CreditMath.ceil4(BigDecimal.ZERO).compareTo(BigDecimal.ZERO)).isZero();
    }

    @Test
    void 无可计费用量时不套最低费() {
        BigDecimal due = PricingCalculator.cumulativeDue(List.of(), BigDecimal.ONE);
        assertThat(due.compareTo(BigDecimal.ZERO)).isZero();
    }
}
