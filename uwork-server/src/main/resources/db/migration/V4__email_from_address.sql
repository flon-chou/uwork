UPDATE system_email_config
SET from_domain = CASE
    WHEN from_domain LIKE '%@%' THEN from_domain
    ELSE CONCAT('noreply@', from_domain)
END;

ALTER TABLE system_email_config
    CHANGE COLUMN from_domain from_email VARCHAR(320) NOT NULL;
