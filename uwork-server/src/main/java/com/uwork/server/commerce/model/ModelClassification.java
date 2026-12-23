package com.uwork.server.commerce.model;

import java.util.List;

public record ModelClassification(ModelKind kind, PricingScheme pricingScheme) {

    /** 有效能力标签派生模型类型与计价形态（固定优先级，服务端唯一规则）。 */
    public static ModelClassification classify(List<String> capabilities) {
        if (capabilities != null && capabilities.contains("embedding")) {
            return new ModelClassification(ModelKind.EMBEDDING, PricingScheme.INPUT_TOKEN_ONLY);
        }
        if (capabilities != null && capabilities.contains("rerank")) {
            return new ModelClassification(ModelKind.RERANK, PricingScheme.INPUT_TOKEN_ONLY);
        }
        return new ModelClassification(ModelKind.CHAT, PricingScheme.TOKEN_FOUR_DIM);
    }
}
