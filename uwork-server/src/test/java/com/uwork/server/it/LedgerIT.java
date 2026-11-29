package com.uwork.server.it;

import com.uwork.server.commerce.billing.model.CreditLotDO;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.uwork.server.commerce.billing.dao.CreditLotRepository;
import com.uwork.server.commerce.billing.service.IdempotencyKeys;
import com.uwork.server.commerce.billing.service.LedgerService;
import com.uwork.server.commerce.billing.dao.MemberQuotaRepository;
import java.math.BigDecimal;
import java.time.Instant;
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
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;

/** 积分账本底座（§5.5.1/§5.10.3）：FIFO 扣减、幂等、行锁并发、只追加红验（REQ-BILLING-04）。 */
@Tag("it")
@SpringBootTest
class LedgerIT extends ItBase {

    @Autowired JdbcTemplate jdbc;
    @Autowired LedgerService ledger;
    @Autowired CreditLotRepository lots;
    @Autowired MemberQuotaRepository quotas;

    @BeforeEach
    void clean() throws Exception {
        // 只追加触发器同样拦测试清理：以 root（ItDatabase 同型直连）先摘、清、再原样重建
        try (java.sql.Connection conn = java.sql.DriverManager.getConnection(
                ItDatabase.dbUrl(), "uwork", "uwork");
                java.sql.Statement st = conn.createStatement()) {
            st.execute("DROP TRIGGER IF EXISTS ledger_no_update");
            st.execute("DROP TRIGGER IF EXISTS ledger_no_delete");
            jdbc.update("DELETE FROM business_credit_ledger_entry");
            jdbc.update("DELETE FROM business_credit_lot");
            jdbc.update("DELETE FROM business_organization_member_quota");
            jdbc.update("DELETE FROM business_billing_subject");
            st.execute("CREATE TRIGGER ledger_no_update BEFORE UPDATE ON business_credit_ledger_entry"
                    + " FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT ="
                    + " 'business_credit_ledger_entry is append-only'");
            st.execute("CREATE TRIGGER ledger_no_delete BEFORE DELETE ON business_credit_ledger_entry"
                    + " FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT ="
                    + " 'business_credit_ledger_entry is append-only'");
        }
    }

