package com.uwork.server.modelgateway.channel.service;

import com.uwork.server.commerce.pricing.dto.ProviderPriceInput;
import com.uwork.server.common.BillingProfile;
import java.util.Optional;
import tools.jackson.databind.JsonNode;

/**
 * 兼容门面：旧调用点默认按对话计价形态委托 DashScopePriceAdapter（§6.5.7）。
 * 新代码应直接注入 ProviderPriceAdapter 并按模型描述的 billing_profile 映射。
 */
public final class UpstreamPriceMapper {

    public static final String CURRENCY = DashScopePriceAdapter.CURRENCY;
    public static final String PRICE_UNIT = DashScopePriceAdapter.PRICE_UNIT;

    private static final ProviderPriceAdapter ADAPTER = new DashScopePriceAdapter();

    private UpstreamPriceMapper() {}

    /** 无法映射（非 tokens 计价、结构未登记、未知 type、阶梯与思考差价无法承载等）返回 empty。 */
    public static Optional<ProviderPriceInput> map(JsonNode pricesRaw) {
        return ADAPTER.map(pricesRaw, BillingProfile.CHAT_TOKEN);
    }
}
