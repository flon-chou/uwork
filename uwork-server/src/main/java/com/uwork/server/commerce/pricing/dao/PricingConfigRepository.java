package com.uwork.server.commerce.pricing.dao;

import com.uwork.server.commerce.pricing.model.PricingConfigDO;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/**
 * system_pricing_config 读写（T12；§3.6：公告配置单行版本化，GET/PUT/审计与更新并发一致，
 * 重启与双实例读同一真源——替换内存 volatile 载体）。只承载公告配置，不扩成通用配置面。
 */
@Repository
public class PricingConfigRepository {

    private final JdbcTemplate jdbc;

    public PricingConfigRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }


    /** 最新版本行（无行＝未配置）。 */
    public Optional<PricingConfigDO> loadLatest() {
        return jdbc.query(
                        "SELECT version, announcements, updated_by FROM system_pricing_config"
                                + " ORDER BY version DESC LIMIT 1",
                        (rs, i) -> new PricingConfigDO(rs.getInt(1), rs.getString(2), rs.getString(3)))
                .stream()
                .findFirst();
    }

    /** 新版本行插入（版本递增；expectedVersion 不符＝并发冲突，由调用方判定）。 */
    public int insertNextVersion(String announcementsJson, String updatedBy, Integer expectedVersion) {
        Optional<PricingConfigDO> latest = loadLatest();
        int current = latest.map(PricingConfigDO::version).orElse(0);
        if (expectedVersion != null && expectedVersion != current) {
            return -1; // 冲突信号（并发保存不覆盖新值）
        }
        jdbc.update(
                "INSERT INTO system_pricing_config (version, announcements, updated_by)"
                        + " VALUES (?, ?, ?)",
                current + 1,
                announcementsJson,
                updatedBy);
        return current + 1;
    }

    /** 读取当前公告配置负载（无行返回空 Map）。 */
    public Map<String, Object> loadPayload() {
        try {
            String json = loadLatest().map(PricingConfigDO::announcementsJson).orElse("{}");
            return new tools.jackson.databind.ObjectMapper().readValue(json, Map.class);
        } catch (Exception e) {
            return new LinkedHashMap<>();
        }
    }
}
