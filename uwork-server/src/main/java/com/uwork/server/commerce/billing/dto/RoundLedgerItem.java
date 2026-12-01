package com.uwork.server.commerce.billing.dto;

import java.math.BigDecimal;

/**
 * 轮次账本条目（§5.9 2026-11-29 聊天窗口重设计扩展登记）：request_id＋model_id 定位单次调用；
 * precision 保留原始精度（estimated 不当 final）；type=consume（用户实扣）或 platform_covered
 * （平台承担尾差行，仅个人与组织 owner/admin 视图含）。
 */
public record RoundLedgerItem(
        String request_id,
        String model_id,
        String precision,
        BigDecimal charged_credits,
        String type) {}
