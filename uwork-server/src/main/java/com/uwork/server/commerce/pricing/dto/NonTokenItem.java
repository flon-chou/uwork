package com.uwork.server.commerce.pricing.dto;

import java.math.BigDecimal;

/** 已确认非 token 计费项（business_billing_item；软件设计 §5.4.3「非 token 项」行）。 */
public record NonTokenItem(String itemKey, BigDecimal unitCredits, int quantity) {}