    @Test
    void 算例3_组织额度硬边界与平台尾差与双lot拆分() {
        // 组织 lot1=30、lot2=100；成员额度 10000 已用 9950；最终应计 82.25（§5.10.3）
        lots.insert("lot000000001", "organization", "org000000001", "purchase",
                new BigDecimal("30"), Instant.parse("2027-01-01T00:00:00Z"), "{}");
        lots.insert("lot000000002", "organization", "org000000001", "purchase",
                new BigDecimal("100"), Instant.parse("2027-06-01T00:00:00Z"), "{}");
        quotas.insert("mqt000000001", "org000000001", "acc000000001", "2026-11", new BigDecimal("10000"));
        jdbc.update("UPDATE business_organization_member_quota SET used_credits = 9950 WHERE id = 'mqt000000001'");

        LedgerService.ConsumeResult result = ledger.consume(new LedgerService.ConsumeOrder(
                "reply-1", "req-0001", 0, 1, "organization", "org000000001",
                new BigDecimal("82.25"), 1, "org000000001", "acc000000001", "2026-11"));

        assertThat(result.userCharge().compareTo(new BigDecimal("50"))).isZero();
        assertThat(result.platformCovered().compareTo(new BigDecimal("32.25"))).isZero();
        assertThat(result.replayed()).isFalse();
        assertThat(result.entries()).isEqualTo(2);

        List<CreditLotDO> after = lots.listAll("organization", "org000000001");
        assertThat(after.get(0).remaining().compareTo(BigDecimal.ZERO)).isZero(); // lot1 扣 30
        assertThat(after.get(1).remaining().compareTo(new BigDecimal("80"))).isZero(); // lot2 扣 20

        // 成员 used 精确 10000（平台承担不进 used；DDL CHECK used<=quota 同时是红验）
        var quota = quotas.find("org000000001", "acc000000001", "2026-11").orElseThrow();
        assertThat(quota.usedCredits().compareTo(new BigDecimal("10000"))).isZero();

        // 流水两条 consume，负 delta、lot 级 balance_after
        Integer entries = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_ledger_entry WHERE entry_type = 'consume'"
                        + " AND ref_id = 'req-0001'",
                Integer.class);
        assertThat(entries).isEqualTo(2);
        BigDecimal balanceAfter1 = jdbc.queryForObject(
                "SELECT balance_after FROM business_credit_ledger_entry WHERE lot_id = 'lot000000001'",
                BigDecimal.class);
        assertThat(balanceAfter1.compareTo(BigDecimal.ZERO)).isZero();
    }

    @Test
    void 个人主体_余额充足全扣与余额不足封顶() {
        lots.insert("lot000000003", "account", "acc000000002", "purchase",
                new BigDecimal("30"), Instant.parse("2027-01-01T00:00:00Z"), "{}");
        lots.insert("lot000000004", "account", "acc000000002", "purchase",
                new BigDecimal("100"), Instant.parse("2027-06-01T00:00:00Z"), "{}");

        LedgerService.ConsumeResult full = ledger.consume(new LedgerService.ConsumeOrder(
                "reply-2", "req-0002", 0, 1, "account", "acc000000002",
                new BigDecimal("82.25"), 1, null, null, null));
        assertThat(full.userCharge().compareTo(new BigDecimal("82.25"))).isZero();
        assertThat(full.platformCovered().compareTo(BigDecimal.ZERO)).isZero();
        assertThat(lots.listAll("account", "acc000000002").get(1).remaining()
                        .compareTo(new BigDecimal("47.75")))
                .isZero(); // FIFO 30+52.25，余额 47.75（§5.10.3 个人对照）

        // 余额仅剩 50 的主体：实扣 50、尾差平台承担
        lots.insert("lot000000005", "account", "acc000000003", "purchase",
                new BigDecimal("50"), Instant.parse("2027-01-01T00:00:00Z"), "{}");
        LedgerService.ConsumeResult capped = ledger.consume(new LedgerService.ConsumeOrder(
                "reply-3", "req-0003", 0, 1, "account", "acc000000003",
                new BigDecimal("82.25"), 1, null, null, null));
        assertThat(capped.userCharge().compareTo(new BigDecimal("50"))).isZero();
        assertThat(capped.platformCovered().compareTo(new BigDecimal("32.25"))).isZero();
    }

    @Test
    void 重复幂等键第二次不产生新流水() {
        lots.insert("lot000000006", "account", "acc000000004", "purchase",
                new BigDecimal("100"), null, "{}");
        LedgerService.ConsumeOrder order = new LedgerService.ConsumeOrder(
                "reply-4", "req-0004", 0, 1, "account", "acc000000004",
                new BigDecimal("20"), 1, null, null, null);
        LedgerService.ConsumeResult first = ledger.consume(order);
        assertThat(first.replayed()).isFalse();

        LedgerService.ConsumeResult second = ledger.consume(order);
        assertThat(second.replayed()).isTrue();
        assertThat(second.userCharge().compareTo(BigDecimal.ZERO)).isZero();
        assertThat(ledgerCount("req-0004")).isEqualTo(1);
        assertThat(lots.listAll("account", "acc000000004").get(0).remaining()
                        .compareTo(new BigDecimal("80")))
                .isZero(); // 余额不变，无双扣
    }

    @Test
    void 并发同主体扣减不超扣不为负() throws Exception {
        lots.insert("lot000000007", "account", "acc000000005", "purchase",
                new BigDecimal("100"), null, "{}");
        ExecutorService pool = Executors.newFixedThreadPool(2);
        CountDownLatch start = new CountDownLatch(1);
        Future<BigDecimal>[] results = new Future[2];
        for (int i = 0; i < 2; i++) {
            final int idx = i;
            results[idx] = pool.submit(() -> {
                start.await();
                return ledger.consume(new LedgerService.ConsumeOrder(
                                "reply-5", "req-0005-" + idx, 0, 1, "account", "acc000000005",
                                new BigDecimal("60"), 1, null, null, null))
                        .userCharge();
            });
        }
        start.countDown();
        BigDecimal total = BigDecimal.ZERO;
        for (Future<BigDecimal> future : results) {
            total = total.add(future.get(10, TimeUnit.SECONDS));
        }
        pool.shutdownNow();
        assertThat(total.compareTo(new BigDecimal("100"))).isZero(); // 恰好扣完，不超扣
        assertThat(lots.listAll("account", "acc000000005").get(0).remaining()
                        .compareTo(BigDecimal.ZERO))
                .isZero();
        assertThat(ledgerCount("req-0005-0") + ledgerCount("req-0005-1")).isEqualTo(2);
    }

    @Test
    void 账本只追加_UPDATE与DELETE被触发器拒绝() {
        lots.insert("lot000000008", "account", "acc000000006", "purchase",
                new BigDecimal("10"), null, "{}");
        ledger.consume(new LedgerService.ConsumeOrder(
                "reply-6", "req-0006", 0, 1, "account", "acc000000006",
                new BigDecimal("4"), 1, null, null, null));
        assertThatThrownBy(() -> jdbc.update(
                        "UPDATE business_credit_ledger_entry SET delta = 0 WHERE lot_id = 'lot000000008'"))
                .isInstanceOf(DataAccessException.class);
        assertThatThrownBy(() -> jdbc.update(
                        "DELETE FROM business_credit_ledger_entry WHERE lot_id = 'lot000000008'"))
                .isInstanceOf(DataAccessException.class);
        // 原流水仍在
        assertThat(ledgerCount("req-0006")).isEqualTo(1);
    }

    @Test
    void 幂等键形制_72字符consume前缀() {
        String key = IdempotencyKeys.consume("reply-x", "req-y", 2, 3, "lot000000009");
        assertThat(key).hasSize(72);
        assertThat(key).startsWith("consume:");
        assertThat(key).matches("consume:[0-9a-f]{64}");
    }

    private int ledgerCount(String refId) {
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_ledger_entry WHERE ref_type = 'usage' AND ref_id = ?",
                Integer.class,
                refId);
        return count == null ? 0 : count;
    }
}
