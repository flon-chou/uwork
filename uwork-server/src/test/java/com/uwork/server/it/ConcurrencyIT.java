package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;

import com.uwork.server.common.SessionPrincipal;
import com.uwork.server.commerce.billing.service.CallAccountService;
import com.uwork.server.commerce.billing.service.LedgerService;
import com.uwork.server.commerce.billing.service.RoundService;
import com.uwork.server.it.support.GatewayProvision;
import java.math.BigDecimal;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.dao.PessimisticLockingFailureException;
import org.springframework.jdbc.core.JdbcTemplate;

/** REQ-BILLING-04：100 并发注入共享主体与成员额度不超扣不为负无双扣；终态重复/漏报/伪造无双扣；
 * 固定锁序并发无死锁（§5.5.2-6）。 */
@Tag("it")
@SpringBootTest
class ConcurrencyIT extends ItBase {

    @Autowired JdbcTemplate jdbc;
    @Autowired LedgerService ledger;
    @Autowired CallAccountService accounting;
    @Autowired RoundService roundService;

    private String accountId;

    @BeforeEach
    void setup() {
        jdbc.update("DELETE FROM system_auth_config");
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_settle_batch");
        jdbc.update("DELETE FROM business_gateway_call_record");
        jdbc.update("DELETE FROM business_usage_record");
        ItDatabase.clearLedgerEntries(jdbc);
        jdbc.update("DELETE FROM business_credit_lot");
        jdbc.update("DELETE FROM business_organization_member_quota");
        jdbc.update("DELETE FROM business_billing_subject");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        jdbc.update("INSERT INTO business_account (id, primary_email, email_verified_at,"
                + " display_name, status) VALUES ('acc000000c01', 'concurrency@example.com', NOW(6),"
                + " '并发', 'active')");
        accountId = "acc000000c01";
        // 预建主体行：并发路径全部走纯行锁（避免并发补插的插入意向锁竞态）
        jdbc.update(
                "INSERT INTO business_billing_subject (owner_type, owner_id) VALUES ('account', ?)",
                accountId);
    }

