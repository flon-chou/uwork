package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

/** 一步建号与已注册接受（计划 T04：邀请-3/4；US-CLI-04 云端侧＋US-PLT-12 SCENARIO-03/05）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class InvitedRegisterIT extends ItBase {

    private static final String ORG_A = "org00000t07";
    private static final String ORG_B = "org00000t08";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.mail.DevLogMailSender mailBox;

    private String ownerToken;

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
        ItAccounts.seedOrganization(mvc, mailBox, jdbc, ORG_A, "p4-r-owner@example.com", 5);
        ownerToken = ItAccounts.loginEmail(mvc, "p4-r-owner@example.com");
        ItAccounts.seedOrganization(mvc, mailBox, jdbc, ORG_B, "p4-r-owner-b@example.com", 5);
    }

    // ===== 邀请-3：未注册被邀者设密码一步建号（开放注册开/关两组；免验证码；失败整体回滚）=====

    @Test
    void 一步建号同事务建号入组签发会话_开放注册关闭仍有效_失败整体回滚() throws Exception {
        // 组一：开放注册关闭——建号授权来自邀请，不受开关限制（SCENARIO-03）
        jdbc.update(
                "INSERT INTO system_auth_config (version, login_methods, registration, login_page,"
                        + " updated_by) VALUES (1, '{}', ?, '{}', 'it')",
                "{\"email\":true,\"open_registration\":false,\"email_domain_allowlist\":[],"
                        + "\"human_verification\":\"off\"}");
        int ticketsBefore = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_registration_ticket", Integer.class);
        String tokenA = createInvitation("fresh-join@example.com", "member");
        MvcResult result =
                mvc.perform(post("/api/v1/auth/register/invited")
                                .contentType(MediaType.APPLICATION_JSON)
                                .content("{\"token\":\"" + tokenA + "\",\"password\":"
                                        + "\"sun-lamp-harbor\"}"))
                        .andExpect(status().isOk())
                        .andReturn();
        assertThat(result.getResponse().getContentAsString()).contains("access_token");
        Map<String, Object> account = accountRow("fresh-join@example.com");
        assertThat(account.get("email_verified_at")).isNotNull(); // 邀请即邮箱证明
        Map<String, Object> membership = membershipRow(ORG_A, "fresh-join@example.com");
        assertThat(membership.get("status")).isEqualTo("active");
        assertThat(membership.get("role")).isEqualTo("member");
        assertThat(invitationStatus("fresh-join@example.com")).isEqualTo("accepted");
        // 免验证码：invited 路径不产生 registration_ticket（与播种差量为零）；欢迎邮件补发
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_registration_ticket", Integer.class))
                .isEqualTo(ticketsBefore);
        assertThat(mailBox.bodies().stream()
                        .anyMatch(b -> b != null && b.contains("fresh-join@example.com") && b.contains("欢迎")))
                .isTrue();
        // 审计：建号（invited 渠道）＋邀请接受
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM system_audit_event WHERE action ="
                                + " 'account.registered_invited'",
                        Integer.class))
                .isEqualTo(1);
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM system_audit_event WHERE action ="
                                + " 'invitation.accepted'",
                        Integer.class))
                .isGreaterThanOrEqualTo(1);

        // 组二：开放注册开启——同样一步完成
        jdbc.update(
                "INSERT INTO system_auth_config (version, login_methods, registration, login_page,"
                        + " updated_by) VALUES (2, '{}', ?, '{}', 'it')",
                "{\"email\":true,\"open_registration\":true,\"email_domain_allowlist\":[],"
                        + "\"human_verification\":\"off\"}");
        String tokenB = createInvitation("fresh-join-2@example.com", "admin");
        mvc.perform(post("/api/v1/auth/register/invited")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"token\":\"" + tokenB + "\",\"password\":\"sun-lamp-harbor\"}"))
                .andExpect(status().isOk());
        assertThat(membershipRow(ORG_A, "fresh-join-2@example.com").get("role")).isEqualTo("admin");

        // 失败整体回滚不留半账号：弱口令拒绝后零账号/零成员关系/邀请保留 pending
        String tokenC = createInvitation("rollback@example.com", "member");
        mvc.perform(post("/api/v1/auth/register/invited")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"token\":\"" + tokenC + "\",\"password\":\"12345678901\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("WEAK_PASSWORD"));
        assertThat(accountRow("rollback@example.com")).isNull();
        assertThat(membershipRow(ORG_A, "rollback@example.com")).isNull();
        assertThat(invitationStatus("rollback@example.com")).isEqualTo("pending");
        // 已注册邮箱再走 invited 注册 → 引导登录后接受（播种新 pending：创建侧对已是成员不发邀请）
        String tokenD = seedInvitation("fresh-join@example.com");
        mvc.perform(post("/api/v1/auth/register/invited")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"token\":\"" + tokenD + "\",\"password\":\"sun-lamp-harbor\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ACCOUNT_EMAIL_TAKEN"));
    }

    // ===== 邀请-4：已注册账号接受（一致/不一致/已是成员/单归属）=====

    @Test
    void 已注册账号接受_邮箱一致入组_不一致MISMATCH_已是成员幂等_单归属拒() throws Exception {
        // 一致：新增成员关系、保留个人身份
        String sameToken = createInvitation("joined@example.com", "member");
        String joinedToken = ItAccounts.registerUser(mvc, mailBox, jdbc, "joined@example.com");
        mvc.perform(post("/api/v1/invitations/" + sameToken + "/accept")
                        .header("Authorization", "Bearer " + joinedToken))
                .andExpect(status().isOk());
        assertThat(membershipRow(ORG_A, "joined@example.com").get("status")).isEqualTo("active");
        assertThat(invitationStatus("joined@example.com")).isEqualTo("accepted");

        // 不一致：INVITATION_EMAIL_MISMATCH（SCENARIO-05）
        String mismatchToken = createInvitation("expected@example.com", "member");
        mvc.perform(post("/api/v1/invitations/" + mismatchToken + "/accept")
                        .header("Authorization", "Bearer " + joinedToken))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("INVITATION_EMAIL_MISMATCH"));
        assertThat(invitationStatus("expected@example.com")).isEqualTo("pending"); // 邀请保留

        // 已是成员：幂等返回（不重复建关系）——创建侧对已是成员不再发邀请，直接播种 pending 行
        String againToken = seedInvitation("joined@example.com");
        mvc.perform(post("/api/v1/invitations/" + againToken + "/accept")
                        .header("Authorization", "Bearer " + joinedToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.already_member").value(true));
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_membership m JOIN business_account a ON a.id"
                                + " = m.account_id WHERE a.primary_email = 'joined@example.com'",
                        Integer.class))
                .isEqualTo(1);

        // 单归属：已归属组织 B 的账号接受组织 A 邀请 → ACCOUNT_ALREADY_IN_ORGANIZATION
        String otherToken = ItAccounts.seedOrgMember(
                mvc, mailBox, jdbc, ORG_B, "p4-r-member-b@example.com", "member");
        String crossToken = createInvitation("p4-r-member-b@example.com", "member");
        mvc.perform(post("/api/v1/invitations/" + crossToken + "/accept")
                        .header("Authorization", "Bearer " + otherToken))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ACCOUNT_ALREADY_IN_ORGANIZATION"));
    }

    // ===== 装配助手 =====

    /** 直播种 pending 邀请（创建侧对已是成员不再发邀请；返回明文 token）。 */
    private String seedInvitation(String email) {
        String token = "it-reg-" + cn.hutool.crypto.digest.DigestUtil.md5Hex(email).substring(0, 12)
                + System.nanoTime() % 100000;
        jdbc.update(
                "INSERT INTO business_organization_invitation (id, organization_id, invited_email,"
                        + " role, token_hash, invited_by, expires_at, status) VALUES (?, ?, ?,"
                        + " 'member', ?, (SELECT owner_account_id FROM business_organization WHERE"
                        + " id = ?), NOW(6) + INTERVAL 72 HOUR, 'pending')",
                "iw" + cn.hutool.crypto.digest.DigestUtil.md5Hex(email + "s").substring(0, 9),
                ORG_A,
                email,
                cn.hutool.crypto.digest.DigestUtil.sha256Hex(token),
                ORG_A);
        return token;
    }

    private String createInvitation(String email, String role) throws Exception {
        mvc.perform(post("/api/v1/organizations/" + ORG_A + "/invitations")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"" + email + "\",\"role\":\"" + role + "\"}"))
                .andExpect(status().isOk());
        // 从 dev 信箱提取 /invite/{token} 链接（明文仅入邮件）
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

    private Map<String, Object> accountRow(String email) {
        List<Map<String, Object>> rows =
                jdbc.queryForList(
                        "SELECT id, primary_email, email_verified_at FROM business_account"
                                + " WHERE primary_email = ?",
                        email);
        return rows.isEmpty() ? null : rows.get(0);
    }

    private Map<String, Object> membershipRow(String orgId, String email) {
        List<Map<String, Object>> rows =
                jdbc.queryForList(
                        "SELECT m.role, m.status, m.membership_version FROM business_membership m"
                                + " JOIN business_account a ON a.id = m.account_id"
                                + " WHERE m.organization_id = ? AND a.primary_email = ?",
                        orgId,
                        email);
        return rows.isEmpty() ? null : rows.get(0);
    }

    private String invitationStatus(String email) {
        return jdbc.queryForObject(
                "SELECT status FROM business_organization_invitation WHERE invited_email = ?"
                        + " ORDER BY created_at DESC LIMIT 1",
                String.class,
                email);
    }
}
