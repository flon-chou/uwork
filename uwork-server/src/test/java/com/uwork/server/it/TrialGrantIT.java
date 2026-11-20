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
import org.springframework.test.web.servlet.MvcResult;
import com.uwork.server.mail.DevLogMailSender;
import tools.jackson.databind.ObjectMapper;

/**
 * 体验套餐注册发放（US-PLT-10；L1 前半判据增补）：注册即自动发放一次（source='trial' 批次＋active 订阅，
 * 数值=种子版本值）、同邮箱重复注册不重复发放（幂等键＋邮箱唯一双保险）、无 published trial 不发放、
 * trial 限额进预检（模型集收窄后预检拒绝，直插限额行驱动）、发放水位计数。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class TrialGrantIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired DevLogMailSender mailBox;

    String operatorToken;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_plan_version_limit");
        jdbc.update("DELETE FROM business_settle_batch");
        jdbc.update("DELETE FROM business_gateway_token");
        jdbc.update("DELETE FROM business_device");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_subscription");
        try (java.sql.Connection conn = java.sql.DriverManager.getConnection(
                "jdbc:mysql://127.0.0.1:3306/uwork_cloud_it?connectionTimeZone=UTC", "uwork", "uwork");
                java.sql.Statement st = conn.createStatement()) {
            st.execute("DROP TRIGGER IF EXISTS ledger_no_update");
            st.execute("DROP TRIGGER IF EXISTS ledger_no_delete");
            jdbc.update("DELETE FROM business_credit_ledger_entry");
            st.execute("CREATE TRIGGER ledger_no_update BEFORE UPDATE ON business_credit_ledger_entry"
                    + " FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT ="
                    + " 'business_credit_ledger_entry is append-only'");
            st.execute("CREATE TRIGGER ledger_no_delete BEFORE DELETE ON business_credit_ledger_entry"
                    + " FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT ="
                    + " 'business_credit_ledger_entry is append-only'");
        }
        jdbc.update("DELETE FROM business_credit_lot");
        jdbc.update("DELETE FROM business_billing_subject");
        jdbc.update("DELETE FROM business_plan_version");
        jdbc.update("DELETE FROM business_plan");
        // 重建 DECISION-29 种子（draft）并发布以启用发放
        jdbc.update("INSERT INTO business_plan (id, code, audience, status)"
                + " VALUES ('pln0000trial', 'trial-default', 'trial', 'draft')");
        jdbc.update("INSERT INTO business_plan_version (id, plan_id, version, price, currency,"
                + " billing_cycle, credits_included, bonus_credits, validity_days, status)"
                + " VALUES ('plv0000trial', 'pln0000trial', 1, 0, 'CNY', 'one_time', 1000, 0, 30, 'draft')");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "trial-op@example.com");
        // operator 注册时种子为 draft——不应发放（顺带断言）
        Integer lots = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_lot WHERE source = 'trial'", Integer.class);
        assertThat(lots).isZero();
        // 发布种子版本（配置驱动启用发放；plan 随首个发布版本进入 published）
        mvc.perform(post("/api/v1/admin/plans/pln0000trial/versions/1/publish")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk());
    }

    @Test
    void registrationGrantsTrialOnceWithSeedValues() throws Exception {
        String email = "trial-user@example.com";
        ItAccounts.registerAndLogin(mvc, mailBox, email);
        String accountId = jdbc.queryForObject(
                "SELECT id FROM business_account WHERE primary_email = ?", String.class, email);
        var lot = jdbc.queryForMap(
                "SELECT source, amount, remaining, status, expires_at FROM business_credit_lot"
                        + " WHERE owner_type = 'account' AND owner_id = ?",
                accountId);
        assertThat(lot.get("source")).isEqualTo("trial");
        assertThat(((java.math.BigDecimal) lot.get("amount")).intValue()).isEqualTo(1000); // DECISION-29
        assertThat(((java.math.BigDecimal) lot.get("remaining")).intValue()).isEqualTo(1000);
        assertThat(lot.get("status")).isEqualTo("active");
        assertThat(lot.get("expires_at")).isNotNull(); // 30 天
        Integer grantEntry = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_ledger_entry WHERE idempotency_key = ?",
                Integer.class, "trial:" + accountId);
        assertThat(grantEntry).isEqualTo(1);
        var subscription = jdbc.queryForMap(
                "SELECT status, plan_version_id FROM business_subscription WHERE owner_type = 'account'"
                        + " AND owner_id = ?",
                accountId);
        assertThat(subscription.get("status")).isEqualTo("active");
        assertThat(subscription.get("plan_version_id")).isEqualTo("plv0000trial");
        // 同邮箱重复注册被拒（ACCOUNT_EMAIL_TAKEN）→ 无重复发放（邮箱唯一兜底）
        mvc.perform(post("/api/v1/auth/register/email/request-code")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"" + email + "\"}"))
                .andExpect(status().isConflict());
        Integer lots = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_lot WHERE owner_type = 'account' AND owner_id = ?",
                Integer.class, accountId);
        assertThat(lots).isEqualTo(1);
        // 发放水位
        mvc.perform(get("/api/v1/admin/trial-metrics")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.active_lots").value(1))
                .andExpect(jsonPath("$.granted_accounts").value(1))
                .andExpect(jsonPath("$.granted_credits").value(1000));
    }

    @Test
    void noPublishedTrialVersionMeansNoGrant() throws Exception {
        jdbc.update("UPDATE business_plan_version SET status = 'retired' WHERE id = 'plv0000trial'");
        ItAccounts.registerAndLogin(mvc, mailBox, "no-trial@example.com");
        Integer lots = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_lot WHERE source = 'trial'", Integer.class);
        assertThat(lots).isZero();
    }

    @Test
    void trialModelSetNarrowsPrecheck() throws Exception {
        // 直插限额行：模型集收窄为 model-a（allowed_model:<id> 键承载，T8）
        jdbc.update("INSERT INTO business_plan_version_limit (id, plan_version_id, limit_key, limit_value)"
                + " VALUES ('lmt00000001', 'plv0000trial', 'allowed_model:model-a', 1)");
        String email = "narrowed-user@example.com";
        String access = ItAccounts.registerAndLogin(mvc, mailBox, email);
        String accountId = jdbc.queryForObject(
                "SELECT id FROM business_account WHERE primary_email = ?", String.class, email);
        // 播种价格与渠道（预检需生效价格）
        jdbc.update("INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                + " cache_read_credits_per_ktok, cache_write_credits_per_ktok, min_charge_credits,"
                + " effective_from) VALUES ('prc-t1', 'model-a', 'deepseek', 0, 1, 1, 1, 0, 0, 0,"
                + " '2026-01-01 00:00:00'), ('prc-t2', 'model-b', 'deepseek', 0, 1, 1, 1, 0, 0, 0,"
                + " '2026-01-01 00:00:00')");
        // 设备注册（桌面会话必填）
        MvcResult device = mvc.perform(post("/api/v1/devices")
                        .header("Authorization", ItAccounts.bearer(access))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"d\",\"platform\":\"darwin\",\"public_key\":\""
                                + java.util.Base64.getEncoder().encodeToString("pubkey-t1-pubkey-t1-pubkey".getBytes())
                                + "\",\"public_key_fingerprint\":\""
                                + cn.hutool.crypto.digest.DigestUtil.sha256Hex("pubkey-t1-pubkey-t1-pubkey".getBytes())
                                + "\"}"))
                .andExpect(status().isOk()).andReturn();
        String bearer = ItAccounts.bearer(access);
        // model-a（集合内）预检通过；model-b（集合外）预检拒绝
        mvc.perform(post("/api/v1/billing/rounds")
                        .header("Authorization", bearer)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reply_id\":\"trial-r1\",\"space_id\":\"sp1\",\"model_id\":\"model-a\"}"))
                .andExpect(status().isOk());
        mvc.perform(post("/api/v1/billing/rounds")
                        .header("Authorization", bearer)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reply_id\":\"trial-r2\",\"space_id\":\"sp1\",\"model_id\":\"model-b\"}"))
                .andExpect(status().isBadRequest());
        // 快照含 allowed_model_ids（trial 限额进预检快照）
        String snapshot = jdbc.queryForObject(
                "SELECT rules_snapshot FROM business_settle_batch WHERE reply_id = 'trial-r1'",
                String.class);
        assertThat(snapshot).contains("allowed_model_ids").contains("model-a");
        assertThat(snapshot).contains("plan_limits");
    }
}
