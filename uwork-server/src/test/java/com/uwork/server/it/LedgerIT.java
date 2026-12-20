package com.uwork.server.it;

import com.uwork.server.commerce.billing.model.CreditLotDO;
import com.uwork.server.platform.mail.manager.DevLogMailSender;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.commerce.billing.dao.CreditLotRepository;
import com.uwork.server.commerce.billing.service.IdempotencyKeys;
import com.uwork.server.commerce.billing.service.LedgerService;
import com.uwork.server.commerce.billing.dao.MemberQuotaRepository;
import com.uwork.server.it.support.GatewayProvision;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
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
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.dao.DataAccessException;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

/**
 * 积分账本底座（§5.5.1/§5.10.3）：FIFO 扣减、幂等、行锁并发、只追加红验（REQ-BILLING-04）。
 * 2026-11-30 审查 P1-4 增补：轮次账本视图（GET /api/v1/me/ledger?reply_id=）三 scope 覆盖——
 * personal（consume＋platform_covered 尾差行）、organization_member（只看本人 usage、不摊尾差、
 * 尾差字段 0）、organization_owner（全部 usage＋尾差行）、非成员 404；未带 reply_id 保留现有
 * 分页响应（回归断言）。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class LedgerIT extends ItBase {

    @Autowired JdbcTemplate jdbc;
    @Autowired LedgerService ledger;
    @Autowired CreditLotRepository lots;
    @Autowired MemberQuotaRepository quotas;
    @Autowired MockMvc mvc;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;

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
        // 轮次账本视图用例基座：身份/组织/轮次/价格相关表一并清空（与 RoundIT 同序）
        jdbc.update("DELETE FROM system_auth_config");
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_settle_batch");
        jdbc.update("DELETE FROM business_gateway_call_record");
        jdbc.update("DELETE FROM business_usage_record");
        jdbc.update("DELETE FROM business_gateway_token");
        jdbc.update("DELETE FROM business_device");
        jdbc.update("DELETE FROM business_organization_policy");
        ItPlans.clear(jdbc);
        jdbc.update("DELETE FROM business_membership");
        jdbc.update("DELETE FROM business_organization_space");
        jdbc.update("DELETE FROM business_organization");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        jdbc.update("DELETE FROM business_model_time_band");
        jdbc.update("DELETE FROM business_provider_price");
        jdbc.update("DELETE FROM business_model_overlay");
        jdbc.update("DELETE FROM business_model_channel");
        jdbc.update("DELETE FROM business_model_price");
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

    // ===== 轮次账本视图（§5.9/chat-window 设计 §12.3；2026-11-30 审查 P1-4 增补）=====

    /** personal scope：consume 行＋platform_covered 尾差行；未带 reply_id 保留现有分页响应。 */
    @Test
    void 轮次账本视图_personal尾差行与分页回归() throws Exception {
        String access = ItAccounts.registerAndLogin(mvc, mailBox, "ledger-round@example.com");
        registerDeviceWith(access);
        GatewayProvision.seedPrice(jdbc, "deepseek-chat", 0.1);
        GatewayProvision.seedReadinessFixture(jdbc, "deepseek-chat");
        precheckWith(access, "reply-lv1", "spc000000002", "deepseek-chat");
        seedUsage("reply-lv1", "req-lv1-a", "measured", "6.8");
        // 恒等式 accrued = settled + platform_covered（V1 DDL CHECK）：尾差 0.5 全平台承担
        jdbc.update(
                "UPDATE business_settle_batch SET platform_covered_credits = 0.5,"
                        + " accrued_credits = 0.5 WHERE reply_id = 'reply-lv1'");
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .get("/api/v1/me/ledger")
                        .param("reply_id", "reply-lv1")
                        .header("Authorization", ItAccounts.bearer(access)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.reply_id").value("reply-lv1"))
                .andExpect(jsonPath("$.scope").value("personal"))
                .andExpect(jsonPath("$.platform_covered_credits").value(0.5))
                .andExpect(jsonPath("$.items.length()").value(2))
                .andExpect(jsonPath("$.items[0].request_id").value("req-lv1-a"))
                .andExpect(jsonPath("$.items[0].model_id").value("deepseek-chat"))
                .andExpect(jsonPath("$.items[0].precision").value("final"))
                .andExpect(jsonPath("$.items[0].charged_credits").value(6.8))
                .andExpect(jsonPath("$.items[0].type").value("consume"))
                .andExpect(jsonPath("$.items[1].type").value("platform_covered"))
                .andExpect(jsonPath("$.items[1].charged_credits").value(0.5));
        // 回归：未带 reply_id 保留现有分页账本响应（page/size/total/items），不破坏计费页
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .get("/api/v1/me/ledger")
                        .header("Authorization", ItAccounts.bearer(access)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.page").isNumber())
                .andExpect(jsonPath("$.size").isNumber())
                .andExpect(jsonPath("$.total").isNumber())
                .andExpect(jsonPath("$.items").isArray());
    }

    /** 组织 scope：member 只看本人 usage（无尾差行、尾差字段 0）；owner/admin 全部 usage＋尾差行；
     * 非成员 404。 */
    @Test
    void 轮次账本视图_组织member与owner与非成员404() throws Exception {
        String ownerToken = ItAccounts.registerAndLogin(mvc, mailBox, "ledger-org-owner@example.com");
        String memberToken = ItAccounts.registerAndLogin(mvc, mailBox, "ledger-org-member@example.com");
        ItAccounts.registerAndLogin(mvc, mailBox, "ledger-outsider@example.com");
        String ownerId = jdbc.queryForObject(
                "SELECT id FROM business_account WHERE primary_email = 'ledger-org-owner@example.com'",
                String.class);
        String memberId = jdbc.queryForObject(
                "SELECT id FROM business_account WHERE primary_email = 'ledger-org-member@example.com'",
                String.class);
        // 组织基座：org＋空间＋owner/member 双成员＋组织订阅＋双成员额度（预检资格就绪）
        jdbc.update(
                "INSERT INTO business_organization (id, name, owner_account_id, status) VALUES"
                        + " ('org000000L1', '账本组织', ?, 'active')",
                ownerId);
        jdbc.update(
                "INSERT INTO business_organization_space (id, organization_id, name, created_by)"
                        + " VALUES ('spc000000L1', 'org000000L1', '团队空间', ?)",
                ownerId);
        jdbc.update(
                "INSERT INTO business_membership (id, organization_id, account_id, role, status,"
                        + " membership_version, joined_at) VALUES ('mem0000000L1', 'org000000L1', ?,"
                        + " 'owner', 'active', 1, NOW(6))",
                ownerId);
        jdbc.update(
                "INSERT INTO business_membership (id, organization_id, account_id, role, status,"
                        + " membership_version, joined_at) VALUES ('mem0000000L2', 'org000000L1', ?,"
                        + " 'member', 'active', 1, NOW(6))",
                memberId);
        ItPlans.insertPlan(jdbc, "pl0000000L1", "organization", BigDecimal.ZERO,
                "monthly", BigDecimal.ZERO, BigDecimal.ZERO, null, 2, "active");
        ItPlans.insertSubscription(jdbc, "sub000000L1", "organization", "org000000L1",
                ItPlans.insertSnapshot(jdbc, "ps0000000L1", "pl0000000L1"));
        String period = DateTimeFormatter.ofPattern("yyyy-MM")
                .format(Instant.now().atZone(ZoneOffset.UTC));
        String[] quotaIds = {"mqt0000000L1", "mqt0000000L2"};
        String[] accountIds = {ownerId, memberId};
        for (int i = 0; i < accountIds.length; i++) {
            jdbc.update(
                    "INSERT INTO business_organization_member_quota (id, organization_id,"
                            + " account_id, period, quota_credits) VALUES (?, 'org000000L1', ?, ?,"
                            + " 10000)",
                    quotaIds[i],
                    accountIds[i],
                    period);
        }
        GatewayProvision.seedPrice(jdbc, "deepseek-chat", 0.1);
        GatewayProvision.seedReadinessFixture(jdbc, "deepseek-chat");
        registerDeviceWith(ownerToken);
        registerDeviceWith(memberToken);
        // member 组织轮＋本人 usage（gateway call account_id=member）＋轮尾差 2.5
        precheckWith(memberToken, "reply-lm1", "spc000000L1", "deepseek-chat");
        seedUsage("reply-lm1", "req-lm1-a", "estimated", "0");
        seedCallRecord("cal0000000L1", "reply-lm1", "req-lm1-a", memberId);
        jdbc.update(
                "UPDATE business_settle_batch SET platform_covered_credits = 2.5,"
                        + " accrued_credits = 2.5 WHERE reply_id = 'reply-lm1'");
        // member：只看本人 usage——estimated 不当 final；无尾差行；尾差字段 0
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .get("/api/v1/me/ledger")
                        .param("reply_id", "reply-lm1")
                        .header("Authorization", ItAccounts.bearer(memberToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.scope").value("organization_member"))
                .andExpect(jsonPath("$.platform_covered_credits").value(0))
                .andExpect(jsonPath("$.items.length()").value(1))
                .andExpect(jsonPath("$.items[0].request_id").value("req-lm1-a"))
                .andExpect(jsonPath("$.items[0].precision").value("estimated"))
                .andExpect(jsonPath("$.items[0].type").value("consume"));
        // owner/admin：组织全部 usage＋platform_covered 尾差行（自开组织轮＋尾差 3.0）
        precheckWith(ownerToken, "reply-lo1", "spc000000L1", "deepseek-chat");
        seedUsage("reply-lo1", "req-lo1-a", "measured", "1.0");
        jdbc.update(
                "UPDATE business_settle_batch SET platform_covered_credits = 3.0,"
                        + " accrued_credits = 3.0 WHERE reply_id = 'reply-lo1'");
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .get("/api/v1/me/ledger")
                        .param("reply_id", "reply-lo1")
                        .header("Authorization", ItAccounts.bearer(ownerToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.scope").value("organization_owner"))
                .andExpect(jsonPath("$.platform_covered_credits").value(3.0))
                .andExpect(jsonPath("$.items.length()").value(2))
                .andExpect(jsonPath("$.items[0].precision").value("final"))
                .andExpect(jsonPath("$.items[1].type").value("platform_covered"))
                .andExpect(jsonPath("$.items[1].charged_credits").value(3.0));
        // 非成员对组织轮 reply_id 账本 → 404（不泄露存在性）
        String outsiderToken = ItAccounts.loginEmail(mvc, "ledger-outsider@example.com");
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .get("/api/v1/me/ledger")
                        .param("reply_id", "reply-lm1")
                        .header("Authorization", ItAccounts.bearer(outsiderToken)))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("BILLING_ROUND_INVALID"));
    }

    /** 设备登记并绑定当前会话（§2.7.1 桌面会话必填）。 */
    private void registerDeviceWith(String access) throws Exception {
        java.security.KeyPairGenerator generator = java.security.KeyPairGenerator.getInstance("Ed25519");
        byte[] der = generator.generateKeyPair().getPublic().getEncoded();
        mvc.perform(post("/api/v1/devices")
                        .header("Authorization", ItAccounts.bearer(access))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"ledger-dev\",\"platform\":\"darwin\",\"public_key\":\""
                                + java.util.Base64.getEncoder().encodeToString(der)
                                + "\",\"public_key_fingerprint\":\""
                                + cn.hutool.crypto.digest.DigestUtil.sha256Hex(der) + "\"}"))
                .andExpect(status().isOk());
    }

    /** 预检（§5.6 2026-11-29 登记：session_id 必填）。 */
    private void precheckWith(String access, String replyId, String spaceId, String modelId)
            throws Exception {
        mvc.perform(post("/api/v1/billing/rounds")
                        .header("Authorization", ItAccounts.bearer(access))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reply_id\":\"" + replyId + "\",\"session_id\":\"sess-" + replyId
                                + "\",\"space_id\":\"" + spaceId + "\",\"model_id\":\"" + modelId
                                + "\"}"))
                .andExpect(status().isOk());
    }

    /** usage 明细种子（轮次账本条目投影源；precision∈measured/estimated/unknown）。 */
    private void seedUsage(String replyId, String requestId, String precision, String charged) {
        jdbc.update(
                "INSERT INTO business_usage_record (id, reply_id, request_id, retry_seq, model_id,"
                        + " seq, source, `precision`, non_token_items, pricing_snapshot,"
                        + " charged_credits) VALUES (?, ?, ?, 0, 'deepseek-chat', 1, 'model_call',"
                        + " ?, '{}', '{}', ?)",
                com.uwork.server.common.ShortId.next(),
                replyId,
                requestId,
                precision,
                charged);
    }

    /** gateway call 种子（member scope join 限定 account_id=me 的关联行）。 */
    private void seedCallRecord(String id, String replyId, String requestId, String accountId) {
        jdbc.update(
                "INSERT INTO business_gateway_call_record (id, reply_id, account_id, device_id,"
                        + " auth_session_id, owner_type, owner_id, channel_id, model_id, request_id,"
                        + " request_digest, status, usage_precision, pricing_snapshot, is_billable)"
                        + " VALUES (?, ?, ?, 'dev0000000L1', 'ses0000000L1', 'organization',"
                        + " 'org000000L1', 'chn0000000L1', 'deepseek-chat', ?, 'digest000000L1',"
                        + " 'ended', 'estimated', '{}', 1)",
                id,
                replyId,
                accountId,
                requestId);
    }

    private int ledgerCount(String refId) {
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_credit_ledger_entry WHERE ref_type = 'usage' AND ref_id = ?",
                Integer.class,
                refId);
        return count == null ? 0 : count;
    }
}
