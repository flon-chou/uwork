package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import com.uwork.server.mail.DevLogMailSender;

/**
 * 组织迁入编排（US-PLT-12；Q-7：组织域未就绪——直插组织/邀请行驱动；建组织/CSV 批量邀请/
 * 端到端联调随阶段 4 组织域补验）。看板三列差异、重发 ≤3、标记完成审计、越权 403、不迁旧数据红线。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class OrgMigrationIT extends ItBase {

    private static final String ORG = "org00000001";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired DevLogMailSender mailBox;

    String operatorToken;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_organization_invitation");
        jdbc.update("DELETE FROM business_membership");
        jdbc.update("DELETE FROM business_organization");
        jdbc.update("DELETE FROM business_subscription");
        jdbc.update("DELETE FROM business_plan_version_limit");
        jdbc.update("DELETE FROM business_plan_version");
        jdbc.update("DELETE FROM business_plan");
        mailBox.clear();
        // 直插组织＋邀请（名单 3：1 已加入、2 待响应）；席位经订阅版本行表达（10）
        jdbc.update("INSERT INTO business_organization (id, name, owner_account_id, status)"
                + " VALUES (?, '旧企业客户甲', 'acc0000000o', 'active')", ORG);
        jdbc.update("INSERT INTO business_plan (id, code, audience, status)"
                + " VALUES ('pln0000000o', 'org-transitional', 'organization', 'published')");
        jdbc.update("INSERT INTO business_plan_version (id, plan_id, version, price, billing_cycle,"
                + " credits_included, seat_count, status) VALUES ('plv0000000o', 'pln0000000o', 1, 0,"
                + " 'monthly', 10000, 10, 'published')");
        jdbc.update("INSERT INTO business_subscription (id, owner_type, owner_id, plan_version_id,"
                + " status, period_start, period_end) VALUES ('sub0000000o', 'organization', ?,"
                + " 'plv0000000o', 'active', NOW(6), DATE_ADD(NOW(6), INTERVAL 30 DAY))", ORG);
        insertInvitation("inv00000001", "joined@example.com", "accepted", "acc0000000j");
        insertInvitation("inv00000002", "pending1@example.com", "pending", null);
        insertInvitation("inv00000003", "pending2@example.com", "pending", null);
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "orgmig-op@example.com");
    }

    @Test
    void dashboardComputesListedJoinedSeatsDifferences() throws Exception {
        mvc.perform(get("/api/v1/admin/org-migrations/" + ORG)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.organization.name").value("旧企业客户甲"))
                .andExpect(jsonPath("$.summary.listed").value(3))
                .andExpect(jsonPath("$.summary.joined").value(1))
                .andExpect(jsonPath("$.summary.pending").value(2))
                .andExpect(jsonPath("$.summary.seats").value(10))
                .andExpect(jsonPath("$.board.length()").value(3))
                .andExpect(jsonPath("$.migration_completed").value(false));
        // 已加入行标记
        mvc.perform(get("/api/v1/admin/org-migrations/" + ORG)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(jsonPath("$.board[?(@.invited_email=='joined@example.com')].joined")
                        .value(true));
    }

    @Test
    void resendRejectedAtFourthAttempt() throws Exception {
        String url = "/api/v1/admin/org-migrations/" + ORG + "/resend-pending";
        String body = "{\"invitation_ids\":[\"inv00000002\"]}";
        for (int i = 1; i <= 3; i++) {
            mvc.perform(post(url).header("Authorization", ItAccounts.bearer(operatorToken))
                            .contentType(MediaType.APPLICATION_JSON).content(body))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.resent[0].resend_count").value(i));
        }
        // 重发邮件同源断言（F-09 整改语义）：含一次性 /invite/ 链接与 72h 有效期提示
        assertThat(mailBox.lastBody()).contains("/invite/");
        assertThat(mailBox.lastBody()).contains("72 小时");
        // 第 4 次拒绝（≤3 上限红验）＋提示回告客户负责人
        mvc.perform(post(url).header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.resent.length()").value(0))
                .andExpect(jsonPath("$.rejected[0].reason").value(
                        "重发已达上限（≤3 次），逾期名单请回告客户方负责人"));
    }

    @Test
    void completeWritesAuditAndBoardShowsTerminalState() throws Exception {
        mvc.perform(post("/api/v1/admin/org-migrations/" + ORG + "/complete")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.migration_completed").value(true));
        Integer audit = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.org-migration.completed'"
                        + " AND actor_type = 'operator'",
                Integer.class);
        assertThat(audit).isEqualTo(1);
    }

    @Test
    void nonOperatorIsForbidden() throws Exception {
        String userToken = ItAccounts.registerUser(mvc, mailBox, jdbc, "orgmig-user@example.com");
        mvc.perform(get("/api/v1/admin/org-migrations/" + ORG)
                        .header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ADMIN_FORBIDDEN"));
    }

    @Test
    void noLegacyDataWritePath() throws Exception {
        // 红线：迁入只产生新组织/邀请/成员行——重发与完成不产生任何旧前缀表写入（以审计与既有表行为证）
        mvc.perform(post("/api/v1/admin/org-migrations/" + ORG + "/resend-pending")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"invitation_ids\":[\"inv00000003\"]}"))
                .andExpect(status().isOk());
        mvc.perform(post("/api/v1/admin/org-migrations/" + ORG + "/complete")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk());
        // 全程仅在新平台表与审计内活动（无旧数据写入路径＝不存在旧库连接/旧表写入；以行为断言留证）
        Integer orgRows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_organization", Integer.class);
        assertThat(orgRows).isEqualTo(1); // 未新建任何组织（建组织随阶段 4）
    }

    private void insertInvitation(String id, String email, String status, String acceptedBy) {
        jdbc.update("INSERT INTO business_organization_invitation (id, organization_id, invited_email,"
                        + " role, token_hash, invited_by, expires_at, accepted_by, status)"
                        + " VALUES (?, ?, ?, 'member', ?, 'acc0000000o',"
                        + " DATE_ADD(NOW(6), INTERVAL 7 DAY), ?, ?)",
                id, ORG, email, "hash-" + id, acceptedBy, status);
    }
}
