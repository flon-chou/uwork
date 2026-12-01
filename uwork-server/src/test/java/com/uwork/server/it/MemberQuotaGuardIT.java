package com.uwork.server.it;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import com.uwork.server.commerce.billing.service.GuardService;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.uwork.server.common.ApiException;
import com.uwork.server.commerce.billing.service.CallAccountService;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.Base64;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;

/**
 * 成员额度守卫联动（计划 T05：额度-5 双重硬上限/尾差/不追扣＋额度-6 跨月；§5.10.3 算例复验）。
 * 消费链复用 GuardService/CallAccountService（不自建引擎，P-2 纪律）。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class MemberQuotaGuardIT extends ItBase {

    private static final String ORG_ID = "org00000t11";
    private static final String SPACE_ID = "spc00000t11";
    /** §5.10.1 算例 1 用量：15000 计费输入/8000 输出/35000 缓存读/5000 缓存写 → 82.25。 */
    private static final String PRICING =
            "{\"models\":{\"deepseek-chat\":{\"rate_version\":1,\"cache_in_prompt_tokens\":false,"
                    + "\"input_credits_per_ktok\":\"1.7\",\"output_credits_per_ktok\":\"5.1\","
                    + "\"cache_read_credits_per_ktok\":\"0.17\",\"cache_write_credits_per_ktok\":"
                    + "\"2.0\",\"min_charge_credits\":\"0.1\",\"bands\":[]}}}";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;
    @Autowired com.uwork.server.commerce.billing.service.GuardService guard;
    @Autowired CallAccountService accounting;

    private String memberToken;
    private String memberId;
    private String period;

    @BeforeEach
    void setup() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_usage_record");
        jdbc.update("DELETE FROM business_settle_batch");
        jdbc.update("DELETE FROM business_gateway_call_record");
        jdbc.update("DELETE FROM business_gateway_token");
        jdbc.update("DELETE FROM business_device");
        ItDatabase.clearLedgerEntries(jdbc);
        jdbc.update("DELETE FROM business_credit_lot");
        jdbc.update("DELETE FROM business_billing_subject");
        jdbc.update("DELETE FROM business_organization_member_quota");
        jdbc.update("DELETE FROM business_organization_policy");
        jdbc.update("DELETE FROM business_organization_invitation");
        ItPlans.clear(jdbc);
        jdbc.update("DELETE FROM business_membership");
        jdbc.update("DELETE FROM business_organization_space");
        jdbc.update("DELETE FROM business_organization");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        jdbc.update("DELETE FROM business_model_price");
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok,"
                        + " min_charge_credits, effective_from) VALUES ('prcmq000001', 'deepseek-chat',"
                        + " 'deepseek', 0, 1, '1.7', '5.1', '0.17', '2.0', 0.1,"
                        + " '2026-01-01 00:00:00')");
        com.uwork.server.it.support.GatewayProvision.seedReadinessFixture(jdbc, "deepseek-chat");
        ItAccounts.seedOrganization(mvc, mailBox, jdbc, ORG_ID, "p4-mq-owner@example.com", 5);
        memberToken = ItAccounts.seedOrgMember(mvc, mailBox, jdbc, ORG_ID, "p4-mq-member@example.com", "member");
        memberId = accountId("p4-mq-member@example.com");
        period = DateTimeFormatter.ofPattern("yyyy-MM").format(Instant.now().atZone(ZoneOffset.UTC));
        jdbc.update(
                "INSERT INTO business_organization_space (id, organization_id, name, created_by)"
                        + " VALUES (?, ?, '团队空间', (SELECT owner_account_id FROM"
                        + " business_organization WHERE id = ?))",
                SPACE_ID,
                ORG_ID,
                ORG_ID);
        registerDeviceWith(memberToken);
        precheck("reply-mq0", SPACE_ID);
    }

    // ===== 额度-5：§5.10.3 算例 3 复验——双重硬上限＋FIFO＋尾差平台承担＋不追扣 =====

    @Test
    void 算例3_实扣三重最小值_尾差平台承担_不追扣_下次守卫拒绝() throws Exception {
        // 组织 lot1=30＋lot2=100；成员本月额度 10000、已用 9950（余量 50）
        seedOrgLot("lotmq00001", "30");
        seedOrgLot("lotmq00002", "100");
        seedQuota(period, "10000", "9950");
        // 已发出单次模型调用最终应计 82.25（measured）
        seedMeasuredCall("calmq00001", "reply-mq0", "req-mq-a", period, 15000, 8000, 35000, 5000);
        var result = accounting.settleCall("req-mq-a", 0);
        assertThat(result.alreadyAccounted()).isFalse();
        assertThat(result.raw()).isEqualByComparingTo("82.25");
        assertThat(result.userCharge()).isEqualByComparingTo("50"); // min(82.25, 130, 50)
        assertThat(result.platformCovered()).isEqualByComparingTo("32.25");
        // FIFO：lot1 扣尽 30、lot2 扣 20 → 组织余额 80
        assertThat(lotRemaining("lotmq00001")).isEqualByComparingTo("0");
        assertThat(lotRemaining("lotmq00002")).isEqualByComparingTo("80");
        // 成员 used＝10000（平台尾差不计入 used）；批次三额恒等 accrued=settled+platform
        assertThat(quotaUsed(period)).isEqualByComparingTo("10000");
        Map0 batch = batchTriple("reply-mq0");
        assertThat(batch.accrued).isEqualByComparingTo("82.25");
        assertThat(batch.settled).isEqualByComparingTo("50");
        assertThat(batch.platform).isEqualByComparingTo("32.25");
        // 下次守卫按额度耗尽拒绝（后续调额或充值不追扣 32.25）
        assertThatThrownBy(() -> guard.admitCall("reply-mq0", "req-mq-b"))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> assertThat(((ApiException) e).code())
                        .isEqualTo("BILLING_QUOTA_EXCEEDED"));
        // 尾差不追扣：used 恰=10000（非 10322.5，CHECK used≤quota 同时兜底）；下月行零残留
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_organization_member_quota WHERE period <> ?",
                        Integer.class,
                        period))
                .isZero();
    }

    // ===== 额度-6：跨月（UTC）——新周期按新额度、旧调用结算旧周期 =====

    @Test
    void 跨月新周期按新额度_旧调用结算旧周期() throws Exception {
        seedOrgLot("lotmq00003", "500");
        seedQuota(period, "200", "0");
        String prev = period(-1);
        seedQuota(prev, "100", "50");
        // 新周期守卫按当前行 200-0=200
        assertThat(guard.admitCall("reply-mq0", "req-mq-n1").should_stop()).isFalse();
        // 旧周期 measured 调用结算入旧周期行（当前行不动）
        seedMeasuredCall("calmq00002", "reply-mq0", "req-mq-old", prev, 1000, 1000, 0, 0);
        accounting.settleCall("req-mq-old", 0);
        // tokens 1000/1000×1.7/5.1 → 6.8；旧周期余量 50 → 实扣 6.8
        assertThat(quotaUsed(prev)).isEqualByComparingTo("56.8");
        assertThat(quotaUsed(period)).isEqualByComparingTo("0");
    }

    // ===== 装配助手 =====

    private record Map0(BigDecimal accrued, BigDecimal settled, BigDecimal platform) {}

    private Map0 batchTriple(String replyId) {
        return jdbc.query(
                "SELECT accrued_credits, settled_credits, platform_covered_credits FROM"
                        + " business_settle_batch WHERE reply_id = ?",
                (rs, i) -> new Map0(rs.getBigDecimal(1), rs.getBigDecimal(2), rs.getBigDecimal(3)),
                replyId).get(0);
    }

    private void seedOrgLot(String lotId, String amount) {
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount,"
                        + " remaining, rate_snapshot) VALUES (?, 'organization', ?, 'purchase', ?,"
                        + " ?, '{}')",
                lotId,
                ORG_ID,
                amount,
                amount);
    }

    private void seedQuota(String periodValue, String quota, String used) {
        jdbc.update(
                "INSERT INTO business_organization_member_quota (id, organization_id, account_id,"
                        + " period, quota_credits, used_credits) VALUES (?, ?, ?, ?, ?, ?)",
                "mq" + cn.hutool.crypto.digest.DigestUtil.md5Hex(memberId + periodValue).substring(0, 9),
                ORG_ID,
                memberId,
                periodValue,
                quota,
                used);
    }

    private BigDecimal lotRemaining(String lotId) {
        return jdbc.queryForObject(
                "SELECT remaining FROM business_credit_lot WHERE id = ?", BigDecimal.class, lotId);
    }

    private BigDecimal quotaUsed(String periodValue) {
        return jdbc.queryForObject(
                "SELECT used_credits FROM business_organization_member_quota WHERE organization_id"
                        + " = ? AND account_id = ? AND period = ?",
                BigDecimal.class,
                ORG_ID,
                memberId,
                periodValue);
    }

    /** measured 调用（带缓存四维用量与冻结快照；GuardIT seedMeasuredOldCall 形制扩展）。 */
    private void seedMeasuredCall(
            String id,
            String replyId,
            String requestId,
            String quotaPeriod,
            long input,
            long output,
            long cacheRead,
            long cacheWrite) {
        jdbc.update(
                "INSERT INTO business_gateway_call_record (id, reply_id, account_id, device_id,"
                        + " auth_session_id, owner_type, owner_id, quota_period, channel_id,"
                        + " model_id, upstream_model_id, request_id, request_digest, retry_seq,"
                        + " status, usage_precision, input_tokens, output_tokens,"
                        + " cache_read_tokens, cache_write_tokens, pricing_snapshot, is_billable)"
                        + " VALUES (?, ?, ?, 'dev00000mq1', 'ses00000mq1', 'organization', ?, ?,"
                        + " 'chn000000mq', 'deepseek-chat', 'deepseek-chat', ?, 'digestmq01', 0, 'ended',"
                        + " 'measured', ?, ?, ?, ?, ?, 1)",
                id,
                replyId,
                memberId,
                ORG_ID,
                quotaPeriod,
                requestId,
                input,
                output,
                cacheRead,
                cacheWrite,
                PRICING);
    }

    private void precheck(String replyId, String spaceId) throws Exception {
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .post("/api/v1/billing/rounds")
                        .header("Authorization", "Bearer " + memberToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reply_id\":\"" + replyId + "\",\"session_id\":\"sess-" + replyId + "\",\"space_id\":\"" + spaceId
                                + "\",\"model_id\":\"deepseek-chat\"}"))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.status()
                        .isOk());
    }

    private void registerDeviceWith(String access) throws Exception {
        java.security.KeyPairGenerator generator = java.security.KeyPairGenerator.getInstance("Ed25519");
        byte[] der = generator.generateKeyPair().getPublic().getEncoded();
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post(
                        "/api/v1/devices")
                        .header("Authorization", "Bearer " + access)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"p4-mq-dev\",\"platform\":\"darwin\","
                                + "\"public_key\":\"" + Base64.getEncoder().encodeToString(der) + "\","
                                + "\"public_key_fingerprint\":\""
                                + cn.hutool.crypto.digest.DigestUtil.sha256Hex(der) + "\"}"))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.status()
                        .isOk());
    }

    private String accountId(String email) {
        List<String> ids =
                jdbc.query(
                        "SELECT id FROM business_account WHERE primary_email = ?",
                        (rs, i) -> rs.getString(1),
                        email);
        if (ids.isEmpty()) {
            throw new IllegalStateException("账号未播种：" + email);
        }
        return ids.get(0);
    }

    private String period(int offsetMonths) {
        return DateTimeFormatter.ofPattern("yyyy-MM")
                .format(Instant.now().atZone(ZoneOffset.UTC).toLocalDate().plusMonths(offsetMonths));
    }
}
