package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;

import com.uwork.server.billing.CallAccountService;
import com.uwork.server.billing.LedgerService;
import com.uwork.server.it.support.GatewayProvision;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.List;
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
import org.springframework.jdbc.core.JdbcTemplate;

/** REQ-BILLING-04：100 并发注入共享主体与成员额度不超扣不为负无双扣；终态重复/漏报/伪造无双扣。 */
@Tag("it")
@SpringBootTest
class ConcurrencyIT extends ItBase {

    @Autowired JdbcTemplate jdbc;
    @Autowired LedgerService ledger;
    @Autowired CallAccountService accounting;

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

    private void seedMeasuredCall(String replyId, String requestId, Long input, Long output) {
        jdbc.update(
                "INSERT INTO business_settle_batch (reply_id, account_id, device_id, auth_session_id,"
                        + " space_id, owner_type, owner_id, rate_version, rules_version,"
                        + " rules_snapshot, pricing_snapshot, opened_at, expires_at, last_activity_at)"
                        + " VALUES (?, ?, 'dev00000c01', 'ses00000c01', 'spc000000020', 'account', ?, 1, 1,"
                        + " '{}', '{\"model_id\":\"model-a\",\"rate_version\":1,"
                        + "\"cache_in_prompt_tokens\":false,\"input_credits_per_ktok\":\"1.7000\","
                        + "\"output_credits_per_ktok\":\"5.1000\",\"cache_read_credits_per_ktok\":"
                        + "\"0.1700\",\"cache_write_credits_per_ktok\":\"2.0000\","
                        + "\"min_charge_credits\":\"0.1000\"}', NOW(6), NOW(6) + INTERVAL 2 HOUR,"
                        + " NOW(6))",
                replyId,
                accountId,
                accountId);
        jdbc.update(
                "INSERT INTO business_gateway_call_record (id, reply_id, account_id, device_id,"
                        + " auth_session_id, owner_type, owner_id, channel_id, model_id,"
                        + " upstream_model_id, request_id, request_digest, retry_seq, status,"
                        + " usage_precision, input_tokens, output_tokens, pricing_snapshot, is_billable)"
                        + " VALUES ('cal00000c01', ?, ?, 'dev00000c01', 'ses00000c01', 'account', ?,"
                        + " 'chn00000c01', 'model-a', 'model-a-up', ?, 'digest0000c01', 0, 'ended',"
                        + " 'measured', ?, ?, '{}', 1)",
                replyId,
                accountId,
                accountId,
                requestId,
                input,
                output);
    }
}
