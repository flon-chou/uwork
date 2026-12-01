package com.uwork.server.commerce.billing.dto;

/**
 * 预检登记请求（POST /api/v1/billing/rounds；§5.6 协议登记：输入 reply_id/session_id/
 * space_id/model_id——session_id 于 2026-11-29 聊天窗口重设计纳入必填）。
 */
public record PrecheckRequest(
        String reply_id,
        String session_id,
        String space_id,
        String model_id) {}
