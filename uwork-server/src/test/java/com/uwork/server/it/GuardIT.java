package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.uwork.server.api.ApiException;
import com.uwork.server.billing.GuardService;
import com.uwork.server.billing.dto.GuardVerdict;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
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

/** 统一守卫与耗尽语义（§5.5.2-4/5）：零余额/零额度拒绝、在途观测压低、停止不复活、frozen 不可绕过。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class GuardIT extends ItBase {

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired GuardService guard;
    @Autowired com.uwork.server.mail.DevLogMailSender mailBox;

    private String accessToken;
    private String accountId;

    @BeforeEach
    void setup() throws Exception {
        jdbc.update("DELETE FROM system_auth_config");
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_settle_batch");
        jdbc.update("DELETE FROM business_gateway_call_record");
        jdbc.update("DELETE FROM business_gateway_token");
        jdbc.update("DELETE FROM business_device");
        jdbc.update("DELETE FROM business_credit_ledger_entry");
        jdbc.update("DELETE FROM business_credit_lot");
        jdbc.update("DELETE FROM business_organization_member_quota");
        jdbc.update("DELETE FROM business_billing_subject");
        jdbc.update("DELETE FROM business_organization_policy");
        jdbc.update("DELETE FROM business_membership");
        jdbc.update("DELETE FROM business_organization_space");
        jdbc.update("DELETE FROM business_organization");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        jdbc.update("DELETE FROM business_model_price");
        accessToken = ItAccounts.registerAndLogin(mvc, mailBox, "guard-user@example.com");
        accountId = jdbc.queryForObject("SELECT id FROM business_account", String.class);
        seedPrice();
        registerDeviceAndPrecheck("reply-g1");
    }

    @Test
    void 零余额拒绝_insufficient_credit() {
        // 无 lot：有效余额 0
        assertThatThrownBy(() -> guard.admitCall("reply-g1", "req-g-1"))
                .isInstanceOf(ApiException.class)
                .hasMessageContaining("有效余额")
                .satisfies(e -> assertThat(((ApiException) e).code())
                        .isEqualTo("BILLING_INSUFFICIENT_CREDIT"));
        // 耗尽即标停：充值后旧轮不复活
        seedLot("account", accountId, "100");
        assertThatThrownBy(() -> guard.admitCall("reply-g1", "req-g-2"))
                .isInstanceOf(ApiException.class)
                .hasMessageContaining("已停止");
        String stopReason = jdbc.queryForObject(
                "SELECT stop_reason FROM business_settle_batch WHERE reply_id = 'reply-g1'", String.class);
        assertThat(stopReason).isEqualTo("credit_exhausted");
    }

    @Test
    void 在途观测压低有效余额影响新准入() {
        seedLot("account", accountId, "100");
        // 另一轮在途应计 60：有效余额 40 → 可准入
        seedInflightCall("reply-other", "req-inflight-1", "60");
        GuardVerdict verdict = guard.admitCall("reply-g1", "req-g-3");
        assertThat(verdict.should_stop()).isFalse();
        assertThat(verdict.effective_balance().compareTo(new BigDecimal("40"))).isZero();

        // 在途合计 100：有效余额 0 → 拒绝
        seedInflightCall("reply-other", "req-inflight-2", "40");
        assertThatThrownBy(() -> guard.admitCall("reply-g1", "req-g-4"))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> assertThat(((ApiException) e).code())
                        .isEqualTo("BILLING_INSUFFICIENT_CREDIT"));
    }

    @Test
    void observe触发停止且估算误触不自动重开() {
        seedLot("account", accountId, "100");
        seedInflightCall("reply-g1", "req-g-5", "0");
        GuardVerdict verdict = guard.observe("reply-g1", "req-g-5", new BigDecimal("100"));
        assertThat(verdict.should_stop()).isTrue();
        assertThat(verdict.stop_reason()).isEqualTo("credit_exhausted");
        // 充值（新 lot）不复活已停止旧轮
        seedLot("account", accountId, "200");
        assertThatThrownBy(() -> guard.admitCall("reply-g1", "req-g-6"))
                .isInstanceOf(ApiException.class)
                .hasMessageContaining("已停止");
        // 充值后观测重新评估不再报耗尽，但库内停止位不清除（误触停止不自动重开旧轮）
        GuardVerdict again = guard.observe("reply-g1", "req-g-5", new BigDecimal("50"));
        assertThat(again.should_stop()).isFalse();
        String persisted = jdbc.queryForObject(
                "SELECT stop_reason FROM business_settle_batch WHERE reply_id = 'reply-g1'", String.class);
        assertThat(persisted).isEqualTo("credit_exhausted");
    }

    @Test
    void frozen主体拒绝且换replyId不可绕过() throws Exception {
        seedLot("account", accountId, "100");
        jdbc.update(
                "UPDATE business_billing_subject SET status = 'frozen' WHERE owner_type = 'account'"
                        + " AND owner_id = ?",
                accountId);
        assertThatThrownBy(() -> guard.admitCall("reply-g1", "req-g-7"))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> assertThat(((ApiException) e).code())
                        .isEqualTo("BILLING_SUBJECT_SUSPENDED"));
        // 换 reply_id（新预检）同样被主体状态拦截
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .post("/api/v1/billing/rounds")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reply_id\":\"reply-g2\",\"space_id\":\"spc000000003\","
                                + "\"model_id\":\"model-a\"}"))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.status()
                        .isForbidden());
    }

    @Test
    void 组织零成员额度拒绝_quota_exceeded() throws Exception {
        seedOrganizationRoundWithQuota("10000", "10000");
        seedLot("organization", "org000000001", "500");
        assertThatThrownBy(() -> guard.admitCall("reply-org", "req-org-1"))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> assertThat(((ApiException) e).code())
                        .isEqualTo("BILLING_QUOTA_EXCEEDED"));
    }

    @Test
    void 组织成员额度未覆盖一次最低费拒绝() throws Exception {
        // 额度余量 0.05 < 最低费 0.1 → 拒绝（§5.5.2-4 未覆盖一次最低费）
        seedOrganizationRoundWithQuota("10000", "9999.95");
        seedLot("organization", "org000000001", "500");
        assertThatThrownBy(() -> guard.admitCall("reply-org", "req-org-2"))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> assertThat(((ApiException) e).code())
                        .isEqualTo("BILLING_QUOTA_EXCEEDED"));
    }

    private void registerDeviceAndPrecheck(String replyId) throws Exception {
        java.security.KeyPairGenerator generator = java.security.KeyPairGenerator.getInstance("Ed25519");
        byte[] der = generator.generateKeyPair().getPublic().getEncoded();
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .post("/api/v1/devices")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"guard-dev\",\"platform\":\"darwin\",\"public_key\":\""
                                + java.util.Base64.getEncoder().encodeToString(der)
                                + "\",\"public_key_fingerprint\":\""
                                + cn.hutool.crypto.digest.DigestUtil.sha256Hex(der) + "\"}"))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.status()
                        .isOk());
        precheck(replyId, "spc000000002");
    }

    private void precheck(String replyId, String spaceId) throws Exception {
        MvcResult result = mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .post("/api/v1/billing/rounds")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reply_id\":\"" + replyId + "\",\"space_id\":\"" + spaceId
                                + "\",\"model_id\":\"model-a\"}"))
                .andReturn();
        if (result.getResponse().getStatus() != 200) {
            throw new IllegalStateException("预检失败：" + result.getResponse().getContentAsString());
        }
    }

    private void seedPrice() {
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok, min_charge_credits,"
                        + " effective_from) VALUES ('prc00000000g', 'model-a', 'deepseek', 0, 1,"
                        + " 1.7, 5.1, 0.17, 2.0, 0.1, '2026-01-01 00:00:00')");
        // T05：供应商成本行种子（逐尝试冻结成本快照）
        jdbc.update(
                "INSERT INTO business_provider_price (id, provider, model_id, currency,"
                        + " input_per_mtok, output_per_mtok, cache_read_per_mtok, cache_write_per_mtok,"
                        + " effective_from) VALUES ('ppr00000000g', 'deepseek', 'model-a', 'USD', 0.27,"
                        + " 1.1, 0.027, 0.27, '2026-01-01 00:00:00') ON DUPLICATE KEY UPDATE"
                        + " effective_from = VALUES(effective_from)");
    }

    private static int lotSeq = 0;

    private void seedLot(String ownerType, String ownerId, String amount) {
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount, remaining,"
                        + " rate_snapshot) VALUES (?, ?, ?, 'purchase', ?, ?, '{}')",
                "lot" + String.format("%09d", ++lotSeq),
                ownerType,
                ownerId,
                amount,
                amount);
    }

    private static int callSeq = 0;

    private void seedInflightCall(String replyId, String requestId, String observed) {
        String ownerType = replyId.startsWith("reply-org") ? "organization" : "account";
        String ownerId = ownerType.equals("organization") ? "org000000001" : accountId;
        String seq = String.format("%09d", ++callSeq);
        jdbc.update(
                "INSERT INTO business_gateway_call_record (id, reply_id, account_id, device_id,"
                        + " auth_session_id, owner_type, owner_id, channel_id, model_id, request_id,"
                        + " request_digest, status, usage_precision, observed_credits, pricing_snapshot,"
                        + " is_billable) VALUES (?, ?, ?, 'dev00000000g', 'ses00000000g', ?, ?,"
                        + " 'chn00000000g', 'model-a', ?, ?, 'streaming', 'estimated', ?, '{}', 1)",
                "cal" + seq,
                replyId,
                accountId,
                ownerType,
                ownerId,
                requestId,
                "digest" + seq,
                observed);
    }

    private void seedOrganizationRoundWithQuota(String quota, String used) throws Exception {
        jdbc.update(
                "INSERT INTO business_organization (id, name, owner_account_id, status) VALUES"
                        + " ('org000000001', '守卫组织', ?, 'active')",
                accountId);
        jdbc.update(
                "INSERT INTO business_organization_space (id, organization_id, name, created_by)"
                        + " VALUES ('spc000000004', 'org000000001', '团队空间', ?)",
                accountId);
        jdbc.update(
                "INSERT INTO business_membership (id, organization_id, account_id, role, status,"
                        + " membership_version, joined_at) VALUES ('mem000000002', 'org000000001', ?,"
                        + " 'owner', 'active', 1, NOW(6))",
                accountId);
        String period = DateTimeFormatter.ofPattern("yyyy-MM").format(Instant.now().atZone(ZoneOffset.UTC));
        jdbc.update(
                "INSERT INTO business_organization_member_quota (id, organization_id, account_id,"
                        + " period, quota_credits, used_credits) VALUES ('mqt00000000g', 'org000000001',"
                        + " ?, ?, ?, ?)",
                accountId,
                period,
                quota,
                used);
        precheck("reply-org", "spc000000004");
    }
}
