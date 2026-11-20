package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertThrows;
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
import org.springframework.dao.DataAccessException;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import com.uwork.server.mail.DevLogMailSender;

/**
 * 对账管理面（US-PLT-16 运营半边）：三口径查询与 unpaired 清单、reply_id 三源明细、frozen 恢复
 * （version+1＋审计＋旧停止轮不复活）、仅正向调整（同事务批次＋流水、历史流水触发器红验复验）、
 * 报表字段白名单、调度装配存在性（P-13）。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class ReconcileAdminIT extends ItBase {

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired DevLogMailSender mailBox;
    @Autowired org.springframework.context.ApplicationContext context;

    String operatorToken;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_settle_batch");
        jdbc.update("DELETE FROM business_gateway_call_record");
        jdbc.update("DELETE FROM business_usage_record");
        ItDatabase.clearLedgerEntries(jdbc);
        jdbc.update("DELETE FROM business_credit_lot");
        jdbc.update("DELETE FROM business_billing_subject");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "reconcile-op@example.com");
        // 直插差异基础数据：主体＋批次＋调用记录＋流水
        jdbc.update("INSERT INTO business_billing_subject (owner_type, owner_id, status, version)"
                + " VALUES ('account', 'acc0000000r', 'active', 1)");
        jdbc.update("INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount,"
                + " remaining, rate_snapshot) VALUES ('lot0000000r', 'account', 'acc0000000r',"
                + " 'purchase', 100, 100, '{}')");
        jdbc.update("INSERT INTO business_credit_ledger_entry (lot_id, owner_type, owner_id,"
                + " entry_type, delta, balance_after, ref_type, ref_id, rate_version, idempotency_key)"
                + " VALUES ('lot0000000r', 'account', 'acc0000000r', 'grant', 100, 100, 'seed',"
                + " 'lot0000000r', 1, 'seed:lot0000000r')");
        jdbc.update("INSERT INTO business_settle_batch (reply_id, account_id, device_id,"
                + " auth_session_id, space_id, owner_type, owner_id, status, rate_version,"
                + " rules_version, rules_snapshot, pricing_snapshot, accrued_credits,"
                + " settled_credits, platform_covered_credits, expires_at, last_activity_at)"
                + " VALUES ('reply-rc-1', 'acc0000000r', 'dev0000000r', 'ses0000000r',"
                + " 'sp-rc', 'account', 'acc0000000r', 'open', 1, 1, '{}', '{}', 30, 30, 0,"
                + " DATE_ADD(NOW(6), INTERVAL 1 HOUR), NOW(6))");
        jdbc.update("INSERT INTO business_gateway_call_record (id, reply_id, account_id, device_id,"
                + " auth_session_id, owner_type, owner_id, channel_id, model_id, request_id,"
                + " request_digest, status, usage_precision, is_billable, accounted_at,"
                + " final_usage_json, pricing_snapshot) VALUES ('cal0000000r', 'reply-rc-1',"
                + " 'acc0000000r', 'dev0000000r', 'ses0000000r', 'account', 'acc0000000r',"
                + " 'chn0000000r', 'model-a', 'req-rc-1', '" + "d".repeat(64) + "', 'ended',"
                + " 'measured', 1, NOW(6), '{}', '{}')");
    }

    @Test
    void threeViewpointsAndUnpairedList() throws Exception {
        mvc.perform(get("/api/v1/admin/reconcile/daily")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.healthy").value(true));
        mvc.perform(get("/api/v1/admin/reconcile/hourly")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.healthy").value(true));
        // 未配对：无 usage_record 的计费调用命中
        mvc.perform(get("/api/v1/admin/reconcile/unpaired")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(1))
                .andExpect(jsonPath("$.items[0].request_id").value("req-rc-1"));
        // 报表白名单：响应不含正文类字段
        String body = mvc.perform(get("/api/v1/admin/reconcile/unpaired")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andReturn().getResponse().getContentAsString();
        assertThat(body).doesNotContain("prompt").doesNotContain("persona").doesNotContain("file_body");
    }

    @Test
    void roundDetailJoinsThreeSourcesByReplyId() throws Exception {
        // 补 usage_record 与流水使三源齐全
        jdbc.update("INSERT INTO business_usage_record (id, request_id, retry_seq, reply_id,"
                + " model_id, seq, source, `precision`, is_billable, input_tokens, output_tokens,"
                + " non_token_items, pricing_snapshot) VALUES ('usr0000000r', 'req-rc-1', 0,"
                + " 'reply-rc-1', 'model-a', 1, 'model_call', 'measured', 1, 1000, 200, '{}', '{}')");
        jdbc.update("INSERT INTO business_credit_ledger_entry (lot_id, owner_type, owner_id,"
                + " entry_type, delta, balance_after, ref_type, ref_id, rate_version, idempotency_key)"
                + " VALUES ('lot0000000r', 'account', 'acc0000000r', 'consume', -30, 70, 'reply',"
                + " 'reply-rc-1', 1, 'consume:reply-rc-1:0')");
        mvc.perform(get("/api/v1/admin/reconcile/rounds/reply-rc-1")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.batch.reply_id").value("reply-rc-1"))
                .andExpect(jsonPath("$.gateway_calls[0].request_id").value("req-rc-1"))
                .andExpect(jsonPath("$.usage_records[0].input_tokens").value(1000))
                // 轮内流水：consume 在轮窗口内命中（轮前 grant 不属轮内明细）
                .andExpect(jsonPath("$.ledger_entries.length()").value(1))
                .andExpect(jsonPath("$.ledger_entries[0].entry_type").value("consume"))
                .andExpect(jsonPath("$.ledger_entries[0].delta").value(-30));
    }

    @Test
    void frozenSubjectReactivationWithAuditAndNoRoundRevival() throws Exception {
        jdbc.update("UPDATE business_settle_batch SET stop_reason = 'credit_exhausted'"
                + " WHERE reply_id = 'reply-rc-1'");
        jdbc.update("UPDATE business_billing_subject SET status = 'frozen', version = 5"
                + " WHERE owner_type = 'account' AND owner_id = 'acc0000000r'");
        mvc.perform(post("/api/v1/admin/billing/subjects/account/acc0000000r/reactivate")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.reactivated").value(true));
        var subject = jdbc.queryForMap(
                "SELECT status, version FROM business_billing_subject WHERE owner_type = 'account'"
                        + " AND owner_id = 'acc0000000r'");
        assertThat(subject.get("status")).isEqualTo("active");
        assertThat(((Number) subject.get("version")).longValue()).isEqualTo(6L);
        Integer audit = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.reconcile.reactivated'",
                Integer.class);
        assertThat(audit).isEqualTo(1);
        // 旧停止轮不复活（§5.5.3 复验）
        String stopReason = jdbc.queryForObject(
                "SELECT stop_reason FROM business_settle_batch WHERE reply_id = 'reply-rc-1'", String.class);
        assertThat(stopReason).isEqualTo("credit_exhausted");
    }

    @Test
    void positiveAdjustmentOnlyInOneTransaction() throws Exception {
        // 非正向拒绝
        mvc.perform(post("/api/v1/admin/billing/adjustments")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"owner_type\":\"account\",\"owner_id\":\"acc0000000r\","
                                + "\"credits\":-10}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("ADJUSTMENT_INVALID"));
        mvc.perform(post("/api/v1/admin/billing/adjustments")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"owner_type\":\"account\",\"owner_id\":\"acc0000000r\","
                                + "\"credits\":0}"))
                .andExpect(status().isBadRequest());
        // 主体不存在拒绝
        mvc.perform(post("/api/v1/admin/billing/adjustments")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"owner_type\":\"account\",\"owner_id\":\"acc-nope\","
                                + "\"credits\":10}"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("ADJUSTMENT_INVALID"));
        // 正向调整：compensation 批次＋adjust 流水同事务
        mvc.perform(post("/api/v1/admin/billing/adjustments")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"owner_type\":\"account\",\"owner_id\":\"acc0000000r\","
                                + "\"credits\":25,\"reason\":\"重复扣减补偿\",\"idempotency_key\":"
                                + "\"adjust:it:1\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.credits").value(25));
        var lot = jdbc.queryForMap(
                "SELECT source, amount, remaining FROM business_credit_lot WHERE id ="
                        + " (SELECT lot_id FROM business_credit_ledger_entry WHERE idempotency_key = 'adjust:it:1')");
        assertThat(lot.get("source")).isEqualTo("compensation");
        assertThat(((java.math.BigDecimal) lot.get("remaining")).intValue()).isEqualTo(25);
        var entry = jdbc.queryForMap(
                "SELECT entry_type, delta FROM business_credit_ledger_entry WHERE idempotency_key = 'adjust:it:1'");
        assertThat(entry.get("entry_type")).isEqualTo("adjust");
        assertThat(((java.math.BigDecimal) entry.get("delta")).intValue()).isEqualTo(25);
        // 幂等键复用拒绝
        mvc.perform(post("/api/v1/admin/billing/adjustments")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"owner_type\":\"account\",\"owner_id\":\"acc0000000r\","
                                + "\"credits\":25,\"idempotency_key\":\"adjust:it:1\"}"))
                .andExpect(status().isConflict());
        // 历史流水不可改（触发器红验复验）
        assertThrows(DataAccessException.class, () -> jdbc.update(
                "UPDATE business_credit_ledger_entry SET delta = 0 WHERE idempotency_key = 'adjust:it:1'"));
        assertThrows(DataAccessException.class, () -> jdbc.update(
                "DELETE FROM business_credit_ledger_entry WHERE idempotency_key = 'adjust:it:1'"));
        Integer audit = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.billing.adjusted'",
                Integer.class);
        assertThat(audit).isEqualTo(1);
    }

    @Test
    void schedulingWiringRegistered() {
        // P-13＋T08：每日/每小时 @Scheduled＋恢复扫描调度注册在案（ReconcileJob 三方法带注解＋上下文启用调度）
        int scheduled = 0;
        for (java.lang.reflect.Method method :
                com.uwork.server.billing.ReconcileJob.class.getDeclaredMethods()) {
            if (method.isAnnotationPresent(
                    org.springframework.scheduling.annotation.Scheduled.class)) {
                scheduled++;
            }
        }
        assertThat(scheduled).as("ReconcileJob 每日/每小时/恢复扫描调度注册").isEqualTo(3);
        assertThat(context.containsBean("taskScheduler"))
                .as("@EnableScheduling 装配（或等价调度基建）")
                .isTrue();
    }
}
