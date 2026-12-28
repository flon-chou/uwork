package com.uwork.server.commerce.billing.dto;

/**
 * 执行状态转换请求（POST /api/v1/billing/rounds/{reply_id}/execution-state；§5.6 2026-11-29
 * 聊天窗口重设计扩展登记）。execution_state 枚举 running/awaiting_permission/terminal
 * （2026-12-28 移除等待名额态）；expected_state_version 为 CAS 期望版本必填（同 reply 已是
 * 目标 running 的幂等重放除外）。
 */
public record ExecutionStateRequest(
        String execution_state,
        Long expected_state_version) {}
