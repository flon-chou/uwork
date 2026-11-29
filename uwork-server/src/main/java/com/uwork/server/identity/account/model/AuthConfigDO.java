package com.uwork.server.identity.account.model;

import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business 表行领域模型（包结构整改 T4：原 AuthConfigDO）。 */
public record AuthConfigDO(

            int version,
            String loginMethodsJson,
            String registrationJson,
            String loginPageJson,
            String updatedBy) {}
