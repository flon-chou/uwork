package com.uwork.server.modelgateway.adapter.model;

/** 供应商价格 type 对应的调用模式：REALTIME 进当前平台价；BATCH 平台当前无调用链路（仅保留原始快照）。 */
public enum PriceCallMode {
    REALTIME,
    BATCH;

    public static PriceCallMode ofCode(String code) {
        if (code == null) return null;
        return switch (code.trim().toUpperCase()) {
            case "REALTIME" -> REALTIME;
            case "BATCH" -> BATCH;
            default -> null;
        };
    }
}
