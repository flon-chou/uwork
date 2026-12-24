package com.uwork.server.modelgateway.adapter.model;

import com.fasterxml.jackson.annotation.JsonProperty;

/** 供应商机器可读价格 type → 平台价格维度与调用模式绑定。 */
public record PriceTypeBinding(
        @JsonProperty("mode") PriceCallMode mode,
        @JsonProperty("platform_dimension") String platformDimension) {

    public PriceTypeBinding {
        if (mode == null) throw new IllegalArgumentException("price_type_bindings.mode 必填");
        if (platformDimension == null || platformDimension.isBlank()) {
            throw new IllegalArgumentException("price_type_bindings.platform_dimension 必填");
        }
    }
}
