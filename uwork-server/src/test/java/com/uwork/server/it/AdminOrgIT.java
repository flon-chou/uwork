package com.uwork.server.it;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;

/** 运营建组织与过渡套餐代开（计划 T02：组织-1/5；§7.4.6 迁入步骤 1~2 的 HTTP 化）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class AdminOrgIT extends ItBase {

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;

    private String operatorToken;
    private String userToken;
    private String ownerAccountId;

    @BeforeEach
    void setup() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        ItDatabase.clearLedgerEntries(jdbc);
        jdbc.update("DELETE FROM business_credit_lot");
        jdbc.update("DELETE FROM business_billing_subject");
        jdbc.update("DELETE FROM business_organization_member_quota");
        jdbc.update("DELETE FROM business_organization_policy");
        jdbc.update("DELETE FROM business_organization_invitation");
        ItPlans.clear(jdbc);
        jdbc.update("DELETE FROM business_membership");
        jdbc.update("DELETE FROM business_organization_space");
        jdbc.update("DELETE FROM business_organization");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "p4-admin@example.com");
        userToken = ItAccounts.registerUser(mvc, mailBox, jdbc, "p4-admin-user@example.com");
        ownerAccountId =
                jdbc.queryForObject(
                        "SELECT id FROM business_account WHERE primary_email ="
                                + " 'p4-admin-user@example.com'",
                        String.class);
    }

    // ===== 组织-1：运营建组织＋过渡套餐代开（组织 active＋订阅/席位/批次生效＋审计）=====

    @Test
    void 运营建组织与过渡套餐代开_订阅席位批次审计生效() throws Exception {
        mvc.perform(post("/api/v1/admin/organizations")
                        .header("Authorization", "Bearer " + operatorToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"迁入组织甲\",\"credit_code\":\"91330100MA2ORG0001\","
                                + "\"owner_account_id\":\"" + ownerAccountId + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("active"))
                .andExpect(jsonPath("$.name").value("迁入组织甲"));
        String orgId = jdbc.queryForObject(
                "SELECT id FROM business_organization WHERE name = '迁入组织甲'", String.class);
        // owner 成员关系同事务建立（active）
        String membershipRole = jdbc.queryForObject(
                "SELECT role FROM business_membership WHERE organization_id = ? AND account_id = ?"
                        + " AND status = 'active'",
                String.class,
                orgId,
                ownerAccountId);
        assertThat(membershipRole).isEqualTo("owner");
        // 建组织审计
        Integer createAudit = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'organization.create'"
                        + " AND actor_type = 'operator' AND subject_id = ?",
                Integer.class,
                orgId);
        assertThat(createAudit).isEqualTo(1);
        // 组织套餐固定 3 席，含积分 500＋赠送 100。
        ItPlans.insertPlan(jdbc, "pl00000ad01", "organization", new java.math.BigDecimal("100"),
                "monthly", new java.math.BigDecimal("500"), new java.math.BigDecimal("100"),
                30, 3, "active");
        mvc.perform(post("/api/v1/admin/organizations/" + orgId + "/subscriptions/grant")
                        .header("Authorization", "Bearer " + operatorToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"plan_id\":\"pl00000ad01\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.subscription.status").value("active"))
                .andExpect(jsonPath("$.seats.total").value(3));
        // 订阅生效（P-4 席位口径=版本 seat_count）
        String subStatus = jdbc.queryForObject(
                "SELECT s.status FROM business_subscription s WHERE s.owner_type = 'organization'"
                        + " AND s.owner_id = ?",
                String.class,
                orgId);
        assertThat(subStatus).isEqualTo("active");
        // 批次入账（无订单链）：主批次 500＋赠送批次 100，各带 grant 流水与幂等键
        Integer lotCount = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_lot WHERE owner_type = 'organization'"
                        + " AND owner_id = ? AND source = 'grant'",
                Integer.class,
                orgId);
        assertThat(lotCount).isEqualTo(2);
        Integer grantEntries = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_ledger_entry WHERE owner_type = 'organization'"
                        + " AND owner_id = ? AND entry_type = 'grant'",
                Integer.class,
                orgId);
        assertThat(grantEntries).isEqualTo(2);
        // 代开审计
        Integer grantAudit = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'organization.grant_transition'"
                        + " AND actor_type = 'operator' AND subject_id = ?",
                Integer.class,
                orgId);
        assertThat(grantAudit).isEqualTo(1);
    }

    @Test
    void 过渡代开幂等回读不重复发批次() throws Exception {
        mvc.perform(post("/api/v1/admin/organizations")
                        .header("Authorization", "Bearer " + operatorToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"幂等组织\",\"owner_account_id\":\"" + ownerAccountId + "\"}"))
                .andExpect(status().isOk());
        String orgId = jdbc.queryForObject(
                "SELECT id FROM business_organization WHERE name = '幂等组织'", String.class);
        ItPlans.insertPlan(jdbc, "pl00000ad02", "organization", new java.math.BigDecimal("100"),
                "monthly", new java.math.BigDecimal("500"), java.math.BigDecimal.ZERO, 30, 3,
                "active");
        String body = "{\"plan_id\":\"pl00000ad02\"}";
        mvc.perform(post("/api/v1/admin/organizations/" + orgId + "/subscriptions/grant")
                        .header("Authorization", "Bearer " + operatorToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk());
        mvc.perform(post("/api/v1/admin/organizations/" + orgId + "/subscriptions/grant")
                        .header("Authorization", "Bearer " + operatorToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.replayed").value(true));
        Integer lotCount = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_lot WHERE owner_type = 'organization'"
                        + " AND owner_id = ?",
                Integer.class,
                orgId);
        assertThat(lotCount).isEqualTo(1);
        Integer subCount = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_subscription WHERE owner_type = 'organization'"
                        + " AND owner_id = ?",
                Integer.class,
                orgId);
        assertThat(subCount).isEqualTo(1);
    }

    @Test
    void 过渡代开严格拒绝旧套餐字段且低于占用席位时拒绝() throws Exception {
        mvc.perform(post("/api/v1/admin/organizations")
                        .header("Authorization", "Bearer " + operatorToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"旧字段组织\",\"owner_account_id\":\"" + ownerAccountId
                                + "\",\"plan_version_id\":\"legacy\"}"))
                .andExpect(status().isBadRequest());
        mvc.perform(post("/api/v1/admin/organizations")
                        .header("Authorization", "Bearer " + operatorToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"守卫组织\",\"owner_account_id\":\"" + ownerAccountId + "\"}"))
                .andExpect(status().isOk());
        String orgId = jdbc.queryForObject(
                "SELECT id FROM business_organization WHERE name = '守卫组织'", String.class);
        jdbc.update(
                "INSERT INTO business_organization_invitation (id, organization_id, invited_email,"
                        + " role, token_hash, invited_by, expires_at, status) VALUES"
                        + " ('inv00000adg1', ?, 'pending-guard@example.com', 'member', ?, ?,"
                        + " NOW(6) + INTERVAL 72 HOUR, 'pending')",
                orgId, cn.hutool.crypto.digest.DigestUtil.sha256Hex("admin-guard-invite"), ownerAccountId);
        for (String field : java.util.List.of("plan_version_id", "versions", "limit_key", "seats")) {
            mvc.perform(post("/api/v1/admin/organizations/" + orgId + "/subscriptions/grant")
                            .header("Authorization", "Bearer " + operatorToken)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"plan_id\":\"pl00000ad01\",\"" + field + "\":1}"))
                    .andExpect(status().isBadRequest());
        }
        ItPlans.insertPlan(jdbc, "pl00000adg1", "organization", new java.math.BigDecimal("100"),
                "monthly", new java.math.BigDecimal("500"), java.math.BigDecimal.ZERO, 30, 1,
                "active");
        mvc.perform(post("/api/v1/admin/organizations/" + orgId + "/subscriptions/grant")
                        .header("Authorization", "Bearer " + operatorToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"plan_id\":\"pl00000adg1\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ORG_SEAT_REDUCE_BLOCKED"));
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_subscription WHERE owner_type = 'organization'"
                        + " AND owner_id = ?", Integer.class, orgId))
                .isZero();
    }

    // ===== 组织-5：单归属负例（已占用账号被指定 owner → 显式错误码＋不落半行）=====

    @Test
    void 已占用账号被运营指定owner拒绝ACCOUNT_ALREADY_IN_ORGANIZATION() throws Exception {
        ItAccounts.seedOrganization(
                mvc, mailBox, jdbc, "org00000ad9", "p4-occupied@example.com", 2);
        String occupiedAccountId =
                jdbc.queryForObject(
                        "SELECT id FROM business_account WHERE primary_email ="
                                + " 'p4-occupied@example.com'",
                        String.class);
        mvc.perform(post("/api/v1/admin/organizations")
                        .header("Authorization", "Bearer " + operatorToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"单归属负例组织\",\"owner_account_id\":\""
                                + occupiedAccountId + "\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ACCOUNT_ALREADY_IN_ORGANIZATION"));
        // 无半行残留（显式校验先行＋事务回滚；唯一索引兜底）
        Integer partial = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_organization WHERE name = '单归属负例组织'",
                Integer.class);
        assertThat(partial).isZero();
    }

    // ===== 负例：非 operator 访问管理端点（拦截器口径）＋ 名字重复允许开通 =====

    @Test
    void 非operator访问建组织端点拒绝ADMIN_FORBIDDEN_同名组织允许开通() throws Exception {
        mvc.perform(post("/api/v1/admin/organizations")
                        .header("Authorization", "Bearer " + userToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"越权组织\",\"owner_account_id\":\"" + ownerAccountId + "\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ADMIN_FORBIDDEN"));
        // 同名组织允许开通（US-ENT-15 分场景边界行；schema 无唯一约束）
        String secondOwner = ItAccounts.registerUser(mvc, mailBox, jdbc, "p4-owner2@example.com");
        String secondOwnerId = jdbc.queryForObject(
                "SELECT id FROM business_account WHERE primary_email = 'p4-owner2@example.com'",
                String.class);
        assertThat(secondOwner).isNotBlank();
        mvc.perform(post("/api/v1/admin/organizations")
                        .header("Authorization", "Bearer " + operatorToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"同名组织\",\"owner_account_id\":\"" + ownerAccountId + "\"}"))
                .andExpect(status().isOk());
        mvc.perform(post("/api/v1/admin/organizations")
                        .header("Authorization", "Bearer " + operatorToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"同名组织\",\"owner_account_id\":\"" + secondOwnerId + "\"}"))
                .andExpect(status().isOk());
        Integer sameNameCount = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_organization WHERE name = '同名组织'", Integer.class);
        assertThat(sameNameCount).isEqualTo(2);
    }
}
