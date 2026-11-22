package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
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
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MockMvc;

/**
 * 迁入链路（计划 T04：CSV 同源＋重发 ≤3 口径不破坏；T11 补验-1 复用本类扩全流程）。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class OrgMigrationFlowIT extends ItBase {

    private static final String ORG_ID = "org00000t09";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.mail.DevLogMailSender mailBox;

    private String operatorToken;
    private String plainToken;

    @BeforeEach
    void setup() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_settle_batch");
        jdbc.update("DELETE FROM business_gateway_token");
        jdbc.update("DELETE FROM business_device");
        ItDatabase.clearLedgerEntries(jdbc);
        jdbc.update("DELETE FROM business_credit_lot");
        jdbc.update("DELETE FROM business_billing_subject");
        jdbc.update("DELETE FROM business_organization_member_quota");
        jdbc.update("DELETE FROM business_organization_policy");
        jdbc.update("DELETE FROM business_organization_invitation");
        jdbc.update("DELETE FROM business_plan_version_limit");
        jdbc.update("DELETE FROM business_subscription");
        jdbc.update("DELETE FROM business_plan_version");
        jdbc.update("DELETE FROM business_plan");
        jdbc.update("DELETE FROM business_membership");
        jdbc.update("DELETE FROM business_organization_space");
        jdbc.update("DELETE FROM business_organization");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        jdbc.update("DELETE FROM system_auth_config");
        ItAccounts.seedOrganization(mvc, mailBox, jdbc, ORG_ID, "p4-f-owner@example.com", 10);
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "p4-f-operator@example.com");
        // 运营建组织＋过渡套餐代开（迁入步骤 1~2，T02 已落）＋CSV 邀请（步骤 3~4，本任务收口）
        MockMultipartFile csv = new MockMultipartFile(
                "file",
                "roster.csv",
                "text/csv",
                ("mail,role\nlegacy-a@example.com,member\nlegacy-b@example.com,admin\n")
                        .getBytes());
        mvc.perform(multipart("/api/v1/admin/org-migrations/" + ORG_ID + "/invitations")
                        .file(csv)
                        .header("Authorization", "Bearer " + operatorToken))
                .andExpect(status().isOk());
        plainToken = extractToken("legacy-a@example.com");
    }

    @Test
    void 迁入csv同源建邀请_非operator拒_看板可见() throws Exception {
        // 同源：与组织侧一致的校验/发信（legacy-a/legacy-b pending＋邮件）
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_organization_invitation WHERE organization_id"
                                + " = ? AND status = 'pending'",
                        Integer.class,
                        ORG_ID))
                .isEqualTo(2);
        assertThat(mailBox.bodies().stream()
                        .anyMatch(b -> b != null && b.contains("legacy-a@example.com"))).isTrue();
        // 非 operator 拒（ADMIN_FORBIDDEN 拦截器口径）
        String plainToken2 = ItAccounts.registerUser(mvc, mailBox, jdbc, "p4-f-plain@example.com");
        mvc.perform(multipart("/api/v1/admin/org-migrations/" + ORG_ID + "/invitations")
                        .file(new MockMultipartFile(
                                "file", "x.csv", "text/csv", "x@example.com,member".getBytes()))
                        .header("Authorization", "Bearer " + plainToken2))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ADMIN_FORBIDDEN"));
        // 看板可见 CSV 产生的邀请
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .get("/api/v1/admin/org-migrations/" + ORG_ID)
                        .header("Authorization", "Bearer " + operatorToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.summary.listed").value(2));
    }

    @Test
    void 重发三次为限_第四次拒_审计计数不破坏() throws Exception {
        String invitationId = jdbc.queryForObject(
                "SELECT id FROM business_organization_invitation WHERE invited_email ="
                        + " 'legacy-a@example.com'",
                String.class);
        for (int i = 1; i <= 3; i++) {
            mvc.perform(post("/api/v1/admin/org-migrations/" + ORG_ID + "/resend-pending")
                            .header("Authorization", "Bearer " + operatorToken)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"invitation_ids\":[\"" + invitationId + "\"]}"))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.resent[0].resend_count").value(i));
        }
        // 第 4 次拒绝（≤3 次口径不因 CSV 同源收口破坏）
        mvc.perform(post("/api/v1/admin/org-migrations/" + ORG_ID + "/resend-pending")
                        .header("Authorization", "Bearer " + operatorToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"invitation_ids\":[\"" + invitationId + "\"]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rejected[0].reason").value(
                        org.hamcrest.Matchers.containsString("上限")));
    }

    // ===== 装配助手 =====

    private String extractToken(String email) {
        for (String body : mailBox.bodies()) {
            if (body != null && body.contains(email)) {
                java.util.regex.Matcher m =
                        java.util.regex.Pattern.compile("/invite/([A-Za-z0-9_-]{20,})").matcher(body);
                if (m.find()) {
                    return m.group(1);
                }
            }
        }
        throw new IllegalStateException("邀请邮件未到达：" + email);
    }
}
