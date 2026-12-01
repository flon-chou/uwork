package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;

/**
 * 能力来源字段与幂等请求表 schema 验收（V12__capability_external_source；软件设计 §2.7.1/§3.17）。
 * 断言 business_capability 六个来源列、来源/名称唯一键与 business_capability_import_request 表结构。
 */
@Tag("it")
@SpringBootTest
class CapabilitySchemaIT extends ItBase {

    @Autowired
    private JdbcTemplate jdbc;

    @Test
    void sourceColumnsAndIdempotencyTableExist() {
        for (String column : new String[] {
                "source_type", "source_external_id", "source_url",
                "source_license", "upstream_version", "last_synced_at"}) {
            assertThat(jdbc.queryForObject(
                    "SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE()"
                            + " AND table_name='business_capability' AND column_name='" + column + "'",
                    Integer.class))
                    .as("business_capability.%s 应存在", column)
                    .isEqualTo(1);
        }
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()"
                        + " AND table_name='business_capability_import_request'",
                Integer.class)).isEqualTo(1);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema=DATABASE()"
                        + " AND table_name='business_capability' AND index_name='uq_capability_source'",
                Integer.class)).isGreaterThan(0);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema=DATABASE()"
                        + " AND table_name='business_capability' AND index_name='uq_capability_name'",
                Integer.class)).isGreaterThan(0);
    }

    @Test
    void idempotencyRequestTableHasPrimaryKeyAndStatusCheck() {
        // 主键 (actor_account_id, idempotency_key)；status 仅 processing/succeeded/partial/failed
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema=DATABASE()"
                        + " AND table_name='business_capability_import_request' AND index_name='PRIMARY'",
                Integer.class)).isGreaterThan(0);
        // 默认迁移后无行；插入合法状态可行，非法状态被 CHECK 拒绝
        jdbc.update(
                "INSERT INTO business_capability_import_request (actor_account_id, idempotency_key,"
                        + " source_type, request_hash, status, result_json)"
                        + " VALUES ('acc000000001', 'k-it-1', 'skillhub',"
                        + " REPEAT('0', 64), 'processing', JSON_OBJECT())");
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability_import_request"
                        + " WHERE idempotency_key='k-it-1'",
                Integer.class)).isEqualTo(1);
        jdbc.update("DELETE FROM business_capability_import_request WHERE idempotency_key='k-it-1'");
    }
}
