package com.uwork.server.commerce.pricing.service;

import com.uwork.server.commerce.pricing.dao.BillingItemRepository;
import com.uwork.server.common.AuditPort;
import com.uwork.server.common.ShortId;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.Map;
import org.springframework.stereotype.Service;

/** 非 token 计费项发布（US-PLT-07 后端半边；版本化发布不可变，发布即新 rate_version）。 */
@Service
public class PriceAdminService {

    private final BillingItemRepository items;
    private final AuditPort audit;

    public PriceAdminService(BillingItemRepository items, AuditPort audit) {
        this.items = items;
        this.audit = audit;
    }

    public void publishBillingItem(
            String itemKey, BigDecimal creditsPerUnit, String unit, Integer rateVersion, Instant effectiveFrom) {
        requireText(itemKey, "item_key");
        requireNonNegative(creditsPerUnit, "credits_per_unit");
        if (effectiveFrom == null) {
            throw new IllegalArgumentException("effective_from 必填");
        }
        int version = rateVersion == null ? items.nextItemRateVersion(itemKey) : rateVersion;
        items.insertBillingItem(
                ShortId.next(), itemKey, version, creditsPerUnit, unit == null ? "count" : unit, effectiveFrom);
        audit.write(
                "admin.billing-item.published",
                "billing_item",
                itemKey,
                null,
                Map.of("item_key", itemKey, "rate_version", version));
    }

    private static void requireText(String value, String field) {
        if (value == null || value.isBlank()) {
            throw new IllegalArgumentException(field + " 必须是非空字符串");
        }
    }

    private static void requireNonNegative(BigDecimal value, String field) {
        if (value == null || value.signum() < 0) {
            throw new IllegalArgumentException(field + " 必须是非负数");
        }
    }
}