    @Test
    void 百并发共享主体扣减不超扣不为负() throws Exception {
        GatewayProvision.seedLot(jdbc, "lot00000c01a", "account", accountId, "100", true);
        ExecutorService pool = Executors.newFixedThreadPool(20);
        CountDownLatch start = new CountDownLatch(1);
        List<Future<BigDecimal>> futures = new ArrayList<>();
        for (int i = 0; i < 100; i++) {
            final int index = i;
            futures.add(pool.submit(() -> {
                start.await();
                return ledger.consume(new LedgerService.ConsumeOrder(
                                "reply-c-1", "req-c-" + index, 0, 1, "account", accountId,
                                BigDecimal.ONE, 1, null, null, null))
                        .userCharge();
            }));
        }
        start.countDown();
        BigDecimal total = BigDecimal.ZERO;
        for (Future<BigDecimal> future : futures) {
            total = total.add(future.get(60, TimeUnit.SECONDS));
        }
        pool.shutdownNow();
        // 用户累计实扣不超过初始余额；剩余不为负；无双扣（恰 100）
        assertThat(total.compareTo(new BigDecimal("100"))).isZero();
        BigDecimal remaining = jdbc.queryForObject(
                "SELECT remaining FROM business_credit_lot", BigDecimal.class);
        assertThat(remaining.compareTo(BigDecimal.ZERO)).isZero();
        Integer entries = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_ledger_entry WHERE entry_type = 'consume'",
                Integer.class);
        assertThat(entries).isEqualTo(100);
    }

    @Test
    void 百并发共享成员额度不超用不为负() throws Exception {
        jdbc.update(
                "INSERT INTO business_organization (id, name, owner_account_id, status) VALUES"
                        + " ('org000000003', '并发组织', 'acc000000c01', 'active')");
        jdbc.update(
                "INSERT INTO business_organization_member_quota (id, organization_id, account_id,"
                        + " period, quota_credits) VALUES ('mqt00000c01', 'org000000003', ?, '2026-11',"
                        + " 100)",
                accountId);
        jdbc.update(
                "INSERT INTO business_billing_subject (owner_type, owner_id)"
                        + " VALUES ('organization', 'org000000003')");
        GatewayProvision.seedLot(jdbc, "lot00000c01b", "organization", "org000000003", "1000", true);
        ExecutorService pool = Executors.newFixedThreadPool(20);
        CountDownLatch start = new CountDownLatch(1);
        List<Future<BigDecimal>> futures = new ArrayList<>();
        for (int i = 0; i < 100; i++) {
            final int index = i;
            futures.add(pool.submit(() -> {
                start.await();
                return ledger.consume(new LedgerService.ConsumeOrder(
                                "reply-c-2", "req-q-" + index, 0, 1, "organization", "org000000003",
                                BigDecimal.ONE, 1, "org000000003", accountId, "2026-11"))
                        .userCharge();
            }));
        }
        start.countDown();
        BigDecimal total = BigDecimal.ZERO;
        for (Future<BigDecimal> future : futures) {
            total = total.add(future.get(60, TimeUnit.SECONDS));
        }
        pool.shutdownNow();
        assertThat(total.compareTo(new BigDecimal("100"))).isZero();
        BigDecimal used = jdbc.queryForObject(
                "SELECT used_credits FROM business_organization_member_quota", BigDecimal.class);
        assertThat(used.compareTo(new BigDecimal("100"))).isZero(); // 剩余额度不为负（DDL CHECK 同型）
        BigDecimal remaining = jdbc.queryForObject(
                "SELECT remaining FROM business_credit_lot", BigDecimal.class);
        assertThat(remaining.compareTo(new BigDecimal("900"))).isZero();
    }

    @Test
    void 终态重复与网关重启仿真事件漏报伪造均无双扣() {
        // 仿真一次已记账调用（进程内重置在途态＝重启后重放相同结束事件）
        GatewayProvision.seedLot(jdbc, "lot00000c01c", "account", accountId, "50", true);
        seedMeasuredCall("reply-c-3", "req-r-1", 1000L, 1000L);
        var first = accounting.settleCall("req-r-1", 0);
        assertThat(first.alreadyAccounted()).isFalse();
        BigDecimal settledOnce = jdbc.queryForObject(
                "SELECT settled_credits FROM business_settle_batch WHERE reply_id = 'reply-c-3'",
                BigDecimal.class);
        BigDecimal remainingOnce = jdbc.queryForObject(
                "SELECT remaining FROM business_credit_lot", BigDecimal.class);

        // 重复终态/重复回调/伪造重复事件
        assertThat(accounting.settleCall("req-r-1", 0).alreadyAccounted()).isTrue();
        assertThat(accounting.settleCall("req-r-1", 0).alreadyAccounted()).isTrue();
        BigDecimal settledTwice = jdbc.queryForObject(
                "SELECT settled_credits FROM business_settle_batch WHERE reply_id = 'reply-c-3'",
                BigDecimal.class);
        BigDecimal remainingTwice = jdbc.queryForObject(
                "SELECT remaining FROM business_credit_lot", BigDecimal.class);
        assertThat(settledTwice.compareTo(settledOnce)).isZero();
        assertThat(remainingTwice.compareTo(remainingOnce)).isZero();
        Integer usageRows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_usage_record WHERE request_id = 'req-r-1'",
                Integer.class);
        assertThat(usageRows).isEqualTo(1);
    }

    /** §5.5.2-6 固定锁序（主体→成员额度→轮次→调用→lot）：外部批次行锁制造交错点，同轮
     * 「重复预检（主体→轮次）∥ 调用结算」并发不得出现主体↔轮次死锁环；对齐前实际锁序为
     * 调用→轮次→主体，两向持锁等待成环时 InnoDB 检出并回滚一方（可重放不双扣）。 */
    @Test
    void 同轮重复预检与调用结算并发固定锁序无死锁() throws Exception {
        jdbc.update("DELETE FROM business_model_price");
        GatewayProvision.seedPrice(jdbc, "deepseek-chat", 0.1);
        GatewayProvision.seedReadinessFixture(jdbc, "deepseek-chat");
        GatewayProvision.seedLot(jdbc, "lot00000dl01", "account", accountId, "1000", true);
        SessionPrincipal principal = new SessionPrincipal(accountId, "ses00000c01", "dev00000c01", 0);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        List<String> deadlocks = new CopyOnWriteArrayList<>();
        try (Connection blocker = DriverManager.getConnection(
                ItDatabase.dbUrl(), "uwork", "uwork")) {
            blocker.setAutoCommit(false);
            for (int i = 0; i < 30; i++) {
                String replyId = "reply-dl-" + i;
                String requestId = "req-dl-" + i;
                seedMeasuredCall("cdl" + String.format("%09d", i), replyId, requestId, 1L, 1L);
                // 外部锁住批次行＝交错点：结算与预检各自持前序锁后在此排队
                try (PreparedStatement lock = blocker.prepareStatement(
                        "SELECT reply_id FROM business_settle_batch WHERE reply_id = ? FOR UPDATE")) {
                    lock.setString(1, replyId);
                    lock.executeQuery();
                }
                Future<?> settle = pool.submit(
                        () -> swallowDeadlock(deadlocks, () -> accounting.settleCall(requestId, 0)));
                awaitLockWait(blocker, 1, settle);
                Future<?> precheck = pool.submit(() -> swallowDeadlock(
                        deadlocks,
                        () -> roundService.precheck(principal,
                                new com.uwork.server.commerce.billing.dto.PrecheckRequest(
                                        replyId, "sess-" + replyId, "spc000000020", "deepseek-chat"))));
                awaitLockWait(blocker, 2, settle, precheck);
                blocker.commit(); // 释放交错点，两向成环时由 InnoDB 检出回滚一方
                settle.get(60, TimeUnit.SECONDS);
                precheck.get(60, TimeUnit.SECONDS);
            }
        }
        pool.shutdownNow();
        assertThat(deadlocks).isEmpty();
    }

    /** T07 账务-2（F20）：RR 锁前定位读不得污染累计——并发两笔结算，第二笔须看到首笔已确认
     * raw（锁内重读），增量为 0 不重复收最低费。 */
    @Test
    void 并发结算第二笔看到首笔已确认累计不重复收最低费() throws Exception {
        jdbc.update("DELETE FROM business_model_price");
        GatewayProvision.seedPrice(jdbc, "deepseek-chat", 0.1); // 最低费 0.1（与种子快照一致；红：第二笔重复收 0.1）
        GatewayProvision.seedLot(jdbc, "lot00000dl02", "account", accountId, "1000", true);
        seedBatch("reply-dl-2");
        seedCallRecord("cdl0000dl02", "reply-dl-2", "req-dl-a", 1L, 1L);
        seedCallRecord("cdl0000dl03", "reply-dl-2", "req-dl-b", 1L, 1L);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        List<String> deadlocks = new CopyOnWriteArrayList<>();
        try (Connection blocker = DriverManager.getConnection(
                ItDatabase.dbUrl(), "uwork", "uwork")) {
            blocker.setAutoCommit(false);
            try (PreparedStatement lock = blocker.prepareStatement(
                    "SELECT reply_id FROM business_settle_batch WHERE reply_id = 'reply-dl-2' FOR UPDATE")) {
                lock.executeQuery();
            }
            Future<?> a = pool.submit(
                    () -> swallowDeadlock(deadlocks, () -> accounting.settleCall("req-dl-a", 0)));
            Future<?> b = pool.submit(
                    () -> swallowDeadlock(deadlocks, () -> accounting.settleCall("req-dl-b", 0)));
            // 两笔各自完成定位读（RR 快照建立）并阻塞于批次行锁后放行
            awaitLockWait(blocker, 2, a, b);
            blocker.commit();
            a.get(60, TimeUnit.SECONDS);
            b.get(60, TimeUnit.SECONDS);
        }
        pool.shutdownNow();
        assertThat(deadlocks).isEmpty();
        BigDecimal settled = jdbc.queryForObject(
                "SELECT settled_credits FROM business_settle_batch WHERE reply_id = 'reply-dl-2'",
                BigDecimal.class);
        assertThat(settled.compareTo(new BigDecimal("0.1"))).isZero(); // 最低费只收一次
    }

    /** T07 账务-3（F21）：「能否新准入」与「能否给已发调用结算」分开——frozen 主体不阻断
     * 已发送调用的结算（实扣封顶、尾差平台承担），新准入拒绝由守卫负责。 */
    @Test
    void frozen主体不阻断已发调用结算() {
        GatewayProvision.seedLot(jdbc, "lot00000dl03", "account", accountId, "50", true);
        seedBatch("reply-dl-3");
        seedCallRecord("cdl0000dl04", "reply-dl-3", "req-dl-f", 1000L, 1000L);
        jdbc.update(
                "UPDATE business_billing_subject SET status = 'frozen'"
                        + " WHERE owner_type = 'account' AND owner_id = ?",
                accountId);
        var result = accounting.settleCall("req-dl-f", 0);
        assertThat(result.alreadyAccounted()).isFalse();
        // raw = 1000/1000×1.7 + 1000/1000×5.1 = 6.8，主体 frozen 仍正常记账
        assertThat(result.userCharge().compareTo(new BigDecimal("6.8"))).isZero();
        BigDecimal settled = jdbc.queryForObject(
                "SELECT settled_credits FROM business_settle_batch WHERE reply_id = 'reply-dl-3'",
                BigDecimal.class);
        assertThat(settled.compareTo(new BigDecimal("6.8"))).isZero();
    }

    /** T07 账务-5：最低费参与集仅含最终确认可收费调用（失败重试/unknown/未调用不提高轮最低费）。 */
    @Test
    void 最低费参与集仅含最终确认可收费调用() {
        jdbc.update("DELETE FROM business_model_price");
        GatewayProvision.seedPrice(jdbc, "deepseek-chat", 1); // deepseek-chat 最低费 1
        // deepseek-reasoner 最低费 10（不在任何已确认参与集内时不得提高轮最低费）
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok, min_charge_credits,"
                        + " effective_from) VALUES ('prc00000dl04', 'deepseek-reasoner', 'deepseek', 0, 1,"
                        + " 0.21, 0.84, 0, 0, 10, '2026-01-01 00:00:00')");
        GatewayProvision.seedLot(jdbc, "lot00000dl04", "account", accountId, "1000", true);
        seedBatch("reply-dl-5");
        seedCallRecord("cdl0000dl05", "reply-dl-5", "req-dl-5a", 1000L, 1000L); // deepseek-chat raw 6.8
        // B 的三种未确认形态：自动重试失败（is_billable=0）、unknown、只获准未调用（无记录）
        jdbc.update(
                "INSERT INTO business_gateway_call_record (id, reply_id, account_id, device_id,"
                        + " auth_session_id, owner_type, owner_id, channel_id, model_id,"
                        + " upstream_model_id, request_id, request_digest, retry_seq, status,"
                        + " usage_precision, input_tokens, output_tokens, pricing_snapshot, is_billable)"
                        + " VALUES ('cdl0000dl06', 'reply-dl-5', ?, 'dev00000c01', 'ses00000c01',"
                        + " 'account', ?, 'chn00000c01', 'deepseek-reasoner', 'deepseek-reasoner', 'req-dl-5f', 'dgf', 0,"
                        + " 'failed', 'measured', 100000, 100000, '{}', 0)",
                accountId,
                accountId);
        jdbc.update(
                "INSERT INTO business_gateway_call_record (id, reply_id, account_id, device_id,"
                        + " auth_session_id, owner_type, owner_id, channel_id, model_id,"
                        + " upstream_model_id, request_id, request_digest, retry_seq, status,"
                        + " usage_precision, pricing_snapshot, is_billable)"
                        + " VALUES ('cdl0000dl07', 'reply-dl-5', ?, 'dev00000c01', 'ses00000c01',"
                        + " 'account', ?, 'chn00000c01', 'deepseek-reasoner', 'deepseek-reasoner', 'req-dl-5u', 'dgu', 0,"
                        + " 'ended', 'unknown', '{}', 1)",
                accountId,
                accountId);
        var result = accounting.settleCall("req-dl-5a", 0);
        // 轮最低费只由已确认可收费的 deepseek-chat（min 1）参与：due = ceil4(max(6.8, 1)) = 6.8
        assertThat(result.increment().compareTo(new BigDecimal("6.8"))).isZero();
    }

    private interface QuietAction {
        void run();
    }

    private void swallowDeadlock(List<String> deadlocks, QuietAction action) {
        try {
            action.run();
        } catch (PessimisticLockingFailureException e) {
            // 1213 死锁回滚可翻译为 DeadlockLoserDataAccessException 或 CannotAcquireLockException
            deadlocks.add(String.valueOf(e.getMessage()));
        }
    }

    /** 等待行锁等待数达标；INNODB_TRX.trx_state 对 starting index read 阶段的等待不显示
     * LOCK WAIT（SHOW ENGINE INNODB STATUS 可见），故用 data_lock_waits 计数。 */
    private void awaitLockWait(Connection monitor, int expected, Future<?>... watched) throws Exception {
        long deadline = System.currentTimeMillis() + 15_000;
        while (System.currentTimeMillis() < deadline) {
            try (Statement st = monitor.createStatement();
                    ResultSet rs = st.executeQuery(
                            "SELECT COUNT(*) FROM performance_schema.data_lock_waits")) {
                rs.next();
                if (rs.getInt(1) >= expected) {
                    return;
                }
            }
            for (Future<?> f : watched) {
                if (f.isDone()) {
                    f.get(); // 提前完成＝未按预期阻塞，直接抛出其结果/异常
                    throw new AssertionError("被观察线程未阻塞即完成");
                }
            }
            Thread.sleep(50);
        }
        throw new AssertionError("等待 " + expected + " 个行锁等待超时（交错编排失败）");
    }

    private void seedMeasuredCall(String replyId, String requestId, Long input, Long output) {
        seedMeasuredCall("cal00000c01", replyId, requestId, input, output);
    }

    private void seedMeasuredCall(String id, String replyId, String requestId, Long input, Long output) {
        seedBatch(replyId);
        seedCallRecord(id, replyId, requestId, input, output);
    }

    /** open 批次种子（账务用例基座；快照与 seedCallRecord 的模型子集一致；session_id 对齐重放口径）。 */
    private void seedBatch(String replyId) {
        jdbc.update(
                "INSERT INTO business_settle_batch (reply_id, account_id, device_id, auth_session_id,"
                        + " session_id, space_id, owner_type, owner_id, rate_version, rules_version,"
                        + " rules_snapshot, pricing_snapshot, opened_at, expires_at, last_activity_at)"
                        + " VALUES (?, ?, 'dev00000c01', 'ses00000c01', ?, 'spc000000020', 'account', ?, 1, 1,"
                        + " '{}', '{\"model_id\":\"deepseek-chat\",\"rate_version\":1,"
                        + "\"cache_in_prompt_tokens\":false,\"input_credits_per_ktok\":\"1.7000\","
                        + "\"output_credits_per_ktok\":\"5.1000\",\"cache_read_credits_per_ktok\":"
                        + "\"0.1700\",\"cache_write_credits_per_ktok\":\"2.0000\","
                        + "\"min_charge_credits\":\"0.1000\"}', NOW(6), NOW(6) + INTERVAL 2 HOUR,"
                        + " NOW(6))",
                replyId,
                accountId,
                "sess-" + replyId,
                accountId);
    }

    /** measured 调用记录种子（不含批次——同轮多调用用 seedBatch 一次）。 */
    private void seedCallRecord(String id, String replyId, String requestId, Long input, Long output) {
        jdbc.update(
                "INSERT INTO business_gateway_call_record (id, reply_id, account_id, device_id,"
                        + " auth_session_id, owner_type, owner_id, channel_id, model_id,"
                        + " upstream_model_id, request_id, request_digest, retry_seq, status,"
                        + " usage_precision, input_tokens, output_tokens, pricing_snapshot, is_billable)"
                        + " VALUES (?, ?, ?, 'dev00000c01', 'ses00000c01', 'account', ?,"
                        + " 'chn00000c01', 'deepseek-chat', 'deepseek-chat-up', ?, 'digest0000c01', 0, 'ended',"
                        + " 'measured', ?, ?, '{\"models\":{\"deepseek-chat\":{\"rate_version\":1,"
                        + "\"cache_in_prompt_tokens\":false,\"input_credits_per_ktok\":\"1.7000\","
                        + "\"output_credits_per_ktok\":\"5.1000\",\"cache_read_credits_per_ktok\":"
                        + "\"0.1700\",\"cache_write_credits_per_ktok\":\"2.0000\","
                        + "\"min_charge_credits\":\"0.1000\",\"bands\":[]}}}', 1)",
                id,
                replyId,
                accountId,
                accountId,
                requestId,
                input,
                output);
    }
}
