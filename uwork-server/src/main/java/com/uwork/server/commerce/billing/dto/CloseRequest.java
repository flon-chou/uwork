package com.uwork.server.commerce.billing.dto;

/**
 * 封账请求（POST /api/v1/billing/rounds/{reply_id}/close；轮结束报告，仅报告展示/结束请求）。
 * stop_reason 可空（2026-11-29 聊天窗口重设计：完成/打断为 null，停止/过期给对应值；
 * 取值域同 §5.6 stop_reason 登记：credit_exhausted/quota_exhausted/permission_revoked/expired/error）。
 */
public record CloseRequest(
        String finished_reason,
        String stop_reason) {}
