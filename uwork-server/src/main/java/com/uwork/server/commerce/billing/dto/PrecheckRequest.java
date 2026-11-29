package com.uwork.server.commerce.billing.dto;

import java.math.BigDecimal;
import java.time.Instant;

/** 预检登记请求（POST /api/v1/billing/rounds；§5.6 协议登记：输入 reply_id/space_id/model_id）。 */
public record PrecheckRequest(String reply_id, String space_id, String model_id) {}
