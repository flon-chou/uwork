package com.uwork.server.it;

import com.uwork.server.modelgateway.relay.service.MeteringEndpoint;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.hutool.crypto.digest.DigestUtil;
import com.uwork.server.commerce.billing.service.CallAccountService;
import com.uwork.server.commerce.billing.service.ReconcileJob;
import com.uwork.server.it.support.FakeUpstreamServer;
import com.uwork.server.it.support.GatewayProvision;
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
    @Autowired com.uwork.server.modelgateway.relay.service.MeteringEndpoint metering;
    String operatorToken;

    private FakeUpstreamServer upstream;
    private String accessToken;
    private String accountId;
    private String gatewayToken;
    private String replyId = "reply-mt-1";

    @BeforeEach
    void setup() throws Exception {
        jdbc.update("DELETE FROM system_reconcile_run");
        jdbc.update("DELETE FROM system_auth_config");
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_settle_batch");
        jdbc.update("DELETE FROM business_gateway_call_record");
        jdbc.update("DELETE FROM business_usage_record");
        jdbc.update("DELETE FROM business_gateway_token");
        jdbc.update("DELETE FROM business_device");
        try (java.sql.Connection conn = java.sql.DriverManager.getConnection(
                ItDatabase.dbUrl(), "uwork", "uwork");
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
        accessToken = GatewayProvision.seedAccountAndLogin(mvc, jdbc, "metering-user@example.com");
        accountId = jdbc.queryForObject("SELECT id FROM business_account", String.class);
        operatorToken = GatewayProvision.bootstrapOperator(mvc, jdbc);
        seedPrice();
        registerDeviceAndIssueToken();
        seedChannel();
        GatewayProvision.seedOverlay(jdbc, "deepseek/deepseek-chat-upstream");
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
        // 漏报路径：无 usage → 未知明确终结（accounted，不扣用户；T08 恢复收敛到 accounted）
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
        var terminal = jdbc.queryForMap(
                "SELECT status, usage_precision, accounted_at FROM business_gateway_call_record"
                        + " WHERE request_id = 'req-mt-4'");
        assertThat(terminal.get("status")).isEqualTo("ended"); // 明确终结
        assertThat(terminal.get("usage_precision")).isEqualTo("unknown");
        assertThat(terminal.get("accounted_at")).isNotNull();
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

    /** T08 恢复-2：两线程并发扫描同一 ended 未记账调用——仅一笔结算、无双扣。 */
    @Test
    void 恢复2_两线程并发扫描ended未记账仅一笔结算() throws Exception {
        seedCallRecord("req-mt-9", "ended", "up-999", 5000L, 1000L, "measured");
        jdbc.update(
                "UPDATE business_gateway_call_record SET created_at = '2020-01-01 00:00:00'"
                        + " WHERE request_id = 'req-mt-9'");
        java.util.concurrent.ExecutorService pool =
                java.util.concurrent.Executors.newFixedThreadPool(2);
        java.util.concurrent.CountDownLatch start = new java.util.concurrent.CountDownLatch(1);
        java.util.List<java.util.concurrent.Future<Integer>> swept = new java.util.ArrayList<>();
        for (int i = 0; i < 2; i++) {
            swept.add(pool.submit(() -> {
                start.await();
                return accounting.sweepInterrupted(Instant.now());
            }));
        }
        start.countDown();
        assertThat(swept.get(0).get(30, java.util.concurrent.TimeUnit.SECONDS)).isEqualTo(1);
        assertThat(swept.get(1).get(30, java.util.concurrent.TimeUnit.SECONDS)).isEqualTo(1);
        pool.shutdownNow();
        // 仅一笔结算：usage_record 恰一行、实扣恰一次
        Integer usageRows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_usage_record WHERE request_id = 'req-mt-9'", Integer.class);
        assertThat(usageRows).isEqualTo(1);
        Integer ledgerRows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_ledger_entry WHERE ref_id = 'req-mt-9'", Integer.class);
        assertThat(ledgerRows).isEqualTo(1);
        BigDecimal settled = jdbc.queryForObject(
                "SELECT settled_credits FROM business_settle_batch WHERE reply_id = ?",
                BigDecimal.class,
                replyId);
        // raw = 5000×1.7/1000 + 1000×5.1/1000 = 13.6（≥最低费）
        assertThat(settled).isEqualByComparingTo("13.6");
    }

    /** T08 恢复-6：unknown 已处理→closed→迟到 measured 用量——原结算事实/用户金额不被覆盖，
     * 只追加修订证据（usage_revision）与核实成本；并发追加以版本条件恰一成功。 */
    @Test
    void 恢复6_已记账unknown迟到measured只追加修订与成本不追扣() throws Exception {
        // 逐尝试成本快照（T05）：供应商成本入冻结子集，迟到证据可核实补齐
        String snapshot = "{\"models\":{\"deepseek/deepseek-chat-upstream\":{\"rate_version\":1,\"cache_in_prompt_tokens\":0,"
                + "\"input_credits_per_ktok\":\"1.7\",\"output_credits_per_ktok\":\"5.1\","
                + "\"cache_read_credits_per_ktok\":\"0.17\",\"cache_write_credits_per_ktok\":\"2.0\","
                + "\"min_charge_credits\":\"0.1\",\"bands\":[],"
                + "\"provider_cost\":{\"price_id\":\"ppr0000000m\",\"currency\":\"USD\","
                + "\"input_per_mtok\":0.27,\"output_per_mtok\":1.1,\"cache_read_per_mtok\":0.027,"
                + "\"cache_write_per_mtok\":0.27}}}}";
        String seq = String.format("%09d", ++calSeq);
        jdbc.update(
                "INSERT INTO business_gateway_call_record (id, reply_id, account_id, device_id,"
                        + " auth_session_id, owner_type, owner_id, channel_id, model_id, upstream_model_id,"
                        + " request_id, upstream_request_id, request_digest, retry_seq, status,"
                        + " usage_precision, pricing_snapshot, is_billable)"
                        + " VALUES (?, ?, ?, 'dev00000000m', 'ses00000000m', 'account', ?, 'chn00000000m',"
                        + " 'deepseek/deepseek-chat-upstream', 'deepseek-chat-upstream', 'req-mt-10', 'up-1000', ?, 0, 'ended',"
                        + " 'unknown', ?, 1)",
                "cal" + seq,
                replyId,
                accountId,
                accountId,
                "digest" + seq,
                snapshot);
        // unknown 明确终结（不扣用户）
        accounting.settleCall("req-mt-10", 0);
        BigDecimal settledBefore = jdbc.queryForObject(
                "SELECT settled_credits FROM business_settle_batch WHERE reply_id = ?",
                BigDecimal.class,
                replyId);
        assertThat(settledBefore).isEqualByComparingTo(BigDecimal.ZERO);
        // 批次收口（closing→closed）
        jdbc.update(
                "UPDATE business_settle_batch SET status = 'closing', finished_reason = 'completed'"
                        + " WHERE reply_id = ?",
                replyId);
        reconcile.recoverPending();
        assertThat(jdbc.queryForObject(
                "SELECT status FROM business_settle_batch WHERE reply_id = ?", String.class, replyId))
                .isEqualTo("closed");
        // 迟到 measured 用量：只追加修订证据与核实成本
        boolean revised = metering.appendLateUsage("req-mt-10", 0,
                "{\"usage\":{\"prompt_tokens\":5000,\"completion_tokens\":1000}}");
        assertThat(revised).isTrue();
        var record = jdbc.queryForMap(
                "SELECT usage_revision, final_usage_json, upstream_cost, upstream_currency,"
                        + " usage_precision, input_tokens"
                        + " FROM business_gateway_call_record WHERE request_id = 'req-mt-10'");
        assertThat(((Number) record.get("usage_revision")).intValue()).isEqualTo(1);
        assertThat(String.valueOf(record.get("final_usage_json"))).contains("prompt_tokens");
        // 核实成本：(5000×0.27 + 1000×1.1)/1e6 = 0.00245 USD（成本可补齐）
        assertThat(new java.math.BigDecimal(String.valueOf(record.get("upstream_cost"))))
                .isEqualByComparingTo("0.00245");
        assertThat(record.get("upstream_currency")).isEqualTo("USD");
        // 原结算事实不被覆盖、不追扣
        assertThat(record.get("usage_precision")).isEqualTo("unknown");
        assertThat(record.get("input_tokens")).isNull();
        BigDecimal settledAfter = jdbc.queryForObject(
                "SELECT settled_credits FROM business_settle_batch WHERE reply_id = ?",
                BigDecimal.class,
                replyId);
        assertThat(settledAfter).isEqualByComparingTo(settledBefore);
        Integer ledgerRows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_ledger_entry WHERE ref_id = 'req-mt-10'",
                Integer.class);
        assertThat(ledgerRows).isZero();
        // 两实例/两线程并发追加：版本条件 CAS 恰一成功
        java.util.concurrent.ExecutorService pool =
                java.util.concurrent.Executors.newFixedThreadPool(2);
        java.util.concurrent.CountDownLatch start = new java.util.concurrent.CountDownLatch(1);
        java.util.List<java.util.concurrent.Future<Boolean>> outcomes = new java.util.ArrayList<>();
        for (int i = 0; i < 2; i++) {
            outcomes.add(pool.submit(() -> {
                start.await();
                return metering.appendLateUsage("req-mt-10", 0,
                        "{\"usage\":{\"prompt_tokens\":5000,\"completion_tokens\":1000}}");
            }));
        }
        start.countDown();
        int successes = 0;
        for (var future : outcomes) {
            if (future.get(30, java.util.concurrent.TimeUnit.SECONDS)) {
                successes++;
            }
        }
        pool.shutdownNow();
        assertThat(successes).isEqualTo(1);
        assertThat(jdbc.queryForObject(
                "SELECT usage_revision FROM business_gateway_call_record WHERE request_id = 'req-mt-10'",
                Integer.class)).isEqualTo(2);
    }

    /**
     * 中继链路重设计复审回归：流在最终 usage 帧前中断时，最后一帧是 "usage": null 占位帧——
     * 不得落库成字面量 "null"（会挡住迟到用量回填）；实测行缺输出维度沿旧口径记 0，
     * 成本核算要求输入输出俱在，落 NULL 会被当作未知成本放弃。
     */
    @Test
    void usage为null的占位帧不落库_实测行缺输出维度记零不丢成本() {
        String snapshot = "{\"models\":{\"deepseek/deepseek-chat-upstream\":{\"rate_version\":1,\"cache_in_prompt_tokens\":0,"
                + "\"input_credits_per_ktok\":\"1.7\",\"output_credits_per_ktok\":\"5.1\","
                + "\"cache_read_credits_per_ktok\":\"0.17\",\"cache_write_credits_per_ktok\":\"2.0\","
                + "\"min_charge_credits\":\"0.1\",\"bands\":[],"
                + "\"provider_cost\":{\"price_id\":\"ppr0000000m\",\"currency\":\"USD\","
                + "\"input_per_mtok\":0.27,\"output_per_mtok\":1.1,\"cache_read_per_mtok\":0.027,"
                + "\"cache_write_per_mtok\":0.27}}}}";
        seedStreamingRecord("req-mt-11", snapshot);
        seedStreamingRecord("req-mt-12", snapshot);

        metering.onCallFinished("req-mt-11", 0, "{\"id\":\"c1\",\"choices\":[],\"usage\":null}");
        var placeholder = jdbc.queryForMap(
                "SELECT final_usage_json, usage_precision, input_tokens FROM business_gateway_call_record"
                        + " WHERE request_id = 'req-mt-11'");
        assertThat(placeholder.get("final_usage_json")).isNull(); // 不落字面量 "null"
        assertThat(placeholder.get("usage_precision")).isEqualTo("unknown");
        assertThat(placeholder.get("input_tokens")).isNull();
        // 列保持为空：迟到用量仍可回填
        assertThat(metering.appendLateUsage("req-mt-11", 0,
                "{\"usage\":{\"prompt_tokens\":5000,\"completion_tokens\":1000}}")).isTrue();
        assertThat(jdbc.queryForObject(
                "SELECT final_usage_json FROM business_gateway_call_record WHERE request_id = 'req-mt-11'",
                String.class)).contains("prompt_tokens");

        // 上游给出输入、未给出输出（如 Anthropic 流缺 message_delta 即正常 EOF）：输出记 0，成本照实
        metering.onCallFinished("req-mt-12", 0, "{\"prompt_tokens\":5000}");
        var measured = jdbc.queryForMap(
                "SELECT input_tokens, output_tokens, usage_precision, upstream_cost FROM business_gateway_call_record"
                        + " WHERE request_id = 'req-mt-12'");
        assertThat(((Number) measured.get("input_tokens")).longValue()).isEqualTo(5000L);
        assertThat(((Number) measured.get("output_tokens")).longValue()).isZero();
        assertThat(measured.get("usage_precision")).isEqualTo("measured");
        // 核实成本：5000×0.27/1e6 = 0.00135 USD
        assertThat(new java.math.BigDecimal(String.valueOf(measured.get("upstream_cost"))))
                .isEqualByComparingTo("0.00135");
    }

    private void seedStreamingRecord(String requestId, String snapshot) {
        String seq = String.format("%09d", ++calSeq);
        jdbc.update(
                "INSERT INTO business_gateway_call_record (id, reply_id, account_id, device_id,"
                        + " auth_session_id, owner_type, owner_id, channel_id, model_id, upstream_model_id,"
                        + " request_id, request_digest, retry_seq, status, usage_precision, pricing_snapshot, is_billable)"
                        + " VALUES (?, ?, ?, 'dev00000000m', 'ses00000000m', 'account', ?, 'chn00000000m',"
                        + " 'deepseek/deepseek-chat-upstream', 'deepseek-chat-upstream', ?, ?, 0, 'streaming', 'unknown', ?, 1)",
                "cal" + seq, replyId, accountId, accountId, requestId, "digest" + seq, snapshot);
    }

    private void seedCallRecord(
            String requestId, String status, String upstreamRequestId, Long input, Long output, String precision) {
        String seq = String.format("%09d", ++calSeq);
        jdbc.update(
                "INSERT INTO business_gateway_call_record (id, reply_id, account_id, device_id,"
                        + " auth_session_id, owner_type, owner_id, channel_id, model_id, upstream_model_id,"
                        + " request_id, upstream_request_id, request_digest, retry_seq, status,"
                        + " usage_precision, input_tokens, output_tokens, pricing_snapshot, is_billable)"
                        + " VALUES (?, ?, ?, 'dev00000000m', 'ses00000000m', 'account', ?, 'chn00000000m',"
                        + " 'deepseek/deepseek-chat-upstream', 'deepseek-chat-upstream', ?, ?, ?, 0, ?, ?, ?, ?, ?, 1)",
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
                "{\"models\":{\"deepseek/deepseek-chat-upstream\":{\"rate_version\":1,\"cache_in_prompt_tokens\":0,"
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
                        .content("{\"model\":\"deepseek/deepseek-chat-upstream\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}"))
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
                        .content("{\"reply_id\":\"" + replyId + "\",\"session_id\":\"sess-" + replyId + "\",\"space_id\":\"spc000000008\","
                                + "\"model_id\":\"deepseek/deepseek-chat-upstream\"}"))
                .andExpect(status().isOk());
    }

    private void seedPrice() {
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok, min_charge_credits,"
                        + " effective_from) VALUES ('prc00000000m', 'deepseek/deepseek-chat-upstream', 'deepseek', 0, 1,"
                        + " 1.7, 5.1, 0.17, 2.0, 0.1, '2026-01-01 00:00:00')");
        seedProviderPrice("ppr00000000m", "deepseek", "deepseek/deepseek-chat-upstream");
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
        GatewayProvision.seedChannel(mvc, jdbc, operatorToken, upstream.baseUrl());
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
