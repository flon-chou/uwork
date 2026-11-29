package com.uwork.server.it;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import com.uwork.server.identity.organization.service.InvitationExpiryJob;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.hutool.crypto.digest.DigestUtil;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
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

/** 邀请链（计划 T04：邀请-1/2/5/6＋受控落地页；US-ENT-02/03/04；ADR-022 直调真实接口）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class InvitationIT extends ItBase {

    private static final String ORG_ID = "org00000t06";
    private static final Pattern TOKEN_LINK = Pattern.compile("/invite/([A-Za-z0-9_-]{20,})");

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;
    @Autowired InvitationExpiryJob expiryJob;

    private String ownerToken;
    private String memberToken;
    private String outsiderToken;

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
        ItPlans.clear(jdbc);
        jdbc.update("DELETE FROM business_membership");
        jdbc.update("DELETE FROM business_organization_space");
        jdbc.update("DELETE FROM business_organization");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        jdbc.update("DELETE FROM system_auth_config");
        ItAccounts.seedOrganization(mvc, mailBox, jdbc, ORG_ID, "p4-i-owner@example.com", 4);
        ownerToken = ItAccounts.loginEmail(mvc, "p4-i-owner@example.com");
        memberToken = ItAccounts.seedOrgMember(mvc, mailBox, jdbc, ORG_ID, "p4-i-member@example.com", "member");
        outsiderToken = ItAccounts.registerUser(mvc, mailBox, jdbc, "p4-i-outsider@example.com");
    }

    // ===== 邀请-1：单个邀请（72h/库存哈希/pending 幂等复用/已是成员幂等）=====

    @Test
    void 单个邀请72h库存哈希_重复邀请pending幂等复用_已是成员幂等() throws Exception {
        MvcResult created = mvc.perform(post("/api/v1/organizations/" + ORG_ID + "/invitations")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"new-hire@example.com\",\"role\":\"member\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("pending"))
                .andExpect(jsonPath("$.replayed").value(false))
                .andReturn();
        Map<String, Object> row = invitationRow("new-hire@example.com");
        assertThat(row).isNotNull();
        assertThat(row.get("status")).isEqualTo("pending");
        assertThat(((String) row.get("token_hash"))).hasSize(64); // SHA-256 hex（明文不落库）
        java.sql.Timestamp expires = (java.sql.Timestamp) row.get("expires_at");
        long hours = (expires.toInstant().toEpochMilli() - Instant.now().toEpochMilli()) / 3_600_000;
        assertThat(hours).isBetween(70L, 73L); // 72h
        // 邮件链接：/invite/{token}（明文仅入邮件）
        String link = tokenLinkOfMail("new-hire@example.com");
        assertThat(link).isNotBlank();
        String token = tokenOf(link);
        assertThat(DigestUtil.sha256Hex(token)).isEqualTo(row.get("token_hash"));
        // token 明文零落库：邀请表/审计/成员表无明文（日志扫描由代码评审＋DB 扫描承载）
        assertThat(containsRawToken(token)).isFalse();
        // 同邮箱重复邀请 → pending 幂等复用（不建第二行）
        mvc.perform(post("/api/v1/organizations/" + ORG_ID + "/invitations")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"new-hire@example.com\",\"role\":\"member\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.replayed").value(true));
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_organization_invitation WHERE invited_email ="
                                + " 'new-hire@example.com'",
                        Integer.class))
                .isEqualTo(1);
        // 已是成员（active）→ 幂等返回，不建邀请
        mvc.perform(post("/api/v1/organizations/" + ORG_ID + "/invitations")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"p4-i-member@example.com\",\"role\":\"member\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("already_member"));
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_organization_invitation WHERE invited_email ="
                                + " 'p4-i-member@example.com'",
                        Integer.class))
                .isZero();
        // 角色仅 admin/member：owner 邀请产生即拒
        mvc.perform(post("/api/v1/organizations/" + ORG_ID + "/invitations")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"who@example.com\",\"role\":\"owner\"}"))
                .andExpect(status().isBadRequest());
        // member/外部账号创建 → ORG_ACCESS_DENIED
        mvc.perform(post("/api/v1/organizations/" + ORG_ID + "/invitations")
                        .header("Authorization", "Bearer " + memberToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"x@example.com\",\"role\":\"member\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ORG_ACCESS_DENIED"));
    }


    // ===== 邀请-2：CSV 批量（合法＋非法行失败清单；席位满分支归 JSON 路径——F-07 起 pending 不占席，同批 CSV 不会中途撞席）=====

    @Test
    void csv批量逐行生成逐个发信_失败清单列明_席位满JSON路径拒ORG_SEAT_FULL() throws Exception {
        // 席位 4、active 2（owner+member）：合法行全部可建（pending 不占席）；非法行走失败清单
        MockMultipartFile csv = new MockMultipartFile(
                "file",
                "members.csv",
                "text/csv",
                ("mail,role\nalice@example.com,member\nbad-email,member\nbob@example.com,admin\n"
                        + "carol@example.com,member\nalice@example.com,member\n").getBytes());
        MvcResult result = mvc.perform(multipart("/api/v1/organizations/" + ORG_ID + "/invitations")
                        .file(csv)
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk())
                .andReturn();
        String body = result.getResponse().getContentAsString();
        assertThat(body).contains("alice@example.com").contains("bob@example.com")
                .contains("carol@example.com");
        // 失败清单：仅非法行，不静默丢弃
        assertThat(body).contains("bad-email");
        // 已成功部分保留（alice/bob/carol pending），不整批回滚；重复行幂等复用不新建
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_organization_invitation WHERE status ="
                                + " 'pending' AND invited_email IN ('alice@example.com',"
                                + " 'bob@example.com', 'carol@example.com')",
                        Integer.class))
                .isEqualTo(3);
        // 逐个发信（alice/bob/carol 各一封）
        assertThat(mailCount("alice@example.com", "邀请")).isGreaterThanOrEqualTo(1);
        assertThat(mailCount("bob@example.com", "邀请")).isGreaterThanOrEqualTo(1);
        // 全程审计
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM system_audit_event WHERE action ="
                                + " 'invitation.csv_import' AND outcome = 'success'",
                        Integer.class))
                .isEqualTo(1);
        // 席位满分支（F-07：仅按 active 计）——补 2 名 active 成员至 4/4，JSON 新建拒
        seedActiveMember("p4-i-full1@example.com");
        seedActiveMember("p4-i-full2@example.com");
        mvc.perform(post("/api/v1/organizations/" + ORG_ID + "/invitations")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"p4-i-beyond@example.com\",\"role\":\"member\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ORG_SEAT_FULL"));
    }

    // ===== 邀请-5：席位满时创建/接受（pending 保留，扩容后可接受）=====

    @Test
    void 席位满创建与接受均拒ORG_SEAT_FULL_pending保留扩容后可接受() throws Exception {
        // 席位 4：owner+member 占 2；再拉 2 名 active 成员占满
        seedActiveMember("p4-i-full1@example.com");
        seedActiveMember("p4-i-full2@example.com");
        // 被邀邮箱对应的已注册账号（接受方邮箱一致前提）
        String waitlistToken = ItAccounts.registerUser(mvc, mailBox, jdbc, "waitlist@example.com");
        mvc.perform(post("/api/v1/organizations/" + ORG_ID + "/invitations")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"waitlist@example.com\",\"role\":\"member\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ORG_SEAT_FULL"));
        // 人工播种 pending 邀请（模拟席位满前发出的存量邀请），接受被拦且保留 pending
        String token = seedPendingInvitation("waitlist@example.com");
        mvc.perform(post("/api/v1/invitations/" + token + "/accept")
                        .header("Authorization", "Bearer " + waitlistToken))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ORG_SEAT_FULL"));
        assertThat(jdbc.queryForObject(
                        "SELECT status FROM business_organization_invitation WHERE invited_email ="
                                + " 'waitlist@example.com'",
                        String.class))
                .isEqualTo("pending");
        // 固定席位升级：创建 6 席套餐并生成新快照，当前订阅切到新快照。
        ItPlans.insertPlan(jdbc, "pl00000inv06", "organization", java.math.BigDecimal.ZERO,
                "monthly", java.math.BigDecimal.ZERO, java.math.BigDecimal.ZERO, null, 6,
                "active");
        String expandedSnapshot = ItPlans.insertSnapshot(jdbc, "ps00000inv06", "pl00000inv06");
        jdbc.update("UPDATE business_subscription SET plan_snapshot_id = ? WHERE owner_type ="
                + " 'organization' AND owner_id = ? AND status IN ('active','past_due')",
                expandedSnapshot, ORG_ID);
        mvc.perform(post("/api/v1/invitations/" + token + "/accept")
                        .header("Authorization", "Bearer " + waitlistToken))
                .andExpect(status().isOk());
        assertThat(jdbc.queryForObject(
                        "SELECT m.status FROM business_membership m JOIN business_account a ON a.id"
                                + " = m.account_id WHERE a.primary_email = 'waitlist@example.com'",
                        String.class))
                .isEqualTo("active");
    }

    // ===== 邀请-6：列表/重发/撤销/72h 到期；过期 token 接受拒 =====

    @Test
    void 列表四态_重发重置过期幂等_撤销立即revoked_过期token接受拒INVITATION_EXPIRED() throws Exception {
        String token = seedPendingInvitation("expiry@example.com");
        // 列表（四态齐全：补 accepted/expired/revoked 各一）
        seedInvitationState("acc@example.com", "accepted");
        seedInvitationState("exp@example.com", "expired");
        seedInvitationState("rev@example.com", "revoked");
        MvcResult list = mvc.perform(get("/api/v1/organizations/" + ORG_ID + "/invitations")
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk())
                .andReturn();
        String body = list.getResponse().getContentAsString();
        assertThat(body).contains("pending").contains("accepted").contains("expired").contains("revoked");
        // member 不可读列表
        mvc.perform(get("/api/v1/organizations/" + ORG_ID + "/invitations")
                        .header("Authorization", "Bearer " + memberToken))
                .andExpect(status().isForbidden());
        // 重发：重置过期幂等（组织管理侧无次数限制——≤3 仅迁入工具）
        jdbc.update(
                "UPDATE business_organization_invitation SET expires_at = NOW(6) - INTERVAL 1 HOUR"
                        + " WHERE invited_email = 'expiry@example.com'");
        for (int i = 0; i < 5; i++) {
            mvc.perform(post("/api/v1/invitations/" + token + "/resend")
                            .header("Authorization", "Bearer " + ownerToken))
                    .andExpect(status().isOk());
        }
        java.sql.Timestamp expires = (java.sql.Timestamp) invitationRow("expiry@example.com").get("expires_at");
        assertThat(expires.toInstant()).isAfter(Instant.now()); // 已重置 72h
        // 撤销立即 revoked；记录保留不物理删除
        mvc.perform(delete("/api/v1/invitations/" + token)
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("revoked"));
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_organization_invitation WHERE invited_email ="
                                + " 'expiry@example.com'",
                        Integer.class))
                .isEqualTo(1);
        // 已撤销 token 接受拒；非 pending 重发拒
        mvc.perform(post("/api/v1/invitations/" + token + "/accept")
                        .header("Authorization", "Bearer " + outsiderToken))
                .andExpect(status().isConflict());
        mvc.perform(post("/api/v1/invitations/" + token + "/resend")
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isConflict());
        // 72h 到期：读取时惰性兜底置 expired；过期 token 接受拒 INVITATION_EXPIRED
        String stale = seedPendingInvitation("stale@example.com");
        jdbc.update(
                "UPDATE business_organization_invitation SET expires_at = NOW(6) - INTERVAL 73 HOUR"
                        + " WHERE invited_email = 'stale@example.com'");
        mvc.perform(post("/api/v1/invitations/" + stale + "/accept")
                        .header("Authorization", "Bearer " + outsiderToken))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("INVITATION_EXPIRED"));
        assertThat(jdbc.queryForObject(
                        "SELECT status FROM business_organization_invitation WHERE invited_email ="
                                + " 'stale@example.com'",
                        String.class))
                .isEqualTo("expired");
        // token 寻址无命中 → INVITATION_NOT_FOUND
        mvc.perform(post("/api/v1/invitations/nonexistent-token/accept")
                        .header("Authorization", "Bearer " + outsiderToken))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("INVITATION_NOT_FOUND"));
    }

    // ===== 受控落地页（P-7：仅携 token 唤起＋下载引导降级）=====

    @Test
    void 受控落地页携token唤起_无效token404() throws Exception {
        String token = seedPendingInvitation("landing@example.com");
        MvcResult page = mvc.perform(get("/invite/" + token)).andExpect(status().isOk()).andReturn();
        String html = page.getResponse().getContentAsString();
        assertThat(html).contains("uwork://invite?token=" + token); // 唤起仅携 token 不携凭证
        assertThat(html).contains("下载"); // 无客户端环境降级为下载引导
        mvc.perform(get("/invite/bogus-token")).andExpect(status().isNotFound());
    }

    // ===== 装配助手 =====

    // ===== 邀请-7：席位创建校验仅按 active 计（pending 不占席，整改 F-07；§7.11 口径）=====

    @Test
    void 席位创建仅计active成员_pending不占席_满5active仍拒ORG_SEAT_FULL() throws Exception {
        // 席位 4→5：active 2（owner+member）＋2 名新 active＝4；另发 1 封 pending 邀请
        // 固定席位升级：创建 5 席套餐并生成新快照。
        ItPlans.insertPlan(jdbc, "pl00000inv05", "organization", java.math.BigDecimal.ZERO,
                "monthly", java.math.BigDecimal.ZERO, java.math.BigDecimal.ZERO, null, 5,
                "active");
        String expandedSnapshot = ItPlans.insertSnapshot(jdbc, "ps00000inv05", "pl00000inv05");
        jdbc.update("UPDATE business_subscription SET plan_snapshot_id = ? WHERE owner_type ="
                + " 'organization' AND owner_id = ? AND status IN ('active','past_due')",
                expandedSnapshot, ORG_ID);
        seedActiveMember("p4-i-full1@example.com");
        seedActiveMember("p4-i-full2@example.com");
        ItAccounts.registerUser(mvc, mailBox, jdbc, "p4-i-waitlist@example.com");
        mvc.perform(post("/api/v1/organizations/" + ORG_ID + "/invitations")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"p4-i-waitlist@example.com\",\"role\":\"member\"}"))
                .andExpect(status().isOk()); // pending 邀请一封（整改后不占席）
        // F-07 红验：active 4 ＋ pending 1 → 按 active+1 判应成功（现状 active+pending+1 → 409——红）
        mvc.perform(post("/api/v1/organizations/" + ORG_ID + "/invitations")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"p4-i-newcomer@example.com\",\"role\":\"member\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("pending"));
        // 护栏：active 5（补第 3 名 active 成员）→ 新建邀请仍拒 ORG_SEAT_FULL
        seedActiveMember("p4-i-full3@example.com");
        mvc.perform(post("/api/v1/organizations/" + ORG_ID + "/invitations")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"p4-i-beyond@example.com\",\"role\":\"member\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ORG_SEAT_FULL"));
    }
    // ===== 邀请-8：有效 pending 口径（过期未扫描的 pending 不入席位三数；整改 F-08）=====

    @Test
    void 有效pending口径_过期未扫pending不入席位三数() throws Exception {
        // 一封有效 pending（72h 内）＋一封已过期但未被每日任务扫描的 pending
        seedPendingInvitation("fresh@example.com");
        seedPendingInvitation("stale2@example.com");
        jdbc.update(
                "UPDATE business_organization_invitation SET expires_at = NOW(6) - INTERVAL 1 HOUR"
                        + " WHERE invited_email = 'stale2@example.com'");
        // F-08 红验：席位三数第三项按有效 pending 计（expires_at>now）→ 1（现状 2——红）
        mvc.perform(get("/api/v1/organizations/" + ORG_ID)
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.seats.pending_invitations").value(1));
    }

    // ===== 邀请-9：到期每日任务直调（整改 F-08 补实现；§7.4.4 口径；P-6 IT 直调先例）=====

    @Test
    void 到期任务直调_过期pending批量转expired_有效pending不受影响() throws Exception {
        seedPendingInvitation("job-a@example.com");
        seedPendingInvitation("job-b@example.com");
        jdbc.update(
                "UPDATE business_organization_invitation SET expires_at = NOW(6) - INTERVAL 1 HOUR"
                        + " WHERE invited_email IN ('job-a@example.com', 'job-b@example.com')");
        assertThat(expiryJob.expireDue(java.time.Instant.now())).isEqualTo(2);
        assertThat(invitationRow("job-a@example.com").get("status")).isEqualTo("expired");
        assertThat(invitationRow("job-b@example.com").get("status")).isEqualTo("expired");
        // 有效 pending 不被误扫（expires_at>now）
        seedPendingInvitation("job-fresh@example.com");
        assertThat(expiryJob.expireDue(java.time.Instant.now())).isZero();
        assertThat(invitationRow("job-fresh@example.com").get("status")).isEqualTo("pending");
    }

    // ===== 整改 F-12/F-14 红验：发信失败行级隔离与插入回滚（CSV 不中断整批；单邀不留 pending）=====

    @Test
    void 发信失败行级隔离_单邀回滚插入_CSV失败清单不中断整批() throws Exception {
        String mailerToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "p4-i-mailer@example.com");
        try {
            // 注入不可达 SMTP 配置（MailConfigIT 先例）：通道显式失败，不冒充成功
            mvc.perform(put("/api/v1/admin/email-config")
                            .header("Authorization", "Bearer " + mailerToken)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"provider_type\":\"smtp\",\"connection\":{\"provider\":\"custom\","
                                    + "\"host\":\"127.0.0.1\",\"port\":2525,\"security_mode\":\"none\","
                                    + "\"username\":\"smtp-user@example.com\"},"
                                    + "\"credential\":\"it-only-smtp-credential\","
                                    + "\"from_email\":\"sender@mail.invalid\",\"from_display\":\"UWork\"}"))
                    .andExpect(status().isOk());
            // ①JSON 单邀：发信失败 → 502 EMAIL_SEND_FAILED，且插入回滚（无 pending 残留）
            mvc.perform(post("/api/v1/organizations/" + ORG_ID + "/invitations")
                            .header("Authorization", "Bearer " + ownerToken)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"email\":\"mailer-fail@example.com\",\"role\":\"member\"}"))
                    .andExpect(status().isBadGateway())
                    .andExpect(jsonPath("$.code").value("EMAIL_SEND_FAILED"));
            assertThat(jdbc.queryForObject(
                            "SELECT COUNT(*) FROM business_organization_invitation WHERE status = 'pending'"
                                    + " AND invited_email = 'mailer-fail@example.com'",
                            Integer.class))
                    .isZero(); // 整改前：插入已落库不回滚——红
            // ②CSV 三行：第二/三行发信失败 → 第一行同样失败（通道全不可达），三行均入失败清单；
            //   关键断言＝响应 200 不整批中断＋零 pending 残留（整改前：首行异常中断整批——红）
            MockMultipartFile csv = new MockMultipartFile(
                    "file",
                    "mailfail.csv",
                    "text/csv",
                    ("mail,role\nrow-a@example.com,member\nrow-b@example.com,member\n"
                            + "row-c@example.com,member\n").getBytes());
            mvc.perform(multipart("/api/v1/organizations/" + ORG_ID + "/invitations")
                            .file(csv)
                            .header("Authorization", "Bearer " + ownerToken))
                    .andExpect(status().isOk()); // 整改前：502 整批中断——红
            String body = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM business_organization_invitation WHERE status = 'pending'",
                    Integer.class).toString();
            assertThat(body).isEqualTo("0"); // 失败行全部回滚，无半途残留
        } finally {
            jdbc.update("DELETE FROM system_email_config");
        }
    }


    private Map<String, Object> invitationRow(String email) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT * FROM business_organization_invitation WHERE organization_id = ?"
                        + " AND invited_email = ?",
                ORG_ID,
                email);
        return rows.isEmpty() ? null : rows.get(0);
    }

    private String tokenLinkOfMail(String email) {
        for (String body : mailBox.bodies()) {
            if (body != null && body.contains(email) && TOKEN_LINK.matcher(body).find()) {
                Matcher m = TOKEN_LINK.matcher(body);
                return m.find() ? m.group() : null;
            }
        }
        return null;
    }

    private String tokenOf(String link) {
        return link.substring(link.lastIndexOf('/') + 1);
    }

    /** DB 扫描断言：token 明文不落审计/成员表，邀请表仅存 SHA-256（非明文）。 */
    private boolean containsRawToken(String token) {
        Integer auditHits = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE metadata LIKE CONCAT('%', ?, '%')",
                Integer.class, token);
        Integer invitePlain = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_organization_invitation WHERE invited_email LIKE"
                        + " CONCAT('%', ?, '%') OR id LIKE CONCAT('%', ?, '%') OR token_hash = ?",
                Integer.class, token, token, token);
        Integer memberPlain = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_membership WHERE id LIKE CONCAT('%', ?, '%')",
                Integer.class, token);
        return (auditHits != null && auditHits > 0)
                || (invitePlain != null && invitePlain > 0)
                || (memberPlain != null && memberPlain > 0);
    }

    private long mailCount(String email, String keyword) {
        return mailBox.bodies().stream()
                .filter(b -> b != null && b.contains(email) && b.contains(keyword))
                .count();
    }

    /** 播种 pending 邀请并返回明文 token（库存仅哈希）。 */
    private String seedPendingInvitation(String email) {
        String token = "it-tok-" + email.hashCode() + "-" + System.nanoTime();
        jdbc.update(
                "INSERT INTO business_organization_invitation (id, organization_id, invited_email,"
                        + " role, token_hash, invited_by, expires_at, status) VALUES (?, ?, ?,"
                        + " 'member', ?, (SELECT owner_account_id FROM business_organization WHERE id"
                        + " = ?), NOW(6) + INTERVAL 72 HOUR, 'pending')",
                "ip" + DigestUtil.md5Hex(email).substring(0, 9),
                ORG_ID,
                email,
                DigestUtil.sha256Hex(token),
                ORG_ID);
        return token;
    }

    private void seedInvitationState(String email, String state) {
        jdbc.update(
                "INSERT INTO business_organization_invitation (id, organization_id, invited_email,"
                        + " role, token_hash, invited_by, expires_at, status) VALUES (?, ?, ?,"
                        + " 'member', ?, (SELECT owner_account_id FROM business_organization WHERE id"
                        + " = ?), NOW(6) + INTERVAL 72 HOUR, ?)",
                "iv" + DigestUtil.md5Hex(email + state).substring(0, 9),
                ORG_ID,
                email,
                DigestUtil.sha256Hex("state-" + email),
                ORG_ID,
                state);
    }

    private void seedActiveMember(String email) throws Exception {
        ItAccounts.seedOrgMember(mvc, mailBox, jdbc, ORG_ID, email, "member");
    }
}
