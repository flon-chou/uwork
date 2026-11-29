package com.uwork.server.commerce.pricing.service;

import com.uwork.server.commerce.pricing.dao.PricingConfigRepository;
import java.util.Map;
import org.springframework.stereotype.Component;

/**
 * 价格公告提前天数（§5.7 配置键 pricing.announce_lead_days，默认 7 天；Q-13 裁定管理端可改）。
 * T12：载体切换为 system_pricing_config 持久化版本行（PricingConfigRepository）——重启与双实例
 * 读同一真源，PUT 带版本检查（并发保存冲突明确），保存前后值与成功审计同事务（控制器侧）。
 */
@Component
public class PricingAnnounceConfig {

    private final PricingConfigRepository repository;

    public PricingAnnounceConfig(PricingConfigRepository repository) {
        this.repository = repository;
    }

    /** 当前生效值：持久化负载优先，缺省回落部署默认 7（未配置过＝部署默认值口径）。 */
    public int announceLeadDays() {
        Map<String, Object> payload = repository.loadPayload();
        Object days = payload.get("announce_lead_days");
        return days instanceof Number number ? number.intValue() : 7;
    }

    /** 更新（写新版本行；expectedVersion 并发检查；0–90 天内合法）。 */
    public int update(int days, Integer expectedVersion, String updatedBy) {
        if (days < 0 || days > 90) {
            throw new IllegalArgumentException("announce_lead_days 须在 0–90 天内");
        }
        int newVersion = repository.insertNextVersion(
                "{\"announce_lead_days\":" + days + "}", updatedBy, expectedVersion);
        if (newVersion < 0) {
            throw new org.springframework.web.server.ResponseStatusException(
                    org.springframework.http.HttpStatus.CONFLICT,
                    "公告配置版本冲突（他人已更新，请刷新后重试）");
        }
        return newVersion;
    }
}
