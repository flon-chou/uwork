package com.uwork.server.commerce.pricing.service;

import com.uwork.server.commerce.pricing.dto.DimensionPrices;
import com.uwork.server.commerce.pricing.dto.NonTokenItem;
import com.uwork.server.commerce.pricing.dto.TokenUsage;
import java.math.BigDecimal;
import java.util.List;

/**
 * 计价引擎纯函数（软件设计 §5.4.2 唯一真源；公式不转录，注释只引节号）。
 * 输入价格/规则快照与用量，输出应计与分摊，无状态、无 IO。
 */
public final class PricingCalculator {

    private static final BigDecimal THOUSAND = BigDecimal.valueOf(1000);

    private PricingCalculator() {}

    /**
     * 单次请求输入长度（阶梯分档口径，全链路统一）：计费输入（缓存未命中）+ 缓存读 + 缓存写。
     * cacheInPrompt=true 时 input 含缓存读与缓存写（百炼 prompt_tokens 口径），先扣减得到计费输入；
     * Anthropic 形态 input 不含缓存，直接相加。
     */
    public static long requestInputLength(TokenUsage usage, boolean cacheInPrompt) {
        if (usage == null) throw new IllegalArgumentException("用量必填");
        long uncached = cacheInPrompt
                ? Math.max(0L, usage.input() - usage.cacheRead() - usage.cacheWrite())
                : usage.input();
        return uncached + usage.cacheRead() + usage.cacheWrite();
    }

    /** 单次调用的未取整应计（含厂商口径归一与非 token 项；§5.4.2 raw_i）。 */
    public static BigDecimal rawCredits(
            TokenUsage usage, DimensionPrices prices, List<NonTokenItem> items, boolean cacheInPromptTokens) {
        BigDecimal inputBillable = BigDecimal.valueOf(usage.input());
        if (cacheInPromptTokens) {
            inputBillable = inputBillable
                    .subtract(BigDecimal.valueOf(usage.cacheRead()))
                    .subtract(BigDecimal.valueOf(usage.cacheWrite()))
                    .max(BigDecimal.ZERO);
        }
        BigDecimal credits = inputBillable
                .divide(THOUSAND)
                .multiply(prices.inputPerKtok())
                .add(BigDecimal.valueOf(usage.output()).divide(THOUSAND).multiply(prices.outputPerKtok()))
                .add(BigDecimal.valueOf(usage.cacheRead()).divide(THOUSAND).multiply(prices.cacheReadPerKtok()))
                .add(BigDecimal.valueOf(usage.cacheWrite()).divide(THOUSAND).multiply(prices.cacheWritePerKtok()));
        for (NonTokenItem item : items) {
            credits = credits.add(item.unitCredits().multiply(BigDecimal.valueOf(item.quantity())));
        }
        return credits;
    }

    /** 轮累计应计（§5.4.2 cumulative_due_k：ceil4(max(Σ已确认, 轮最低费))；无可计费用量时最低费不生效）。 */
    public static BigDecimal cumulativeDue(List<BigDecimal> confirmedRaws, BigDecimal roundMinCharge) {
        if (confirmedRaws.isEmpty()) {
            return BigDecimal.ZERO.setScale(4);
        }
        BigDecimal sum = BigDecimal.ZERO;
        for (BigDecimal raw : confirmedRaws) {
            sum = sum.add(raw);
        }
        BigDecimal minCharge = roundMinCharge == null ? BigDecimal.ZERO : roundMinCharge;
        return CreditMath.ceil4(sum.max(minCharge));
    }

    /** 本次差额（§5.4.2 increment_k）。 */
    public static BigDecimal increment(BigDecimal previousDue, BigDecimal currentDue) {
        return currentDue.subtract(previousDue);
    }

    /** 用户实扣上限（§5.4.2 user_charge_k 的 min 三元；memberQuotaRemaining null＝个人主体忽略该轴）。 */
    public static BigDecimal userCharge(BigDecimal increment, BigDecimal effectiveBalance, BigDecimal memberQuotaRemaining) {
        BigDecimal charge = increment.min(effectiveBalance == null ? increment : effectiveBalance);
        if (memberQuotaRemaining != null) {
            charge = charge.min(memberQuotaRemaining);
        }
        return charge;
    }

    /** 平台承担尾差（§5.4.2 platform_tail_k）。 */
    public static BigDecimal platformTail(BigDecimal increment, BigDecimal userCharge) {
        return increment.subtract(userCharge);
    }
}
