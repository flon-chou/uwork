package com.uwork.server.commerce.billing.model;

import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business 表行领域模型（包结构整改 T4：原 BillingSubjectDO）。 */
public record BillingSubjectDO(
String ownerType, String ownerId, String status, long version) {}
