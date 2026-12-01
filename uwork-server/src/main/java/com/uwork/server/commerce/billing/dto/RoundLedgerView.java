package com.uwork.server.commerce.billing.dto;

import java.math.BigDecimal;
import java.util.List;

/**
 * 轮次账本视图（GET /api/v1/me/ledger?reply_id=；§5.9 2026-11-29 聊天窗口重设计扩展登记）。
 * 仅当请求带 reply_id 时返回；scope：personal＝本人轮、organization_member＝组织成员（只看本人
 * usage、不摊平台尾差）、organization_owner＝组织 owner/admin（组织全部 usage＋platform_covered
 * 尾差行）。
 */
public record RoundLedgerView(
        String reply_id,
        String scope,
        List<RoundLedgerItem> items,
        BigDecimal platform_covered_credits) {}
