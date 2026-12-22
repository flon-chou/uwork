package com.uwork.server.commerce.billing.dto;

import java.math.BigDecimal;
import java.time.Instant;

/**
 * 轮读响应（GET /api/v1/me/billing/rounds/{reply_id}；§5.6 2026-11-29 聊天窗口重设计登记）。
 * 鉴权 account/device，session/space 取批次快照，组织轮额外校验当前有效成员资格，跨账号 404；
 * next_poll_after_ms 为可空 Long——open/closing 返回轮询间隔（open 2s、closing 5s），closed 为 null。
 */
public record RoundReadResponse(
        String reply_id,
        String session_id,
        String round_kind,
        String status,
        String execution_state,
        long state_version,
        String stop_reason,
        String finished_reason,
        Instant expires_at,
        Instant closing_since,
        Instant settled_at,
        BigDecimal observed_credits,
        BigDecimal accrued_credits,
        BigDecimal settled_credits,
        BigDecimal platform_covered_credits,
        BigDecimal effective_balance,
        BigDecimal effective_quota,
        String precision_summary,
        int rate_version,
        int rules_version,
        Instant updated_at,
        Long next_poll_after_ms) {}
