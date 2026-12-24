package com.uwork.server.modelgateway.channel.service;

import com.uwork.server.commerce.pricing.dto.ProviderPriceInput;
import com.uwork.server.common.BillingProfile;
import java.util.List;
import java.util.Optional;
import tools.jackson.databind.JsonNode;

/**
 * 供应商价格适配器（§6.5.7）：按供应商机器可读 price type 与计价形态映射为平台原价输入。
 * 未知 type 返回失败并列出；Batch 类型不进入当前平台价（保留原始快照并标记未接入）。
 */
public interface ProviderPriceAdapter {

    /** 映射实时价目；结构无法表达、未知 type 或无可用实时价时返回 empty。 */
    Optional<ProviderPriceInput> map(JsonNode pricesRaw, BillingProfile profile);

    /** 未映射到实时价的价格 type（含 Batch 与未知 type），按出现顺序去重。 */
    List<String> unsupportedTypes(JsonNode pricesRaw, BillingProfile profile);

    /** 未登记的价格 type（显式失败、不发布价格版本）；默认等于全部 unsupportedTypes。 */
    default List<String> unknownTypes(JsonNode pricesRaw, BillingProfile profile) {
        return unsupportedTypes(pricesRaw, profile);
    }

    /** 已知但平台当前无调用链路的 Batch type（batch_unsupported，不阻塞但显式报告）。 */
    default List<String> batchUnsupportedTypes(JsonNode pricesRaw, BillingProfile profile) {
        return List.of();
    }
}
