package com.uwork.server.commerce.billing.service;

import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import org.springframework.http.HttpStatus;

/** 自动续费契约：仅周期套餐可续费，订阅主体必须与快照受众一致。 */
public final class SubscriptionRenewalPolicy {

    private SubscriptionRenewalPolicy() {}

    public static void requireRenewable(String ownerType, String audience, String billingCycle) {
        if ("one_time".equals(billingCycle)) {
            throw new ApiException(
                    ApiError.ORDER_INVALID_STATE, HttpStatus.CONFLICT, "一次性套餐不支持自动续费");
        }
        String expectedAudience = "organization".equals(ownerType)
                ? "organization"
                : "account".equals(ownerType) ? "personal" : null;
        if (!expectedAudience.equals(audience)) {
            throw new ApiException(
                    ApiError.ORDER_INVALID_STATE, HttpStatus.CONFLICT,
                    "订阅主体类型与套餐快照受众不匹配");
        }
    }
}
