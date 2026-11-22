package com.uwork.server.it;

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
import org.springframework.test.web.servlet.MvcResult;

/**
 * 迁入链路（计划 T04：CSV 同源＋重发 ≤3；T11 补验-1：US-PLT-12 全流程 GWT 收口）。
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
        jdbc.update("DELETE FROM business_usage_record");
        jdbc.update("DELETE FROM business_settle_batch");
        jdbc.update("DELETE FROM business_gateway_call_record");
        jdbc.update("DELETE FROM business_gateway_token");
        jdbc.update("DELETE FROM business_device");
        ItDatabase.clearLedgerEntries(jdbc);
        jdbc.update("DELETE FROM business_credit_lot");
        jdbc.update("DELETE FROM business_billing_subject");
        jdbc.update("DELETE FROM business_order");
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
        // 运营建组织＋过渡套餐代开（迁入步骤 1~2，T02 已落）＋CSV 邀请（步骤 3~4，T04 收口）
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
        Integer pending = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_organization_invitation WHERE organization_id = ?"
                        + " AND status = 'pending'",
                Integer.class,
                ORG_ID);
        org.assertj.core.api.Assertions.assertThat(pending).isEqualTo(2);
        org.assertj.core.api.Assertions.assertThat(mailBox.bodies().stream()
                        .anyMatch(b -> b != null && b.contains("legacy-a@example.com"))).isTrue();
        // 非 operator 拒（ADMIN_FORBIDDEN 拦截器口径）
        String plainUser = ItAccounts.registerUser(mvc, mailBox, jdbc, "p4-f-plain@example.com");
        mvc.perform(multipart("/api/v1/admin/org-migrations/" + ORG_ID + "/invitations")
                        .file(new MockMultipartFile(
                                "file", "x.csv", "text/csv", "x@example.com,member".getBytes()))
                        .header("Authorization", "Bearer " + plainUser))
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
                            .content(bodyOf(invitationId)))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.resent[0].resend_count").value(i));
        }
        // 第 4 次拒绝（≤3 次口径不因 CSV 同源收口破坏）
        mvc.perform(post("/api/v1/admin/org-migrations/" + ORG_ID + "/resend-pending")
                        .header("Authorization", "Bearer " + operatorToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(bodyOf(invitationId)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rejected[0].reason").value(
                        org.hamcrest.Matchers.containsString("上限")));
    }

    // ===== 补验-1：迁入全流程 GWT（US-PLT-12；阶段 3 Q-7 后置项收口）=====

    @Test
    void 迁入全流程_建组织_过渡套餐_CSV_逐步接受_看板_重发_完成标记() throws Exception {
        // 步骤 1：运营建组织（独立 owner 账号——主 rig owner 已占用单归属）
        ItAccounts.registerUser(mvc, mailBox, jdbc, "p4-f9-owner@example.com");
        MvcResult created = mvc.perform(post("/api/v1/admin/organizations")
                        .header("Authorization", "Bearer " + operatorToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"全流程迁入组织\",\"owner_account_id\":\""
                                + accountId("p4-f9-owner@example.com") + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        String fullOrgId = com.jayway.jsonpath.JsonPath.read(
                created.getResponse().getContentAsString(), "$.id");
        // 步骤 2：过渡套餐（席位 2：一名已接受＋一名待接受）
        jdbc.update(
                "INSERT INTO business_plan (id, code, audience, status) VALUES ('pl00000f902',"
                        + " 'it-plan-mig-full', 'organization', 'published')");
        jdbc.update(
                "INSERT INTO business_plan_version (id, plan_id, version, price, currency,"
                        + " billing_cycle, credits_included, seat_count, status, published_at)"
                        + " VALUES ('pv00000f902', 'pl00000f902', 1, 100, 'CNY', 'monthly', 1000,"
                        + " 3, 'published', NOW(6))"); // 席位 3＝owner＋两名被邀
        mvc.perform(post("/api/v1/admin/organizations/" + fullOrgId + "/subscriptions/grant")
                        .header("Authorization", "Bearer " + operatorToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"plan_version_id\":\"pv00000f902\"}"))
                .andExpect(status().isOk());
        // 步骤 3~4：CSV 批量邀请（两名未注册旧成员）
        mailBox.clear();
        mvc.perform(multipart("/api/v1/admin/org-migrations/" + fullOrgId + "/invitations")
                        .file(new MockMultipartFile(
                                "file", "roster.csv", "text/csv",
                                ("mail,role\nlegacy-full-a@example.com,member\n"
                                        + "legacy-full-b@example.com,member\n").getBytes()))
                        .header("Authorization", "Bearer " + operatorToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.created.length()").value(2));
        // 步骤 5：逐步接受（一步建号）＋看板核验名单 vs 已加入 vs 席位
        String tokenA = extractToken("legacy-full-a@example.com");
        mvc.perform(post("/api/v1/auth/register/invited")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"token\":\"" + tokenA + "\",\"password\":\"sun-lamp-harbor\"}"))
                .andExpect(status().isOk());
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .get("/api/v1/admin/org-migrations/" + fullOrgId)
                        .header("Authorization", "Bearer " + operatorToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.summary.listed").value(2))
                .andExpect(jsonPath("$.summary.joined").value(1))
                .andExpect(jsonPath("$.summary.seats").value(3));
        // 步骤 6：对未响应者重发 ≤3（第 4 次拒）
        String invitationId = jdbc.queryForObject(
                "SELECT id FROM business_organization_invitation WHERE organization_id = ? AND"
                        + " invited_email = 'legacy-full-b@example.com'",
                String.class,
                fullOrgId);
        for (int i = 1; i <= 3; i++) {
            mvc.perform(post("/api/v1/admin/org-migrations/" + fullOrgId + "/resend-pending")
                            .header("Authorization", "Bearer " + operatorToken)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(bodyOf(invitationId)))
                    .andExpect(status().isOk());
        }
        mvc.perform(post("/api/v1/admin/org-migrations/" + fullOrgId + "/resend-pending")
                        .header("Authorization", "Bearer " + operatorToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(bodyOf(invitationId)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rejected[0].reason").value(
                        org.hamcrest.Matchers.containsString("上限")));
        // 步骤 7：完成标记（看板终态）
        mvc.perform(post("/api/v1/admin/org-migrations/" + fullOrgId + "/complete")
                        .header("Authorization", "Bearer " + operatorToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.migration_completed").value(true));
        // 红线：成员一律新注册——未响应者无账号（邀请 pending 留痕）
        org.assertj.core.api.Assertions.assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_account WHERE primary_email IN"
                                + " ('legacy-full-a@example.com','legacy-full-b@example.com')",
                        Integer.class))
                .isEqualTo(1);
    }

    // ===== 装配助手 =====
    // ===== 整改 F-09 红验：迁入重发与组织侧重发同源（轮换 token＋重置 72h＋邮件含 /invite/{token}）=====

    @Test
    void 迁入重发同源_轮换token_重置72h_邮件含invite链接() throws Exception {
        String invitationId = jdbc.queryForObject(
                "SELECT id FROM business_organization_invitation WHERE invited_email ="
                        + " 'legacy-a@example.com'",
                String.class);
        String tokenHashBefore = jdbc.queryForObject(
                "SELECT token_hash FROM business_organization_invitation WHERE id = ?",
                String.class,
                invitationId);
        // 人为置过期（重发须重置 72h）
        jdbc.update(
                "UPDATE business_organization_invitation SET expires_at = NOW(6) - INTERVAL 1 HOUR"
                        + " WHERE id = ?",
                invitationId);
        mailBox.clear();
        mvc.perform(post("/api/v1/admin/org-migrations/" + ORG_ID + "/resend-pending")
                        .header("Authorization", "Bearer " + operatorToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(bodyOf(invitationId)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.resent[0].resend_count").value(1));
        String tokenHashAfter = jdbc.queryForObject(
                "SELECT token_hash FROM business_organization_invitation WHERE id = ?",
                String.class,
                invitationId);
        java.sql.Timestamp expiresAt = jdbc.queryForObject(
                "SELECT expires_at FROM business_organization_invitation WHERE id = ?",
                java.sql.Timestamp.class,
                invitationId);
        // 红验三连：①token 已轮换 ②过期已重置（72h±2）③邮件正文含 /invite/{token} 且哈希吻合
        org.assertj.core.api.Assertions.assertThat(tokenHashAfter).isNotEqualTo(tokenHashBefore);
        long hours = (expiresAt.getTime() - System.currentTimeMillis()) / 3_600_000L;
        org.assertj.core.api.Assertions.assertThat(hours).isBetween(70L, 73L);
        String token = extractToken("legacy-a@example.com");
        org.assertj.core.api.Assertions.assertThat(cn.hutool.crypto.digest.DigestUtil.sha256Hex(token))
                .isEqualTo(tokenHashAfter);
    }


    private String bodyOf(String invitationId) {
        return "{\"invitation_ids\":[\"" + invitationId + "\"]}";
    }

    private String accountId(String email) {
        return jdbc.queryForObject(
                "SELECT id FROM business_account WHERE primary_email = ?", String.class, email);
    }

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
