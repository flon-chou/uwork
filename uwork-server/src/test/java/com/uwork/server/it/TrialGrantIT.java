package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import java.math.BigDecimal;
import java.util.LinkedHashMap;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.dao.DataAccessException;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import tools.jackson.databind.ObjectMapper;

/** 注册按当前在售体验套餐生成不可变快照，并同事务发放一次积分与订阅。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class TrialGrantIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired DevLogMailSender mailBox;

    String operatorToken;
    String trialPlanId;

    @BeforeEach
    void clean() throws Exception {
        ItPlans.clear(jdbc);
        ItDatabase.clearLedgerEntries(jdbc);
        jdbc.update("DELETE FROM business_credit_lot");
        jdbc.update("DELETE FROM business_billing_subject");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "trial-op@example.com");
        trialPlanId = createTrialPlan(1000, 30);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_lot WHERE source = 'trial'", Integer.class))
                .isZero();
    }

    @Test
    void registrationGrantsTrialOnceWithCurrentPlanSnapshot() throws Exception {
        String email = "trial-user@example.com";
        ItAccounts.registerAndLogin(mvc, mailBox, email);
        String accountId = accountId(email);
        Map<String, Object> lot = jdbc.queryForMap(
                "SELECT source, amount, remaining, status, expires_at, plan_snapshot_id"
                        + " FROM business_credit_lot WHERE owner_type = 'account' AND owner_id = ?",
                accountId);
        assertThat(lot.get("source")).isEqualTo("trial");
        assertThat(((BigDecimal) lot.get("amount")).intValue()).isEqualTo(1000);
        assertThat(((BigDecimal) lot.get("remaining")).intValue()).isEqualTo(1000);
        assertThat(lot.get("status")).isEqualTo("active");
        assertThat(lot.get("expires_at")).isNotNull();
        String snapshotId = String.valueOf(lot.get("plan_snapshot_id"));
        Map<String, Object> snapshot = jdbc.queryForMap(
                "SELECT plan_id, code, config_version, credits_included, validity_days, seat_count"
                        + " FROM business_plan_snapshot WHERE id = ?",
                snapshotId);
        assertThat(snapshot.get("plan_id")).isEqualTo(trialPlanId);
        assertThat(snapshot.get("code")).isEqualTo(jdbc.queryForObject(
                "SELECT code FROM business_plan WHERE id = ?", String.class, trialPlanId));
        assertThat(snapshot.get("config_version")).isEqualTo(1);
        assertThat(((BigDecimal) snapshot.get("credits_included")).intValue()).isEqualTo(1000);
        assertThat(snapshot.get("validity_days")).isEqualTo(30);
        assertThat(snapshot.get("seat_count")).isNull();
        Map<String, Object> subscription = jdbc.queryForMap(
                "SELECT status, plan_snapshot_id FROM business_subscription WHERE owner_type = 'account'"
                        + " AND owner_id = ?",
                accountId);
        assertThat(subscription.get("status")).isEqualTo("active");
        assertThat(subscription.get("plan_snapshot_id")).isEqualTo(snapshotId);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_ledger_entry WHERE idempotency_key = ?",
                Integer.class, "trial:" + accountId))
                .isEqualTo(1);
        mvc.perform(post("/api/v1/auth/register/email/request-code")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"" + email + "\"}"))
                .andExpect(status().isConflict());
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_lot WHERE owner_type = 'account' AND owner_id = ?",
                Integer.class, accountId))
                .isEqualTo(1);
        mvc.perform(get("/api/v1/admin/trial-metrics")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.active_lots").value(1))
                .andExpect(jsonPath("$.granted_accounts").value(1))
                .andExpect(jsonPath("$.granted_credits").value(1000));
    }

    @Test
    void activeLots仅统计未过期且剩余大于零的体验批次() throws Exception {
        ItAccounts.registerAndLogin(mvc, mailBox, "trial-metrics@example.com");
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount,"
                        + " remaining, status, expires_at, rate_snapshot) VALUES"
                        + " ('lot00000tr01', 'account', 'metexpired01', 'trial', 10, 10,"
                        + " 'active', NOW(6) - INTERVAL 1 DAY, '{}'),"
                        + " ('lot00000tr02', 'account', 'metempty001', 'trial', 20, 0,"
                        + " 'active', NOW(6) + INTERVAL 1 DAY, '{}'),"
                        + " ('lot00000tr03', 'account', 'metinact001', 'trial', 30, 30,"
                        + " 'expired', NOW(6) + INTERVAL 1 DAY, '{}')");

        mvc.perform(get("/api/v1/admin/trial-metrics")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.active_lots").value(1))
                .andExpect(jsonPath("$.granted_accounts").value(4))
                .andExpect(jsonPath("$.granted_credits").value(1060));
    }

    @Test
    void noActiveTrialPlanMeansNoGrant() throws Exception {
        mvc.perform(patch("/api/v1/admin/plans/" + trialPlanId)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"expected_config_version\":1,\"status\":\"disabled\"}"))
                .andExpect(status().isOk());
        ItAccounts.registerAndLogin(mvc, mailBox, "no-trial@example.com");
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_lot WHERE source = 'trial'", Integer.class))
                .isZero();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM business_plan_snapshot", Integer.class))
                .isZero();
    }

    @Test
    void planEditOnlyAffectsLaterGrants() throws Exception {
        ItAccounts.registerAndLogin(mvc, mailBox, "first-trial@example.com");
        String firstSnapshot = snapshotForAccount(accountId("first-trial@example.com"));
        assertThat(jdbc.queryForObject(
                "SELECT credits_included FROM business_plan_snapshot WHERE id = ?",
                BigDecimal.class, firstSnapshot))
                .isEqualByComparingTo("1000");
        mvc.perform(patch("/api/v1/admin/plans/" + trialPlanId)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"expected_config_version\":1,\"credits_included\":2000}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.config_version").value(2));
        ItAccounts.registerAndLogin(mvc, mailBox, "second-trial@example.com");
        String secondSnapshot = snapshotForAccount(accountId("second-trial@example.com"));
        assertThat(secondSnapshot).isNotEqualTo(firstSnapshot);
        assertThat(jdbc.queryForObject(
                "SELECT config_version FROM business_plan_snapshot WHERE id = ?",
                Integer.class, secondSnapshot))
                .isEqualTo(2);
        assertThat(jdbc.queryForObject(
                "SELECT credits_included FROM business_plan_snapshot WHERE id = ?",
                BigDecimal.class, secondSnapshot))
                .isEqualByComparingTo("2000");
        assertThat(jdbc.queryForObject(
                "SELECT amount FROM business_credit_lot WHERE owner_id = ?",
                BigDecimal.class, accountId("second-trial@example.com")))
                .isEqualByComparingTo("2000");
    }

    @Test
    void snapshotRejectsDirectUpdateAndDelete() throws Exception {
        ItAccounts.registerAndLogin(mvc, mailBox, "immutable-trial@example.com");
        String snapshotId = snapshotForAccount(accountId("immutable-trial@example.com"));
        assertThatThrownBy(() -> jdbc.update(
                "UPDATE business_plan_snapshot SET credits_included = 9999 WHERE id = ?", snapshotId))
                .isInstanceOf(DataAccessException.class)
                .hasMessageContaining("business_plan_snapshot is immutable");
        assertThatThrownBy(() -> jdbc.update(
                "DELETE FROM business_plan_snapshot WHERE id = ?", snapshotId))
                .isInstanceOf(DataAccessException.class)
                .hasMessageContaining("business_plan_snapshot is immutable");
        assertThat(jdbc.queryForObject(
                "SELECT credits_included FROM business_plan_snapshot WHERE id = ?",
                BigDecimal.class, snapshotId))
                .isEqualByComparingTo("1000");
    }

    private String createTrialPlan(int credits, int validityDays) throws Exception {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("name", "体验套餐");
        body.put("audience", "trial");
        body.put("credits_included", credits);
        body.put("validity_days", validityDays);
        body.put("status", "active");
        MvcResult result = mvc.perform(post("/api/v1/admin/plans")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(JSON.writeValueAsString(body)))
                .andExpect(status().isOk())
                .andReturn();
        return JSON.readTree(result.getResponse().getContentAsString()).path("plan_id").asString();
    }

    private String accountId(String email) {
        return jdbc.queryForObject(
                "SELECT id FROM business_account WHERE primary_email = ?", String.class, email);
    }

    private String snapshotForAccount(String accountId) {
        return jdbc.queryForObject(
                "SELECT plan_snapshot_id FROM business_credit_lot WHERE owner_type = 'account'"
                        + " AND owner_id = ? AND source = 'trial'",
                String.class, accountId);
    }

}
