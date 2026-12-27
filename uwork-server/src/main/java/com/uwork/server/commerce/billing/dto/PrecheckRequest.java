package com.uwork.server.commerce.billing.dto;

/**
 * 预检登记请求（POST /api/v1/billing/rounds；§5.6 协议登记：输入 reply_id/session_id/
 * space_id/model_id——session_id 于 2026-11-29 聊天窗口重设计纳入必填）。
 * 2026-12-23 辅助轮协议扩展（ADR-032）：可选 round_kind 缺省 chat，取值 chat/auxiliary；
 * auxiliary 时 session_id 为空、reply_id 匹配 ^aux_[a-z2-7]{12}$。
 * 2026-12-27 团队并发组：可选 concurrency_group（chat 轮可带，团队会话共享 1 个并发名额）。
 */
public record PrecheckRequest(
        String reply_id,
        String session_id,
        String space_id,
        String model_id,
        String round_kind,
        String concurrency_group) {}
