package com.uwork.server.commerce.billing.dto;

/** 封账请求（POST /api/v1/billing/rounds/{reply_id}/close；轮结束报告，仅报告展示/结束请求）。 */
public record CloseRequest(String finished_reason) {}
