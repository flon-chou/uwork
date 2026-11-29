package com.uwork.server.platform.mail.model;

import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business 表行领域模型（包结构整改 T4：原 MailConfigDO）。 */
public record MailConfigDO(

            int version,
            String providerType,
            String connectionJson,
            byte[] credentialCipher,
            String fromEmail,
            String fromDisplay,
            String updatedBy,
            java.sql.Timestamp updatedAt) {}
