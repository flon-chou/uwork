package com.uwork.server.commerce.pricing.model;

/**
 * 供应商原价四维计价状态（§5.4.1）：
 * priced＝有价（含明确 0＝真免费）；missing＝未提供待补齐（告警）；
 * declared_free＝运营显式声明不收费（按 0 计）；
 * not_applicable＝该维度对当前 billing_profile 不适用（price 必须为 null、平台价推导为 null、不参与就绪判定，不得写成 declared_free）。
 */
public enum PriceDimensionState {
    PRICED("priced"),
    MISSING("missing"),
    DECLARED_FREE("declared_free"),
    NOT_APPLICABLE("not_applicable");

    private final String code;

    PriceDimensionState(String code) {
        this.code = code;
    }

    public String code() {
        return code;
    }

    public static PriceDimensionState ofCode(String code) {
        for (PriceDimensionState state : values()) {
            if (state.code.equals(code)) return state;
        }
        throw new IllegalArgumentException("未登记的价格维度状态：" + code);
    }
}
