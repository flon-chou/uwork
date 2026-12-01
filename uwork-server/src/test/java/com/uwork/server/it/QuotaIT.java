package com.uwork.server.it;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import com.uwork.server.commerce.billing.service.GuardService;
import com.uwork.server.common.ShortId;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.common.ApiException;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.Base64;
import java.util.List;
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

/** 成员月度额度配置面（计划 T05：额度-1~4＋生效时机＋申请邮件＋分账回归；US-ENT-08）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class QuotaIT extends ItBase {

    private static final String ORG_ID = "org00000t10";
    private static final String SPACE_ID = "spc00000t10";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;
    @Autowired com.uwork.server.commerce.billing.service.GuardService guard;

    private String ownerToken;
    private String adminToken;
    private String memberToken;
    private String outsiderToken;
    private String memberId;
    private String period;

    @BeforeEach
    void setup() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_settle_batch");
        jdbc.update("DELETE FROM business_gateway_call_record");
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
        jdbc.update("DELETE FROM business_model_price");
        seedPrice("deepseek-chat");
        com.uwork.server.it.support.GatewayProvision.seedReadinessFixture(jdbc, "deepseek-chat");
        seedLot("lot00000q01", "300");
        ItAccounts.seedOrganization(mvc, mailBox, jdbc, ORG_ID, "p4-q-owner@example.com", 5);
        ownerToken = ItAccounts.loginEmail(mvc, "p4-q-owner@example.com");
        adminToken = ItAccounts.seedOrgMember(mvc, mailBox, jdbc, ORG_ID, "p4-q-admin@example.com", "admin");
        memberToken = ItAccounts.seedOrgMember(mvc, mailBox, jdbc, ORG_ID, "p4-q-member@example.com", "member");
        outsiderToken = ItAccounts.registerUser(mvc, mailBox, jdbc, "p4-q-outsider@example.com");
        memberId = accountId("p4-q-member@example.com");
        period = DateTimeFormatter.ofPattern("yyyy-MM").format(Instant.now().atZone(ZoneOffset.UTC));
        jdbc.update(
                "INSERT INTO business_organization_space (id, organization_id, name, created_by)"
                        + " VALUES (?, ?, '团队空间', (SELECT owner_account_id FROM"
                        + " business_organization WHERE id = ?))",
                SPACE_ID,
                ORG_ID,
                ORG_ID);
        registerDeviceWith(memberToken);
    }

    // ===== 额度-1：配置/变更额度（硬上限、即时可见、无效载荷拒、权限）=====

    @Test
    void 配置与变更额度即时可见_负值与低于已用拒_权限边界() throws Exception {
        setQuota(ownerToken, memberId, "10000", null)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.quota_credits").value(10000));
        // GET 即时可见（owner/admin）
        mvc.perform(get("/api/v1/organizations/" + ORG_ID + "/quota")
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.period").value(period));
        MvcResult list = mvc.perform(get("/api/v1/organizations/" + ORG_ID + "/quota")
                        .header("Authorization", "Bearer " + adminToken))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(list.getResponse().getContentAsString()).contains(memberId).contains("10000");
        // 负值 → ORG_QUOTA_INVALID
        setQuota(ownerToken, memberId, "-5", null)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("ORG_QUOTA_INVALID"));
        // 非数字 → ORG_QUOTA_INVALID
        setQuota(ownerToken, memberId, "abc", null)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("ORG_QUOTA_INVALID"));
        // 降低不得低于已用（CHECK used≤quota，§5.9）
        jdbc.update(
                "UPDATE business_organization_member_quota SET used_credits = 10 WHERE"
                        + " organization_id = ? AND account_id = ? AND period = ?",
                ORG_ID,
                memberId,
                period);
        setQuota(ownerToken, memberId, "5", null)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("ORG_QUOTA_INVALID"));
        setQuota(ownerToken, memberId, "10", null).andExpect(status().isOk()); // 恰等于已用允许
        // member/外部账号拒；目标非成员拒
        setQuota(memberToken, memberId, "999", null)
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ORG_ACCESS_DENIED"));
        setQuota(outsiderToken, memberId, "999", null)
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ORG_ACCESS_DENIED"));
        setQuota(ownerToken, "nonexistent", "999", null)
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("ORG_MEMBER_NOT_FOUND"));
        // 非法 period → ORG_QUOTA_INVALID
        setQuota(ownerToken, memberId, "100", "2026-13")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("ORG_QUOTA_INVALID"));
    }

    // ===== 额度-2：生效时机——变更保存后新轮守卫立即按新值（非仅保存成功）=====

    @Test
    void 列表含未配置额度成员_首配入口不丢失_整改F27() throws Exception {
        // 红因（整改 F-27）：list 仅内连额度表——未配置成员不出现，控制台无首配入口；
        // 目标语义＝从成员表左连，全部 active 成员带额度态（未配置 0），PUT 首配可达
        MvcResult list = mvc.perform(get("/api/v1/organizations/" + ORG_ID + "/quota")
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk())
                .andReturn();
        String body = list.getResponse().getContentAsString();
        // owner/admin/member 三个 active 成员全部在列，未配置额度/已用均为 0
        assertThat(body).contains("p4-q-owner@example.com");
        assertThat(body).contains("p4-q-admin@example.com");
        assertThat(body).contains(memberId);
        MvcResult parsed = mvc.perform(get("/api/v1/organizations/" + ORG_ID + "/quota")
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.members.length()").value(3))
                .andExpect(jsonPath("$.members[?(@.email=='p4-q-member@example.com')].quota_credits")
                        .value(0.0))
                .andExpect(jsonPath("$.members[?(@.email=='p4-q-admin@example.com')].used_credits")
                        .value(0.0))
                .andReturn();
        assertThat(parsed.getResponse().getContentAsString()).contains(period);
        // 左连语义下 PUT 首配仍即时可见（回归半边）
        setQuota(ownerToken, memberId, "500", null).andExpect(status().isOk());
        mvc.perform(get("/api/v1/organizations/" + ORG_ID + "/quota")
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.members.length()").value(3))
                .andExpect(jsonPath("$.members[?(@.account_id=='" + memberId + "')].quota_credits")
                        .value(500.0));
    }

    @Test
    void 额度变更保存后新轮守卫立即生效() throws Exception {
        setQuota(ownerToken, memberId, "10000", null).andExpect(status().isOk());
        precheck(memberToken, "reply-q1", SPACE_ID).andExpect(status().isOk());
        assertThat(guard.admitCall("reply-q1", "req-q1").should_stop()).isFalse();
        // 配额降为 0（used=0 允许）→ 新轮立即按新配置拒绝（生效时机必测）
        setQuota(ownerToken, memberId, "0", null).andExpect(status().isOk());
        precheck(memberToken, "reply-q2", SPACE_ID).andExpect(status().isOk());
        assertThatThrownBy(() -> guard.admitCall("reply-q2", "req-q2"))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> assertThat(((ApiException) e).code())
                        .isEqualTo("BILLING_QUOTA_EXCEEDED"));
    }

    // ===== 额度-3：成员余量零组织有余额 → QUOTA_EXCEEDED；申请→管理员邮件＋审计 =====

    @Test
    void 成员余量零组织有余额_QUOTA_EXCEEDED_申请邮件通知全部管理员() throws Exception {
        setQuota(ownerToken, memberId, "0", null).andExpect(status().isOk());
        precheck(memberToken, "reply-q3", SPACE_ID).andExpect(status().isOk());
        assertThatThrownBy(() -> guard.admitCall("reply-q3", "req-q3"))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> assertThat(((ApiException) e).code())
                        .isEqualTo("BILLING_QUOTA_EXCEEDED"));
        // 申请额度：邮件通知全部 owner/admin＋审计；不自动调额
        int mailsBefore = mailBox.bodies().size();
        mvc.perform(post("/api/v1/organizations/" + ORG_ID + "/quota/requests")
                        .header("Authorization", "Bearer " + memberToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reason\":\"项目冲刺需要\"}"))
                .andExpect(status().isOk());
        long applyMails = mailBox.bodies().stream()
                .filter(b -> b != null && b.contains("申请调整组织月度额度")
                        && (b.contains("p4-q-owner@example.com")
                                || b.contains("p4-q-admin@example.com")))
                .count();
        assertThat(applyMails).isEqualTo(2); // owner＋admin 各一封
        assertThat(mailBox.bodies().size()).isEqualTo(mailsBefore + 2);
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM system_audit_event WHERE action = 'quota.request'",
                        Integer.class))
                .isEqualTo(1);
        assertThat(quotaOf(memberId)).isEqualByComparingTo("0"); // 处置不自动调额
    }

    // ===== 额度-4：组织余额零、成员余量有 → INSUFFICIENT_CREDIT =====

    @Test
    void 组织余额零成员余量有_INSUFFICIENT_CREDIT() throws Exception {
        setQuota(ownerToken, memberId, "10000", null).andExpect(status().isOk());
        jdbc.update("UPDATE business_credit_lot SET remaining = 0 WHERE id = 'lot00000q01'");
        precheck(memberToken, "reply-q4", SPACE_ID).andExpect(status().isOk());
        assertThatThrownBy(() -> guard.admitCall("reply-q4", "req-q4"))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> assertThat(((ApiException) e).code())
                        .isEqualTo("BILLING_INSUFFICIENT_CREDIT"));
    }

    // ===== 分账回归：个人空间消耗不参与组织预检/不动组织额度行 =====

    @Test
    void 个人消耗不动组织额度行() throws Exception {
        setQuota(ownerToken, memberId, "100", null).andExpect(status().isOk());
        // 个人批次＋个人空间轮（space 不在组织空间表 → 个人主体）
        seedPersonalLot(memberId, "50");
        precheck(memberToken, "reply-q5", "spcpersonal5").andExpect(status().isOk());
        assertThat(guard.admitCall("reply-q5", "req-q5").should_stop()).isFalse();
        assertThat(quotaUsedOf(memberId)).isEqualByComparingTo("0");
    }

    // ===== 装配助手 =====

    private org.springframework.test.web.servlet.ResultActions setQuota(
            String token, String targetId, String credits, String periodValue) throws Exception {
        String body = "{\"account_id\":\"" + targetId + "\",\"quota_credits\":\"" + credits + "\""
                + (periodValue == null ? "" : ",\"period\":\"" + periodValue + "\"") + "}";
        return mvc.perform(put("/api/v1/organizations/" + ORG_ID + "/quota")
                .header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content(body));
    }

    private org.springframework.test.web.servlet.ResultActions precheck(
            String token, String replyId, String spaceId) throws Exception {
        return mvc.perform(post("/api/v1/billing/rounds")
                .header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"reply_id\":\"" + replyId + "\",\"session_id\":\"sess-" + replyId + "\",\"space_id\":\"" + spaceId
                        + "\",\"model_id\":\"deepseek-chat\"}"));
    }

    private void registerDeviceWith(String access) throws Exception {
        java.security.KeyPairGenerator generator = java.security.KeyPairGenerator.getInstance("Ed25519");
        byte[] der = generator.generateKeyPair().getPublic().getEncoded();
        mvc.perform(post("/api/v1/devices")
                        .header("Authorization", "Bearer " + access)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"p4-q-dev\",\"platform\":\"darwin\","
                                + "\"public_key\":\"" + Base64.getEncoder().encodeToString(der) + "\","
                                + "\"public_key_fingerprint\":\""
                                + cn.hutool.crypto.digest.DigestUtil.sha256Hex(der) + "\"}"))
                .andExpect(status().isOk());
    }

    private java.math.BigDecimal quotaOf(String accountId) {
        return jdbc.queryForObject(
                "SELECT quota_credits FROM business_organization_member_quota WHERE organization_id"
                        + " = ? AND account_id = ? AND period = ?",
                java.math.BigDecimal.class,
                ORG_ID,
                accountId,
                period);
    }

    private java.math.BigDecimal quotaUsedOf(String accountId) {
        return jdbc.queryForObject(
                "SELECT used_credits FROM business_organization_member_quota WHERE organization_id"
                        + " = ? AND account_id = ? AND period = ?",
                java.math.BigDecimal.class,
                ORG_ID,
                accountId,
                period);
    }

    private void seedLot(String lotId, String amount) {
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount,"
                        + " remaining, rate_snapshot) VALUES (?, 'organization', ?, 'purchase', ?,"
                        + " ?, '{}')",
                lotId,
                ORG_ID,
                amount,
                amount);
    }

    private void seedPersonalLot(String ownerId, String amount) {
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount,"
                        + " remaining, rate_snapshot) VALUES ('lot00000q02', 'account', ?,"
                        + " 'purchase', ?, ?, '{}')",
                ownerId,
                amount,
                amount);
    }

    private String accountId(String email) {
        List<String> ids =
                jdbc.query(
                        "SELECT id FROM business_account WHERE primary_email = ?",
                        (rs, i) -> rs.getString(1),
                        email);
        if (ids.isEmpty()) {
            throw new IllegalStateException("账号未播种：" + email);
        }
        return ids.get(0);
    }

    private void seedPrice(String modelId) {
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok,"
                        + " min_charge_credits, effective_from) VALUES (?, ?, 'deepseek', 0, 1, '1.7',"
                        + " '5.1', '0.17', '2.0', 0.1, '2026-01-01 00:00:00')",
                ShortId.next(),
                modelId);
    }
}
