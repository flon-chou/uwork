package com.uwork.server.identity.account.model;

import com.uwork.server.identity.account.model.AccountDO;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business 表行领域模型（包结构整改 T4：原 AdminAccountDO）。 */
public record AdminAccountDO(

            String id,
            String primaryEmail,
            String displayName,
            String status,
            String platformRole,
            java.sql.Timestamp createdAt) {}
