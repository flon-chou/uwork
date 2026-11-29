package com.uwork.server.commerce.pricing.model;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business 表行领域模型（包结构整改 T4：原 PricingConfigDO）。 */
public record PricingConfigDO(
int version, String announcementsJson, String updatedBy) {}
