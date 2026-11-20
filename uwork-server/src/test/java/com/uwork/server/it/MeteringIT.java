package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.hutool.crypto.digest.DigestUtil;
import com.uwork.server.billing.CallAccountService;
import com.uwork.server.billing.ReconcileJob;
import com.uwork.server.it.support.FakeUpstreamServer;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.security.KeyPairGenerator;
import java.time.Instant;
import java.util.Base64;
import org.junit.jupiter.api.AfterEach;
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

/** 计量与记账闭环（§5.5.2-3/6、§5.5.3；HAZARD-22 防线）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class MeteringIT extends ItBase {

    private static final String URL = "/api/v1/model-gateway/v1/chat/completions";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired CallAccountService accounting;
    @Autowired ReconcileJob reconcile;
    @Autowired com.uwork.server.mail.DevLogMailSender mailBox;
    String operatorToken;

    private FakeUpstreamServer upstream;
    private String accessToken;
    private String accountId;
    private String gatewayToken;
    private String replyId = "reply-mt-1";

    @BeforeEach
    void setup() throws Exception {
        jdbc.update("DELETE FROM system_auth_config");
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_settle_batch");
        jdbc.update("DELETE FROM business_gateway_call_record");
        jdbc.update("DELETE FROM business_usage_record");
        jdbc.update("DELETE FROM business_gateway_token");
        jdbc.update("DELETE FROM business_device");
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
        jdbc.update("DELETE FROM business_organization_member_quota");
        jdbc.update("DELETE FROM business_billing_subject");
        jdbc.update("DELETE FROM business_model_channel");
        jdbc.update("DELETE FROM business_model_price");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        upstream = FakeUpstreamServer.start();
        accessToken = ItAccounts.registerAndLogin(mvc, mailBox, "metering-user@example.com");
        accountId = jdbc.queryForObject("SELECT id FROM business_account", String.class);
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "metering-op@example.com");
        seedPrice();
        registerDeviceAndIssueToken();
        seedChannel();
        seedLot("100");
        precheck(replyId);
    }

    @AfterEach
    void teardown() {
        if (upstream != null) {
            upstream.stop();
        }
    }

    /** HAZARD-22 主断言：每计费调用必有 usage 行与 consume 流水（断链必红）。 */
    // T04 隐私-1（F09）：content 与 usage 同帧、正文带唯一标记——标记不得落任何计量域
    @Test
    void usagePayloadCarriesNoResponseBodyContent() throws Exception {
        String marker = "PRIVACY-MARKER-u8x7q2";
        upstream.setJsonBody("{\"id\":\"c9\",\"choices\":[{\"message\":{\"role\":\"assistant\","
                + "\"content\":\"回复正文含标记 " + marker + "\"},\"finish_reason\":\"stop\"}],"
                + "\"usage\":{\"prompt_tokens\":100,\"completion_tokens\":50}}");
        call("req-mt-p1");

        String finalUsage = jdbc.queryForObject(
                "SELECT final_usage_json FROM business_gateway_call_record"
                        + " WHERE request_id = 'req-mt-p1'",
                String.class);
        assertThat(finalUsage).isNotNull();
        assertThat(finalUsage).doesNotContain(marker);
        // usage_record 与审计均无标记（计量域零正文）
        Integer usageRows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_usage_record WHERE request_id = 'req-mt-p1'",
                Integer.class);
        assertThat(usageRows).isEqualTo(1);
        Integer auditHits = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE metadata LIKE ?",
                Integer.class,
                "%" + marker + "%");
        assertThat(auditHits).isZero();
        // 四维数值仍正确（measured 不受投影影响）
        String precision = jdbc.queryForObject(
                "SELECT `precision` FROM business_usage_record WHERE request_id = 'req-mt-p1'",
                String.class);
        assertThat(precision).isEqualTo("measured");
        Long input = jdbc.queryForObject(
                "SELECT input_tokens FROM business_gateway_call_record WHERE request_id = 'req-mt-p1'",
                Long.class);
        assertThat(input).isEqualTo(100);
    }

    @Test
    void measured只入账一次_批次三额恒等() throws Exception {
        upstream.setJsonBody("{\"id\":\"c1\",\"choices\":[{\"message\":{\"role\":\"assistant\","
                + "\"content\":\"hi\"},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":10000,"
                + "\"completion_tokens\":2000}}");
        call("req-mt-1");

        Integer usageRows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_usage_record WHERE request_id = 'req-mt-1'",
                Integer.class);
        assertThat(usageRows).isEqualTo(1);
        String precision = jdbc.queryForObject(
                "SELECT `precision` FROM business_usage_record WHERE request_id = 'req-mt-1'",
                String.class);
        assertThat(precision).isEqualTo("measured");
        Integer ledgerRows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_ledger_entry WHERE entry_type = 'consume'"
                        + " AND ref_id = 'req-mt-1'",
                Integer.class);
        assertThat(ledgerRows).isGreaterThanOrEqualTo(1);

        // raw=10000/1000×1.7+2000/1000×5.1=27.2；余额 100 全扣
        BigDecimal settled = jdbc.queryForObject(
                "SELECT settled_credits FROM business_settle_batch WHERE reply_id = ?", BigDecimal.class, replyId);
        assertThat(settled.compareTo(new BigDecimal("27.2"))).isZero();
        BigDecimal accrued = jdbc.queryForObject(
                "SELECT accrued_credits FROM business_settle_batch WHERE reply_id = ?", BigDecimal.class, replyId);
        BigDecimal platform = jdbc.queryForObject(
                "SELECT platform_covered_credits FROM business_settle_batch WHERE reply_id = ?",
                BigDecimal.class,
                replyId);
        assertThat(accrued.compareTo(settled.add(platform))).isZero();
        java.sql.Timestamp accounted = jdbc.queryForObject(
                "SELECT accounted_at FROM business_gateway_call_record WHERE request_id = 'req-mt-1'",
                java.sql.Timestamp.class);
        assertThat(accounted).isNotNull();

        // estimated→measured 只入账一次；重复结束/重复回调不双扣
        var replay = accounting.settleCall("req-mt-1", 0);
        assertThat(replay.alreadyAccounted()).isTrue();
        Integer usageAfterReplay = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_usage_record WHERE request_id = 'req-mt-1'",
                Integer.class);
        assertThat(usageAfterReplay).isEqualTo(1);
        BigDecimal balanceAfterReplay = jdbc.queryForObject(
                "SELECT remaining FROM business_credit_lot", BigDecimal.class);
        assertThat(balanceAfterReplay.compareTo(new BigDecimal("72.8"))).isZero();

        assertThat(reconcile.dailyIdentity()).isEmpty();
    }

    @Test
    void 最终usage漏报unknown不扣用户() throws Exception {
        upstream.setJsonBody("{\"id\":\"c2\",\"choices\":[{\"message\":{\"role\":\"assistant\","
                + "\"content\":\"hi\"},\"finish_reason\":\"stop\"}]}");
        call("req-mt-2");
        String precision = jdbc.queryForObject(
                "SELECT `precision` FROM business_usage_record WHERE request_id = 'req-mt-2'",
                String.class);
        assertThat(precision).isEqualTo("unknown");
        Integer ledgerRows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_ledger_entry WHERE ref_id = 'req-mt-2'",
                Integer.class);
        assertThat(ledgerRows).isZero();
        BigDecimal settled = jdbc.queryForObject(
                "SELECT settled_credits FROM business_settle_batch WHERE reply_id = ?", BigDecimal.class, replyId);
        assertThat(settled.compareTo(BigDecimal.ZERO)).isZero();
        BigDecimal balance = jdbc.queryForObject(
                "SELECT remaining FROM business_credit_lot", BigDecimal.class);
        assertThat(balance.compareTo(new BigDecimal("100"))).isZero();
    }

    @Test
    void 流断后按upstream_request_id恢复与unknown封存() throws Exception {
        // 恢复路径：streaming 滞留、有恢复取得的 usage（measured）→ 扫描后正常记账
        seedCallRecord("req-mt-3", "streaming", "up-123", 5000L, 1000L, "measured");
        // 漏报路径：无 usage → interrupted，不扣用户
        seedCallRecord("req-mt-4", "admitted", "up-456", null, null, "unknown");
        jdbc.update(
                "UPDATE business_gateway_call_record SET created_at = '2020-01-01 00:00:00'"
                        + " WHERE request_id IN ('req-mt-3','req-mt-4')");
        int swept = accounting.sweepInterrupted(Instant.now());
        assertThat(swept).isEqualTo(2);
        Integer usageRows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_usage_record WHERE request_id = 'req-mt-3'",
                Integer.class);
        assertThat(usageRows).isEqualTo(1);
        String status4 = jdbc.queryForObject(
                "SELECT status FROM business_gateway_call_record WHERE request_id = 'req-mt-4'",
                String.class);
        assertThat(status4).isEqualTo("interrupted");
        Integer ledger4 = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_ledger_entry WHERE ref_id = 'req-mt-4'",
                Integer.class);
        assertThat(ledger4).isZero();
    }

    @Test
    void 每小时对账差异超百分之零点五冻结主体并可恢复() {
        // 网关侧 measured+accounted（1000 tokens）但无 usage_record（账本侧 0）→ 差异 100% > 0.5%
        seedCallRecord("req-mt-5", "ended", "up-789", 500L, 500L, "measured");
        jdbc.update(
                "UPDATE business_gateway_call_record SET accounted_at = NOW(6) WHERE request_id = 'req-mt-5'");
        var alerts = reconcile.hourlyUsage();
        assertThat(alerts).isNotEmpty();
        String status = jdbc.queryForObject(
                "SELECT status FROM business_billing_subject WHERE owner_type = 'account'"
                        + " AND owner_id = ?",
                String.class,
                accountId);
        assertThat(status).isEqualTo("frozen");
        Integer alertAudit = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'reconcile.usage_unpaired'",
                Integer.class);
        assertThat(alertAudit).isEqualTo(1);

        boolean reactivated = reconcile.reactivateSubject("account", accountId);
        assertThat(reactivated).isTrue();
        Long version = jdbc.queryForObject(
                "SELECT version FROM business_billing_subject WHERE owner_type = 'account' AND owner_id = ?",
                Long.class,
                accountId);
        assertThat(version).isEqualTo(2);
        Integer reactivateAudit = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'reconcile.subject_reactivated'",
                Integer.class);
        assertThat(reactivateAudit).isEqualTo(1);
    }

    private static int calSeq = 0;

    private void seedCallRecord(
            String requestId, String status, String upstreamRequestId, Long input, Long output, String precision) {
        String seq = String.format("%09d", ++calSeq);
        jdbc.update(
                "INSERT INTO business_gateway_call_record (id, reply_id, account_id, device_id,"
                        + " auth_session_id, owner_type, owner_id, channel_id, model_id, upstream_model_id,"
                        + " request_id, upstream_request_id, request_digest, retry_seq, status,"
                        + " usage_precision, input_tokens, output_tokens, pricing_snapshot, is_billable)"
                        + " VALUES (?, ?, ?, 'dev00000000m', 'ses00000000m', 'account', ?, 'chn00000000m',"
                        + " 'model-a', 'model-a-upstream', ?, ?, ?, 0, ?, ?, ?, ?, ?, 1)",
                "cal" + seq,
                replyId,
                accountId,
                accountId,
                requestId,
                upstreamRequestId,
                "digest" + seq,
                status,
                precision,
                input,
                output,
                // T05：种子记录持模型 A 冻结子集快照（结算只读快照，F14）
                "{\"models\":{\"model-a\":{\"rate_version\":1,\"cache_in_prompt_tokens\":0,"
                        + "\"input_credits_per_ktok\":\"1.7\",\"output_credits_per_ktok\":\"5.1\","
                        + "\"cache_read_credits_per_ktok\":\"0.17\",\"cache_write_credits_per_ktok\":\"2.0\","
                        + "\"min_charge_credits\":\"0.1\",\"bands\":[]}}}");
    }

    private void call(String requestId) throws Exception {
        MvcResult result = mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", replyId)
                        .header("X-UWork-Request-Id", requestId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"model-a\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}"))
                .andReturn();
        if (result.getRequest().isAsyncStarted()) {
            result = mvc.perform(asyncDispatch(result)).andReturn();
        }
        if (result.getResponse().getStatus() != 200) {
            throw new IllegalStateException("网关调用失败："
                    + result.getResponse().getContentAsString(StandardCharsets.UTF_8));
        }
    }

    private void registerDeviceAndIssueToken() throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("Ed25519");
        byte[] der = generator.generateKeyPair().getPublic().getEncoded();
        MvcResult deviceResult = mvc.perform(post("/api/v1/devices")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"mt-dev\",\"platform\":\"darwin\",\"public_key\":\""
                                + Base64.getEncoder().encodeToString(der)
                                + "\",\"public_key_fingerprint\":\"" + DigestUtil.sha256Hex(der) + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        String deviceId = com.jayway.jsonpath.JsonPath.read(
                deviceResult.getResponse().getContentAsString(), "$.device_id");
        MvcResult tokenResult = mvc.perform(post("/api/v1/gateway-tokens")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"device_id\":\"" + deviceId + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        gatewayToken = com.jayway.jsonpath.JsonPath.read(
                tokenResult.getResponse().getContentAsString(), "$.token");
    }

    private void precheck(String replyId) throws Exception {
        mvc.perform(post("/api/v1/billing/rounds")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reply_id\":\"" + replyId + "\",\"space_id\":\"spc000000008\","
                                + "\"model_id\":\"model-a\"}"))
                .andExpect(status().isOk());
    }

    private void seedPrice() {
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok, min_charge_credits,"
                        + " effective_from) VALUES ('prc00000000m', 'model-a', 'deepseek', 0, 1,"
                        + " 1.7, 5.1, 0.17, 2.0, 0.1, '2026-01-01 00:00:00')");
        seedProviderPrice("ppr00000000m", "deepseek", "model-a");
    }

    /** T05：供应商成本行种子（逐尝试冻结成本快照；provider 与渠道种子对齐）。 */
    private void seedProviderPrice(String id, String provider, String modelId) {
        jdbc.update(
                "INSERT INTO business_provider_price (id, provider, model_id, currency,"
                        + " input_per_mtok, output_per_mtok, cache_read_per_mtok, cache_write_per_mtok,"
                        + " effective_from) VALUES (?, ?, ?, 'USD', 0.27, 1.1, 0.027, 0.27,"
                        + " '2026-01-01 00:00:00') ON DUPLICATE KEY UPDATE effective_from ="
                        + " VALUES(effective_from)",
                id, provider, modelId);
    }


    private void seedChannel() throws Exception {
        mvc.perform(post("/api/v1/admin/channels")
                .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"mt-primary\",\"provider\":\"deepseek\",\"base_url\":\""
                                + upstream.baseUrl() + "\",\"api_key\":\"sk-upstream-it\","
                                + "\"retry_policy\":{\"max_retries\":0},"
                                + "\"param_mapping\":{\"passthrough_fields\":[\"model\",\"messages\","
                                + "\"stream\"]},"
                                + "\"model_catalog\":[{\"model_id\":\"model-a\","
                                + "\"upstream_model_id\":\"model-a-upstream\"}]}"))
                .andExpect(status().isOk());
    }

    private void seedLot(String amount) {
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount, remaining,"
                        + " rate_snapshot) VALUES ('lot00000000m', 'account', ?, 'purchase', ?, ?, '{}')",
                accountId,
                amount,
                amount);
        // 每日恒等前提：grant 侧也有流水（Σ流水＝Σ批次剩余，§5.5.3）
        jdbc.update(
                "INSERT INTO business_credit_ledger_entry (lot_id, owner_type, owner_id, entry_type,"
                        + " delta, balance_after, ref_type, ref_id, rate_version, idempotency_key)"
                        + " VALUES ('lot00000000m', 'account', ?, 'grant', ?, ?, 'seed', 'lot00000000m',"
                        + " 1, 'seed:lot00000000m')",
                accountId,
                amount,
                amount);
    }
}
