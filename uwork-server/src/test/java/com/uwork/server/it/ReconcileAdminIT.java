package com.uwork.server.it;

import com.uwork.server.modelgateway.relay.service.MeteringEndpoint;
import com.uwork.server.commerce.billing.dao.ReconcileRunRepository;
import com.uwork.server.commerce.billing.service.CallAccountService;
import com.uwork.server.commerce.billing.service.ReconcileJob;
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
import com.uwork.server.it.support.GatewayProvision;
import com.uwork.server.platform.mail.manager.DevLogMailSender;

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
    @Autowired com.uwork.server.commerce.billing.service.ReconcileJob reconcile;
    @Autowired com.uwork.server.commerce.billing.service.CallAccountService accounting;
    @Autowired com.uwork.server.commerce.billing.dao.ReconcileRunRepository runs;
    @Autowired com.uwork.server.modelgateway.relay.service.MeteringEndpoint metering;

    String operatorToken;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM system_reconcile_run");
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

    /** T09 对账-2：正常在途（阈值内）不误报；超期未配对/ended 未结算必进告警，不被 accounted_at 过滤掉；
     * GET 只读已保存任务结果（查询无写副作用）。 */
    @Test
    void 对账2_正常在途不误报超期与漏记必进告警且查询只读() throws Exception {
        java.time.Instant now = java.time.Instant.now();
        // 触发未配对运行：种子调用（created_at=NOW，无 usage_record）＝正常在途 → 不误报
        reconcile.runUnpaired(now.minusSeconds(3600), now);
        mvc.perform(get("/api/v1/admin/reconcile/unpaired")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(0))
                .andExpect(jsonPath("$.has_results").value(true));
        // 超期未配对：回溯 created_at 并清 accounted_at（真实「超期仍未配对」态）→ 进告警
        jdbc.update(
                "UPDATE business_gateway_call_record SET created_at = '2020-01-01 00:00:00',"
                        + " accounted_at = NULL WHERE request_id = 'req-rc-1'");
        reconcile.runUnpaired(java.time.Instant.parse("2020-01-01T00:00:00Z"), now.plusSeconds(3600));
        mvc.perform(get("/api/v1/admin/reconcile/unpaired")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(1))
                .andExpect(jsonPath("$.items[0].request_id").value("req-rc-1"));
        // 查询无写副作用：重复 GET 不新增运行/告警
        int runsBefore = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_reconcile_run", Integer.class);
        mvc.perform(get("/api/v1/admin/reconcile/unpaired")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk());
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_reconcile_run", Integer.class)).isEqualTo(runsBefore);
        // 三口径 GET（daily/hourly）读取已保存结果（先直调触发）
        reconcile.dailyIdentity();
        reconcile.hourlyUsage();
        mvc.perform(get("/api/v1/admin/reconcile/daily")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.healthy").value(true))
                .andExpect(jsonPath("$.has_results").value(true));
        mvc.perform(get("/api/v1/admin/reconcile/hourly")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.healthy").value(true))
                .andExpect(jsonPath("$.has_results").value(true));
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
        // T09 对账-4：按生产 ref 关联造数（consume 流水 ref_type='usage'、ref_id=request_id），
        // 不再用与生产 ref_type 不同的伪造夹具
        jdbc.update("INSERT INTO business_credit_ledger_entry (lot_id, owner_type, owner_id,"
                + " entry_type, delta, balance_after, ref_type, ref_id, rate_version, idempotency_key)"
                + " VALUES ('lot0000000r', 'account', 'acc0000000r', 'consume', -30, 70, 'usage',"
                + " 'req-rc-1', 1, 'consume:reply-rc-1:0')");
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

    /** T09 对账-1：核对两侧之间完成正常结算 → 锁内复验不误冻结；真差异在锁内复核后才冻结一次。 */
    @org.junit.jupiter.api.Test
    void 对账1_两侧间完成结算不误冻结真差异锁内复核后冻结一次() throws Exception {
        // 种子：网关侧 measured＋accounted（1000 tokens），账本侧无 usage → 表观差异 100%
        jdbc.update(
                "INSERT INTO business_gateway_call_record (id, reply_id, account_id, device_id,"
                        + " auth_session_id, owner_type, owner_id, channel_id, model_id, request_id,"
                        + " request_digest, status, usage_precision, input_tokens, output_tokens,"
                        + " is_billable, accounted_at, created_at, pricing_snapshot)"
                        + " VALUES ('cal0000000d1', 'reply-rc-1', 'acc0000000r', 'dev0000000r',"
                        + " 'ses0000000r', 'account', 'acc0000000r', 'chn0000000r', 'model-a',"
                        + " 'req-rc-d1', '" + "d".repeat(64) + "', 'ended', 'measured', 500, 500,"
                        + " 1, NOW(6), NOW(6), '{}')");
        java.util.concurrent.ExecutorService pool =
                java.util.concurrent.Executors.newSingleThreadExecutor();
        try (java.sql.Connection blocker = java.sql.DriverManager.getConnection(
                ItDatabase.dbUrl(), "uwork", "uwork")) {
            blocker.setAutoCommit(false);
            // 交错点：外部持有主体行锁——对账线程在外层读后阻塞于冻结前的主体锁
            try (java.sql.PreparedStatement lock = blocker.prepareStatement(
                    "SELECT owner_id FROM business_billing_subject WHERE owner_type = 'account'"
                            + " AND owner_id = 'acc0000000r' FOR UPDATE")) {
                lock.executeQuery();
            }
            java.util.concurrent.Future<?> run = pool.submit(() -> reconcile.hourlyUsage());
            awaitLockWait(blocker, run);
            // 两侧之间完成正常结算：usage_record 落库（recorded 追平 gw）→ 释放锁
            jdbc.update(
                    "INSERT INTO business_usage_record (id, request_id, retry_seq, reply_id,"
                            + " model_id, seq, source, `precision`, is_billable, input_tokens,"
                            + " output_tokens, non_token_items, pricing_snapshot)"
                            + " VALUES ('usr0000000d1', 'req-rc-d1', 0, 'reply-rc-1', 'model-a',"
                            + " 1, 'model_call', 'measured', 1, 500, 500, '{}', '{}')");
            blocker.commit();
            run.get(30, java.util.concurrent.TimeUnit.SECONDS);
        }
        pool.shutdownNow();
        // 不误冻结
        assertThat(jdbc.queryForObject(
                "SELECT status FROM business_billing_subject WHERE owner_type = 'account'"
                        + " AND owner_id = 'acc0000000r'", String.class)).isEqualTo("active");
        // 真差异：移除 usage_record 后重跑 → 锁内复核仍差异 → 冻结恰一次
        jdbc.update("DELETE FROM business_usage_record WHERE request_id = 'req-rc-d1'");
        jdbc.update("DELETE FROM system_reconcile_run WHERE job_kind = 'hourly'"); // 新周期重触发
        var alerts = reconcile.hourlyUsage();
        assertThat(alerts).isNotEmpty();
        assertThat(jdbc.queryForObject(
                "SELECT status FROM business_billing_subject WHERE owner_type = 'account'"
                        + " AND owner_id = 'acc0000000r'", String.class)).isEqualTo("frozen");
        Integer audits = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'reconcile.usage_unpaired'",
                Integer.class);
        assertThat(audits).isEqualTo(1);
    }

    /** 等待对账线程进入主体锁等待（data_lock_waits 计数；确定性交错）。 */
    private void awaitLockWait(java.sql.Connection monitor, java.util.concurrent.Future<?> watched)
            throws Exception {
        long deadline = System.currentTimeMillis() + 15_000;
        while (System.currentTimeMillis() < deadline) {
            try (java.sql.Statement st = monitor.createStatement();
                    java.sql.ResultSet rs = st.executeQuery(
                            "SELECT COUNT(*) FROM performance_schema.data_lock_waits")) {
                rs.next();
                if (rs.getInt(1) >= 1) {
                    return;
                }
            }
            if (watched.isDone()) {
                watched.get();
                throw new AssertionError("对账线程未阻塞于主体锁即完成");
            }
            Thread.sleep(50);
        }
        throw new AssertionError("等待主体锁等待超时（交错编排失败）");
    }

    /** T09 对账-3：双实例竞争同周期恰一执行；崩溃实例（过期租期）可被抢占重算；同周期不重复告警。 */
    @org.junit.jupiter.api.Test
    void 对账3_双实例竞争与中断重启恢复且同周期不重复告警() throws Exception {
        // 真差异种子（冻结路径）
        jdbc.update(
                "INSERT INTO business_gateway_call_record (id, reply_id, account_id, device_id,"
                        + " auth_session_id, owner_type, owner_id, channel_id, model_id, request_id,"
                        + " request_digest, status, usage_precision, input_tokens, output_tokens,"
                        + " is_billable, accounted_at, created_at, pricing_snapshot)"
                        + " VALUES ('cal0000000d2', 'reply-rc-1', 'acc0000000r', 'dev0000000r',"
                        + " 'ses0000000r', 'account', 'acc0000000r', 'chn0000000r', 'model-a',"
                        + " 'req-rc-d2', '" + "e".repeat(64) + "', 'ended', 'measured', 700, 300,"
                        + " 1, NOW(6), NOW(6), '{}')");
        // 双实例并发同周期：恰一执行（另一实例返回已保存/跳过）
        java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newFixedThreadPool(2);
        java.util.concurrent.CountDownLatch start = new java.util.concurrent.CountDownLatch(1);
        java.util.List<java.util.concurrent.Future<?>> outcomes = new java.util.ArrayList<>();
        for (int i = 0; i < 2; i++) {
            outcomes.add(pool.submit(() -> {
                start.await();
                return reconcile.hourlyUsage();
            }));
        }
        start.countDown();
        outcomes.get(0).get(30, java.util.concurrent.TimeUnit.SECONDS);
        outcomes.get(1).get(30, java.util.concurrent.TimeUnit.SECONDS);
        pool.shutdownNow();
        Integer runRows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_reconcile_run WHERE job_kind = 'hourly'", Integer.class);
        assertThat(runRows).isEqualTo(1);
        Integer audits = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'reconcile.usage_unpaired'",
                Integer.class);
        assertThat(audits).isEqualTo(1); // 同周期不重复告警
        assertThat(jdbc.queryForObject(
                "SELECT status FROM business_billing_subject WHERE owner_type = 'account'"
                        + " AND owner_id = 'acc0000000r'", String.class)).isEqualTo("frozen");
        // 任务中断重启：过期租期行可被抢占重算（结果覆盖、不重复冻结）
        // 中断模拟：崩溃实例遗留 running 行＋过期租期 → 可被抢占重算
        jdbc.update(
                "UPDATE system_reconcile_run SET status = 'running',"
                        + " lease_expires_at = '2020-01-01 00:00:00' WHERE job_kind = 'hourly'");
        jdbc.update("UPDATE business_billing_subject SET status = 'active' WHERE owner_id = 'acc0000000r'");
        var again = reconcile.hourlyUsage(); // 抢占重算
        assertThat(again).isNotEmpty();
        Integer auditsAfter = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'reconcile.usage_unpaired'",
                Integer.class);
        assertThat(auditsAfter).isEqualTo(2); // 新一次真实复核后冻结（抢占＝新执行）
        // 结果可按周期读取（GET 只读）
        mvc.perform(get("/api/v1/admin/reconcile/hourly")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.has_results").value(true));
    }

    /** T09 对账-4：同账号重叠两轮、组织轮与个人轮时间重叠——各轮只含自己的流水（真实关联键）。 */
    @org.junit.jupiter.api.Test
    void 对账4_重叠两轮各含自己流水不用伪造ref_type() throws Exception {
        // 两轮真实记账（真实调用链 settleCall：usage_record＋consume 流水 ref_type='usage'）
        GatewayProvision.seedLot(jdbc, "lot0000000d3", "account", "acc0000000r", "1000", true);
        seedRealSettledRound("reply-ov-a", "req-ov-a1", 1000L, 1000L); // raw 6.8
        seedRealSettledRound("reply-ov-b", "req-ov-b1", 2000L, 2000L); // raw 13.6
        var detailA = reconcileViaHttp("reply-ov-a");
        var entriesA = (java.util.List<?>) detailA.get("ledger_entries");
        assertThat(entriesA.size()).isEqualTo(1);
        assertThat(jdbc.queryForObject(
                "SELECT ref_id FROM business_credit_ledger_entry WHERE ref_type = 'usage'"
                        + " AND ref_id = 'req-ov-a1'", String.class)).isEqualTo("req-ov-a1");
        // 轮 A 明细不含轮 B 流水（按关联键而非时间窗——两轮时间完全重叠）
        assertThat(String.valueOf(detailA.get("ledger_entries"))).doesNotContain("req-ov-b1");
        var detailB = reconcileViaHttp("reply-ov-b");
        assertThat(String.valueOf(detailB.get("ledger_entries"))).doesNotContain("req-ov-a1");
    }

    /** 直调真实结算链产生样本（usage_record＋consume 流水；不用伪造 ref_type 造数）。 */
    private void seedRealSettledRound(String replyId, String requestId, long input, long output) {
        jdbc.update(
                "INSERT INTO business_settle_batch (reply_id, account_id, device_id, auth_session_id,"
                        + " space_id, owner_type, owner_id, status, rate_version, rules_version,"
                        + " rules_snapshot, pricing_snapshot, expires_at, last_activity_at)"
                        + " VALUES (?, 'acc0000000r', 'dev0000000r', 'ses0000000r', 'sp-rc',"
                        + " 'account', 'acc0000000r', 'open', 1, 1, '{}', '{}',"
                        + " DATE_ADD(NOW(6), INTERVAL 1 HOUR), NOW(6))",
                replyId);
        jdbc.update(
                "INSERT INTO business_gateway_call_record (id, reply_id, account_id, device_id,"
                        + " auth_session_id, owner_type, owner_id, channel_id, model_id, request_id,"
                        + " request_digest, status, usage_precision, input_tokens, output_tokens,"
                        + " is_billable, created_at, pricing_snapshot)"
                        + " VALUES (CONCAT('cal', LEFT(MD5(?), 8)), ?, 'acc0000000r', 'dev0000000r',"
                        + " 'ses0000000r', 'account', 'acc0000000r', 'chn0000000r', 'model-a', ?,"
                        + " '" + "f".repeat(64) + "', 'ended', 'measured', ?, ?, 1, NOW(6),"
                        + " '{\"models\":{\"model-a\":{\"rate_version\":1,"
                        + "\"cache_in_prompt_tokens\":false,\"input_credits_per_ktok\":\"1.7\","
                        + "\"output_credits_per_ktok\":\"5.1\",\"cache_read_credits_per_ktok\":\"0.17\","
                        + "\"cache_write_credits_per_ktok\":\"2.0\",\"min_charge_credits\":\"0.1\","
                        + "\"bands\":[]}}}')",
                requestId, replyId, requestId, input, output);
        accounting.settleCall(requestId, 0);
    }

    private java.util.Map<String, Object> reconcileViaHttp(String replyId) throws Exception {
        String body = mvc.perform(get("/api/v1/admin/reconcile/rounds/" + replyId)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        return new tools.jackson.databind.ObjectMapper().readValue(
                body, java.util.Map.class);
    }

    /** T09 对账-5：unknown 闭合与迟到证据在 daily/hourly/轮明细四处对同一事实解释一致；
     * 平台承担与晚到成本不混入漏扣告警。 */
    @Test
    void 对账5_unknown闭合与迟到证据四处解释一致() throws Exception {
        // unknown 明确终结（不扣用户；批次零额恒等）
        String snapshot = "{\"models\":{\"model-a\":{\"rate_version\":1,"
                + "\"cache_in_prompt_tokens\":false,\"input_credits_per_ktok\":\"1.7\","
                + "\"output_credits_per_ktok\":\"5.1\",\"cache_read_credits_per_ktok\":\"0.17\","
                + "\"cache_write_credits_per_ktok\":\"2.0\",\"min_charge_credits\":\"0.1\","
                + "\"bands\":[],\"provider_cost\":{\"price_id\":\"ppr0000000m\",\"currency\":\"USD\","
                + "\"input_per_mtok\":0.27,\"output_per_mtok\":1.1,\"cache_read_per_mtok\":0.027,"
                + "\"cache_write_per_mtok\":0.27}}}}";
        jdbc.update(
                "INSERT INTO business_gateway_call_record (id, reply_id, account_id, device_id,"
                        + " auth_session_id, owner_type, owner_id, channel_id, model_id, request_id,"
                        + " request_digest, status, usage_precision, is_billable, accounted_at,"
                        + " created_at, pricing_snapshot)"
                        + " VALUES ('cal0000000u1', 'reply-rc-1', 'acc0000000r', 'dev0000000r',"
                        + " 'ses0000000r', 'account', 'acc0000000r', 'chn0000000r', 'model-a',"
                        + " 'req-rc-u1', '" + "u".repeat(64) + "', 'ended', 'unknown', 1, NULL,"
                        + " NOW(6), ?)",
                snapshot);
        accounting.settleCall("req-rc-u1", 0);
        // ① daily：恒等成立（unknown 无 consume 流水、批次三额 0/0/0）
        assertThat(reconcile.dailyIdentity()).isEmpty();
        // ② hourly：unknown 不计网关侧 tokens（precision 过滤）→ 无漏扣告警
        assertThat(reconcile.hourlyUsage()).isEmpty();
        // ③ 迟到证据：只追加修订与核实成本，不改变 tokens 事实
        boolean revised = metering.appendLateUsage("req-rc-u1", 0,
                "{\"usage\":{\"prompt_tokens\":5000,\"completion_tokens\":1000}}");
        assertThat(revised).isTrue();
        // ④ 迟到后 hourly 仍无告警（晚到成本不混入漏扣；usage_revision 只追加不改事实）
        jdbc.update("DELETE FROM system_reconcile_run WHERE job_kind = 'hourly'");
        assertThat(reconcile.hourlyUsage()).isEmpty();
        // ⑤ 四处一致：轮明细显示 unknown＋修订证据＋核实成本；daily/hourly GET 均健康
        var detail = reconcileViaHttp("reply-rc-1");
        assertThat(String.valueOf(detail.get("gateway_calls"))).contains("upstream_cost");
        assertThat(String.valueOf(detail.get("usage_records"))).contains("usage_revision=1");
        mvc.perform(get("/api/v1/admin/reconcile/daily")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.healthy").value(true));
        mvc.perform(get("/api/v1/admin/reconcile/hourly")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.healthy").value(true));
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
                com.uwork.server.commerce.billing.service.ReconcileJob.class.getDeclaredMethods()) {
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
