package com.uwork.server.it;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import com.uwork.server.commerce.billing.service.RoundService;
import com.uwork.server.common.ShortId;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.hutool.crypto.digest.DigestUtil;
import java.util.Base64;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

/** 组织实体与信息面（计划 T02：组织-2/3/4；ADR-022 直调真实接口）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class OrganizationIT extends ItBase {

    private static final String ORG_ID = "org00000t01";
    private static final String SPACE_ID = "spc00000t01";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;
    @Autowired com.uwork.server.commerce.billing.service.RoundService roundService;

    private String ownerToken;
    private String memberToken;
    private String outsiderToken;
    private String operatorToken;
    private final AtomicInteger seq = new AtomicInteger();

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
        jdbc.update("DELETE FROM business_model_price");
        seedPrice("deepseek-chat", 1, "1.7", "5.1", "0.17", "2.0");
        com.uwork.server.it.support.GatewayProvision.seedReadinessFixture(jdbc, "deepseek-chat");
        ItAccounts.seedOrganization(mvc, mailBox, jdbc, ORG_ID, "p4-org-owner@example.com", 3);
        ownerToken = ItAccounts.loginEmail(mvc, "p4-org-owner@example.com");
        memberToken =
                ItAccounts.seedOrgMember(
                        mvc, mailBox, jdbc, ORG_ID, "p4-org-member@example.com", "member");
        outsiderToken = ItAccounts.registerUser(mvc, mailBox, jdbc, "p4-outsider@example.com");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "p4-operator@example.com");
        jdbc.update(
                "INSERT INTO business_organization_space (id, organization_id, name, created_by)"
                        + " VALUES (?, ?, '团队空间', (SELECT id FROM business_account"
                        + " WHERE primary_email = 'p4-org-owner@example.com'))",
                SPACE_ID,
                ORG_ID);
    }

    // ===== 组织-3：suspended 组织预检拒绝（方案 A，红验先行）＋ restore ＋ 已停止轮不复活 =====

    @Test
    void suspended组织预检即拒restore后新轮可预检已停止轮不复活() throws Exception {
        registerDeviceWith(ownerToken);
        precheck("reply-p4-1", SPACE_ID, "deepseek-chat").andExpect(status().isOk());
        // 置 suspended（经 Q-1 登记的运营端点）
        mvc.perform(post("/api/v1/admin/organizations/" + ORG_ID + "/suspend")
                        .header("Authorization", "Bearer " + operatorToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("suspended"));
        // 红验先行（2026-11-22）：resolveSubject 原未读组织状态，suspended 后预检现放行 →
        // 目标断言「预检 403 BILLING_SUBJECT_SUSPENDED」先红后绿（方案 A：主体解析即读组织状态）
        precheck("reply-p4-1", SPACE_ID, "deepseek-chat")
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("BILLING_SUBJECT_SUSPENDED"));
        precheck("reply-p4-2", SPACE_ID, "deepseek-chat")
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("BILLING_SUBJECT_SUSPENDED"));
        Integer rowsDuringSuspension = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_settle_batch", Integer.class);
        assertThat(rowsDuringSuspension).isEqualTo(1); // 暂停期间不新开轮（原 reply 行仍在）
        // restore：新轮可预检
        mvc.perform(post("/api/v1/admin/organizations/" + ORG_ID + "/restore")
                        .header("Authorization", "Bearer " + operatorToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("active"));
        precheck("reply-p4-2", SPACE_ID, "deepseek-chat").andExpect(status().isOk());
        // 已停止轮不复活：旧轮到期扫描封账后，restore 也不重开
        jdbc.update(
                "UPDATE business_settle_batch SET expires_at = '2020-01-01 00:00:00'"
                        + " WHERE reply_id = 'reply-p4-1'");
        roundService.sweepExpired();
        precheck("reply-p4-1", SPACE_ID, "deepseek-chat").andExpect(status().isConflict());
        // 暂停/恢复均写 operator 审计
        Integer auditRows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action IN"
                        + " ('organization.suspend','organization.restore') AND actor_type = 'operator'",
                Integer.class);
        assertThat(auditRows).isEqualTo(2);
    }

    // ===== 组织-2：信息维护（owner/admin 改名/补信用代码＋审计前后值；member/外部拒）=====

    @Test
    void owner改组织信息审计前后值_member与外部账号ORG_ACCESS_DENIED() throws Exception {
        String nameBefore = jdbc.queryForObject(
                "SELECT name FROM business_organization WHERE id = ?", String.class, ORG_ID);
        mvc.perform(patch("/api/v1/organizations/" + ORG_ID)
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"改名后组织\",\"credit_code\":\"91330100MA2TEST01\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.name").value("改名后组织"))
                .andExpect(jsonPath("$.credit_code").value("91330100MA2TEST01"));
        assertThat(jdbc.queryForObject(
                "SELECT name FROM business_organization WHERE id = ?", String.class, ORG_ID))
                .isEqualTo("改名后组织");
        // 审计前后值（元数据级 metadata 含 before/after）
        Map<String, Object> audit = jdbc.queryForMap(
                "SELECT actor_type, actor_id, metadata FROM system_audit_event"
                        + " WHERE action = 'organization.update' AND outcome = 'success'");
        assertThat(audit.get("actor_type")).isEqualTo("account");
        String metadata = String.valueOf(audit.get("metadata"));
        assertThat(metadata).contains(nameBefore).contains("改名后组织");
        // member 与外部账号 PATCH → ORG_ACCESS_DENIED
        mvc.perform(patch("/api/v1/organizations/" + ORG_ID)
                        .header("Authorization", "Bearer " + memberToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"越权改名\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ORG_ACCESS_DENIED"));
        mvc.perform(patch("/api/v1/organizations/" + ORG_ID)
                        .header("Authorization", "Bearer " + outsiderToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"外部改名\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ORG_ACCESS_DENIED"));
        assertThat(jdbc.queryForObject(
                "SELECT name FROM business_organization WHERE id = ?", String.class, ORG_ID))
                .isEqualTo("改名后组织");
    }

    @Test
    void 组织名非法ORG_NAME_INVALID() throws Exception {
        mvc.perform(patch("/api/v1/organizations/" + ORG_ID)
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("ORG_NAME_INVALID"));
        mvc.perform(patch("/api/v1/organizations/" + ORG_ID)
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"" + "长".repeat(129) + "\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("ORG_NAME_INVALID"));
        mvc.perform(patch("/api/v1/organizations/" + ORG_ID)
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"含\\u0000控制符\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("ORG_NAME_INVALID"));
    }

    // ===== 组织-4：GET 组织详情（席位三数）＋ GET /me/organization（归属/角色/授权集摘要）=====

    @Test
    void 组织详情席位三数_me组织归属角色与授权集摘要_无归属空响应() throws Exception {
        // pending 邀请一封（席位三数第三项；T04 才有邀请端点，此处播种行）
        jdbc.update(
                "INSERT INTO business_organization_invitation (id, organization_id, invited_email,"
                        + " role, token_hash, invited_by, expires_at, status) VALUES"
                        + " ('inv00000t01', ?, 'pending@example.com', 'member', ?,"
                        + " (SELECT id FROM business_account WHERE primary_email ="
                        + " 'p4-org-owner@example.com'), NOW(6) + INTERVAL 72 HOUR, 'pending')",
                ORG_ID,
                DigestUtil.sha256Hex("p4-it-token-" + seq.incrementAndGet()));
        // 授权模型集（member 不可读 policy 端点，经 /me/organization 摘要下发——Q-1）
        jdbc.update(
                "INSERT INTO business_organization_policy (organization_id, allowed_model_ids)"
                        + " VALUES (?, '[\"deepseek-chat\"]')",
                ORG_ID);
        // owner 视角：组织详情＋席位三数（总量 3 / active 已用 2 / pending 邀请 1）
        mvc.perform(get("/api/v1/organizations/" + ORG_ID)
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(ORG_ID))
                .andExpect(jsonPath("$.status").value("active"))
                .andExpect(jsonPath("$.seats.total").value(3))
                .andExpect(jsonPath("$.seats.active_used").value(2))
                .andExpect(jsonPath("$.seats.pending_invitations").value(1));
        // member 视角：详情可读（席位三数）；/me/organization 带归属/角色/授权集
        mvc.perform(get("/api/v1/organizations/" + ORG_ID)
                        .header("Authorization", "Bearer " + memberToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.seats.total").value(3));
        MvcResult me = mvc.perform(get("/api/v1/me/organization")
                        .header("Authorization", "Bearer " + memberToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.organization.id").value(ORG_ID))
                .andExpect(jsonPath("$.role").value("member"))
                .andReturn();
        assertThat(me.getResponse().getContentAsString()).contains("deepseek-chat");
        // owner 视角角色
        mvc.perform(get("/api/v1/me/organization")
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.role").value("owner"));
        // 无归属账号：空响应（organization 为 null）
        mvc.perform(get("/api/v1/me/organization")
                        .header("Authorization", "Bearer " + outsiderToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.organization").doesNotExist())
                .andExpect(jsonPath("$.role").doesNotExist());
        // 非成员读组织详情 → ORG_ACCESS_DENIED
        mvc.perform(get("/api/v1/organizations/" + ORG_ID)
                        .header("Authorization", "Bearer " + outsiderToken))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ORG_ACCESS_DENIED"));
    }
    @Test
    void 组织订阅卡返回不可变快照完整商品要素且不随当前套餐编辑变化() throws Exception {
        String planId = "pl00000orgsn";
        ItPlans.insertPlan(jdbc, planId, "organization", new java.math.BigDecimal("77"),
                "yearly", new java.math.BigDecimal("1200"), new java.math.BigDecimal("80"), 45, 4,
                "active");
        String snapshotId = ItPlans.insertSnapshot(jdbc, "ps00000orgsn", planId);
        jdbc.update("UPDATE business_subscription SET plan_snapshot_id = ? WHERE owner_type ="
                + " 'organization' AND owner_id = ? AND status IN ('active','past_due')",
                snapshotId, ORG_ID);
        jdbc.update("UPDATE business_plan SET name = '当前已改', credits_included = 9999,"
                + " bonus_credits = 999, validity_days = 1, seat_count = 9,"
                + " config_version = config_version + 1 WHERE id = ?", planId);

        mvc.perform(get("/api/v1/organizations/" + ORG_ID + "/subscription")
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.plan_snapshot_id").value(snapshotId))
                .andExpect(jsonPath("$.plan_id").value(planId))
                .andExpect(jsonPath("$.code").value("it-" + planId))
                .andExpect(jsonPath("$.name").value("IT套餐-" + planId))
                .andExpect(jsonPath("$.credits_included").value(1200))
                .andExpect(jsonPath("$.bonus_credits").value(80))
                .andExpect(jsonPath("$.validity_days").value(45))
                .andExpect(jsonPath("$.seat_count").value(4))
                .andExpect(jsonPath("$.currency").value("CNY"));
    }

    // ===== 整改 F-10 红验：订阅读取空态语义（§5.3 整改登记）=====

    @Test
    void 订阅空态语义_存续态canceled订阅返回200_从未订阅404ORG_SUBSCRIPTION_NOT_FOUND() throws Exception {
        // ①存续态：active 订阅翻转为 canceled → GET subscription 返回最新行（canceled 卡）
        jdbc.update(
                "UPDATE business_subscription SET status = 'canceled', auto_renew = 0"
                        + " WHERE owner_type = 'organization' AND owner_id = ?",
                ORG_ID);
        mvc.perform(get("/api/v1/organizations/" + ORG_ID + "/subscription")
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("canceled"))
                .andExpect(jsonPath("$.period_end").isNotEmpty());
        // ②从未订阅组织：运营建组织（无任何订阅行）→ 404 ORG_SUBSCRIPTION_NOT_FOUND
        String outsiderId = jdbc.queryForObject(
                "SELECT id FROM business_account WHERE primary_email = ?",
                String.class,
                "p4-outsider@example.com");
        mvc.perform(post("/api/v1/admin/organizations")
                        .header("Authorization", "Bearer " + operatorToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"\u65e0\u8ba2\u9605\u7ec4\u7ec7\",\"owner_account_id\":\"" + outsiderId + "\"}"))
                .andExpect(status().isOk());
        String emptyOrgId = jdbc.queryForObject(
                "SELECT id FROM business_organization WHERE owner_account_id = ?",
                String.class,
                outsiderId);
        mvc.perform(get("/api/v1/organizations/" + emptyOrgId + "/subscription")
                        .header("Authorization", "Bearer " + outsiderToken))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("ORG_SUBSCRIPTION_NOT_FOUND"));
    }


    // ===== 装配助手（形制沿 RoundIT）=====

    private org.springframework.test.web.servlet.ResultActions precheck(
            String replyId, String spaceId, String modelId) throws Exception {
        return mvc.perform(post("/api/v1/billing/rounds")
                .header("Authorization", "Bearer " + ownerToken)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"reply_id\":\"" + replyId + "\",\"session_id\":\"sess-" + replyId + "\",\"space_id\":\"" + spaceId
                        + "\",\"model_id\":\"" + modelId + "\"}"));
    }

    private void registerDeviceWith(String access) throws Exception {
        java.security.KeyPairGenerator generator = java.security.KeyPairGenerator.getInstance("Ed25519");
        byte[] der = generator.generateKeyPair().getPublic().getEncoded();
        mvc.perform(post("/api/v1/devices")
                        .header("Authorization", "Bearer " + access)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"p4-org-dev\",\"platform\":\"darwin\","
                                + "\"public_key\":\"" + Base64.getEncoder().encodeToString(der) + "\","
                                + "\"public_key_fingerprint\":\"" + DigestUtil.sha256Hex(der) + "\"}"))
                .andExpect(status().isOk());
    }

    private void seedPrice(
            String modelId, int rateVersion, String in, String out, String cacheRead, String cacheWrite) {
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok, min_charge_credits,"
                        + " effective_from) VALUES (?, ?, 'deepseek', 0, ?, ?, ?, ?, ?, 0.1,"
                        + " '2026-01-01 00:00:00')",
                ShortId.next(),
                modelId,
                rateVersion,
                in,
                out,
                cacheRead,
                cacheWrite);
    }
}
