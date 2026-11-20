package com.uwork.server.pricing;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * 价格公告提前天数（§5.7 配置键 pricing.announce_lead_days，默认 7 天；Q-13 裁定管理端可改）。
 * 载体口径：MVP 内存运行时值（GET/PUT /api/v1/admin/pricing-config 即时生效＋审计）；
 * 持久化配置表载体未在 §2.7.1 登记，落地待登记后切换（如实披露：重启回落部署默认值）。
 */
@Component
public class PricingAnnounceConfig {

    private volatile int announceLeadDays;

    public PricingAnnounceConfig(@Value("${pricing.announce_lead_days:7}") int announceLeadDays) {
        this.announceLeadDays = Math.max(0, announceLeadDays);
    }

    public int announceLeadDays() {
        return announceLeadDays;
    }

    public void update(int days) {
        if (days < 0 || days > 90) {
            throw new IllegalArgumentException("announce_lead_days 须在 0–90 天内");
        }
        this.announceLeadDays = days;
    }
}
