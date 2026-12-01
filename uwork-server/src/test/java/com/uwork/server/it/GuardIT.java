package com.uwork.server.it;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import com.uwork.server.commerce.billing.service.CallAccountService;
import com.uwork.server.commerce.billing.service.ReconcileJob;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.uwork.server.common.ApiException;
import com.uwork.server.commerce.billing.service.GuardService;
import com.uwork.server.commerce.billing.dto.GuardVerdict;
import com.uwork.server.it.support.GatewayProvision;
import java.math.BigDecimal;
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

/** 统一守卫与耗尽语义（§5.5.2-4/5）：零余额/零额度拒绝、在途观测压低、停止不复活、frozen 不可绕过。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class GuardIT extends ItBase {

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired GuardService guard;
    @Autowired com.uwork.server.commerce.billing.service.CallAccountService accounting;
    @Autowired com.uwork.server.commerce.billing.service.ReconcileJob recovery;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;

    private String accessToken;
    private String accountId;

    @BeforeEach
    void setup() throws Exception {
        jdbc.update("DELETE FROM system_auth_config");
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_settle_batch");
        jdbc.update("DELETE FROM business_gateway_call_record");
        jdbc.update("DELETE FROM business_gateway_token");
        jdbc.update("DELETE FROM business_device");
        ItDatabase.clearLedgerEntries(jdbc); // append-only 触发器下清账本（挂起→删→重建）
        jdbc.update("DELETE FROM business_credit_lot");
        jdbc.update("DELETE FROM business_organization_member_quota");
        jdbc.update("DELETE FROM business_billing_subject");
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
        accessToken = ItAccounts.registerAndLogin(mvc, mailBox, "guard-user@example.com");
        accountId = jdbc.queryForObject("SELECT id FROM business_account", String.class);
        seedPrice();
        GatewayProvision.seedReadinessFixture(jdbc, "deepseek-chat");
        registerDeviceAndPrecheck("reply-g1");
    }

    @Test
    void 零余额拒绝_insufficient_credit() {
        // 无 lot：有效余额 0
        assertThatThrownBy(() -> guard.admitCall("reply-g1", "req-g-1"))
                .isInstanceOf(ApiException.class)
                .hasMessageContaining("有效余额")
                .satisfies(e -> assertThat(((ApiException) e).code())
                        .isEqualTo("BILLING_INSUFFICIENT_CREDIT"));
        // 耗尽即标停：充值后旧轮不复活
        seedLot("account", accountId, "100");
        assertThatThrownBy(() -> guard.admitCall("reply-g1", "req-g-2"))
                .isInstanceOf(ApiException.class)
                .hasMessageContaining("已停止");
        String stopReason = jdbc.queryForObject(
                "SELECT stop_reason FROM business_settle_batch WHERE reply_id = 'reply-g1'", String.class);
        assertThat(stopReason).isEqualTo("credit_exhausted");
    }

    @Test
    void 在途观测压低有效余额影响新准入() {
        seedLot("account", accountId, "100");
        // 另一轮在途应计 60：有效余额 40 → 可准入
        seedInflightCall("reply-other", "req-inflight-1", "60");
        GuardVerdict verdict = guard.admitCall("reply-g1", "req-g-3");
        assertThat(verdict.should_stop()).isFalse();
        assertThat(verdict.effective_balance().compareTo(new BigDecimal("40"))).isZero();

        // 在途合计 100：有效余额 0 → 拒绝
        seedInflightCall("reply-other", "req-inflight-2", "40");
        assertThatThrownBy(() -> guard.admitCall("reply-g1", "req-g-4"))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> assertThat(((ApiException) e).code())
                        .isEqualTo("BILLING_INSUFFICIENT_CREDIT"));
    }

    @Test
    void observe触发停止且估算误触不自动重开() {
        seedLot("account", accountId, "100");
        seedInflightCall("reply-g1", "req-g-5", "0");
        GuardVerdict verdict = guard.observe("reply-g1", "req-g-5", new BigDecimal("100"));
        assertThat(verdict.should_stop()).isTrue();
        assertThat(verdict.stop_reason()).isEqualTo("credit_exhausted");
        // 充值（新 lot）不复活已停止旧轮
        seedLot("account", accountId, "200");
        assertThatThrownBy(() -> guard.admitCall("reply-g1", "req-g-6"))
                .isInstanceOf(ApiException.class)
                .hasMessageContaining("已停止");
        // 充值后观测重新评估不再报耗尽，但库内停止位不清除（误触停止不自动重开旧轮）
        GuardVerdict again = guard.observe("reply-g1", "req-g-5", new BigDecimal("50"));
        assertThat(again.should_stop()).isFalse();
        String persisted = jdbc.queryForObject(
                "SELECT stop_reason FROM business_settle_batch WHERE reply_id = 'reply-g1'", String.class);
        assertThat(persisted).isEqualTo("credit_exhausted");
    }

    @Test
    void frozen主体拒绝且换replyId不可绕过() throws Exception {
        seedLot("account", accountId, "100");
        jdbc.update(
                "UPDATE business_billing_subject SET status = 'frozen' WHERE owner_type = 'account'"
                        + " AND owner_id = ?",
                accountId);
        assertThatThrownBy(() -> guard.admitCall("reply-g1", "req-g-7"))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> assertThat(((ApiException) e).code())
                        .isEqualTo("BILLING_SUBJECT_SUSPENDED"));
        // 换 reply_id（新预检）同样被主体状态拦截
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .post("/api/v1/billing/rounds")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reply_id\":\"reply-g2\",\"session_id\":\"sess-reply-g2\",\"space_id\":\"spc000000003\","
                                + "\"model_id\":\"deepseek-chat\"}"))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.status()
                        .isForbidden());
    }

    @Test
    void 组织零成员额度拒绝_quota_exceeded() throws Exception {
        seedOrganizationRoundWithQuota("10000", "10000");
        seedLot("organization", "org000000001", "500");
        assertThatThrownBy(() -> guard.admitCall("reply-org", "req-org-1"))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> assertThat(((ApiException) e).code())
                        .isEqualTo("BILLING_QUOTA_EXCEEDED"));
    }

    @Test
    void 组织成员额度未覆盖一次最低费拒绝() throws Exception {
        // 额度余量 0.05 < 最低费 0.1 → 拒绝（§5.5.2-4 未覆盖一次最低费）
        seedOrganizationRoundWithQuota("10000", "9999.95");
        seedLot("organization", "org000000001", "500");
        assertThatThrownBy(() -> guard.admitCall("reply-org", "req-org-2"))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> assertThat(((ApiException) e).code())
                        .isEqualTo("BILLING_QUOTA_EXCEEDED"));
    }

    /** T06 守卫-2（F16）：checkpoint 与模型准入同一裁决——主体 frozen、余额归零、成员额度归零
     * 都返回停止原因，不再返回 should_stop=false 的简化结果。 */
    @Test
    void checkpoint与模型准入同一裁决并返回停止原因() throws Exception {
        // 零余额（setup 无 lot）→ credit_exhausted
        checkpointExpect("reply-g1", true, "credit_exhausted");
        // 主体 frozen → permission_revoked（先预检第二轮再冻结；reply-g1 已标停释放名额）
        precheck("reply-g2", "sess-reply-g2", "spc000000003");
        jdbc.update(
                "UPDATE business_billing_subject SET status = 'frozen' WHERE owner_type = 'account'"
                        + " AND owner_id = ?",
                accountId);
        checkpointExpect("reply-g2", true, "permission_revoked");
        // 组织成员额度归零 → quota_exhausted
        seedOrganizationRoundWithQuota("10000", "10000");
        seedLot("organization", "org000000001", "500");
        checkpointExpect("reply-org", true, "quota_exhausted");
    }

    /** T06 守卫-3（F17 有写无执行）：配置 max_concurrent_runs=2，三个不同设备同时申请新顶层轮
     * ——最多两轮准入，超限响应带当前占用与上限。 */
    @Test
    void 三设备同时申请顶层轮最多两轮准入() throws Exception {
        seedAccountPlanVersionNoLimits();
        closeRound("reply-g1"); // setup 轮结束→closing；收尾为 closed 后名额才释放（T08）
        recovery.recoverPending();
        String token2 = com.uwork.server.it.ItAccounts.loginEmail(mvc, "guard-user@example.com");
        String token3 = com.uwork.server.it.ItAccounts.loginEmail(mvc, "guard-user@example.com");
        registerDevice(token2, "guard-dev-2");
        registerDevice(token3, "guard-dev-3");
        java.util.concurrent.ExecutorService pool =
                java.util.concurrent.Executors.newFixedThreadPool(3);
        java.util.concurrent.CountDownLatch start = new java.util.concurrent.CountDownLatch(1);
        String[] tokens = {accessToken, token2, token3};
        java.util.List<java.util.concurrent.Future<Integer>> outcomes = new java.util.ArrayList<>();
        for (int i = 0; i < 3; i++) {
            final String token = tokens[i];
            final String reply = "reply-gx-" + i;
            outcomes.add(pool.submit(() -> {
                start.await();
                MvcResult result = mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                                .post("/api/v1/billing/rounds")
                                .header("Authorization", "Bearer " + token)
                                .contentType(MediaType.APPLICATION_JSON)
                                .content("{\"reply_id\":\"" + reply + "\",\"session_id\":\"sess-" + reply + "\",\"space_id\":\"spc000000002\","
                                        + "\"model_id\":\"deepseek-chat\"}"))
                        .andReturn();
                return result.getResponse().getStatus();
            }));
        }
        start.countDown();
        int admitted = 0;
        int rejected = 0;
        for (var future : outcomes) {
            int status = future.get(30, java.util.concurrent.TimeUnit.SECONDS);
            if (status == 200) {
                admitted++;
            } else if (status == 429) {
                rejected++;
            }
        }
        pool.shutdownNow();
        assertThat(admitted).as("最多两轮准入").isEqualTo(2);
        assertThat(rejected).as("第三轮拒绝").isEqualTo(1);
        // 超限响应带当前占用与上限（BILLING_CONCURRENCY_LIMIT detail 口径；占用恰为两轮）
        MvcResult probe = precheckRaw("reply-gx-over", "spc000000002");
        assertThat(probe.getResponse().getStatus()).isEqualTo(429);
        assertThat(probe.getResponse().getContentAsString(java.nio.charset.StandardCharsets.UTF_8))
                .contains("BILLING_CONCURRENCY_LIMIT")
                .contains("\"occupied\":2")
                .contains("\"limit\":2");
        Integer occupied = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_settle_batch WHERE owner_type = 'account'"
                        + " AND owner_id = ? AND status = 'open' AND stop_reason IS NULL",
                Integer.class,
                accountId);
        assertThat(occupied).isEqualTo(2);
    }

    /** T06 守卫-5（F18）：同一主体跨 UTC 月界——旧调用计旧周期；新调用检新周期；
     * 新月额度不减旧月在途观测。 */
    @Test
    void 跨月旧月在途不减新月额度且旧调用计旧周期() throws Exception {
        seedOrganizationRoundWithQuota("100", "0"); // 当前周期额度行 100
        seedLot("organization", "org000000001", "500");
        String prev = period(-1);
        seedQuotaRow(prev, "100", "0"); // 旧周期额度行独立
        // 旧轮（上月开轮）＋旧在途调用（上月，观测 60：estimated 观测供守卫）
        seedOrgRoundWithPeriod("reply-org-old", prev);
        seedInflightCall("reply-org-old", "req-old-inflight", "60");
        // 新轮 admit 按当前周期求值：旧月在途 60 不减新月额度 → 有效额度 100（红：40）
        GuardVerdict fresh = guard.admitCall("reply-org", "req-org-3");
        assertThat(fresh.should_stop()).isFalse();
        assertThat(fresh.effective_quota().compareTo(new BigDecimal("100"))).isZero();
        // 旧轮 admit 同样检当前周期（新调用检新周期）→ 有效额度 100（红：40）
        GuardVerdict stale = guard.admitCall("reply-org-old", "req-old-2");
        assertThat(stale.should_stop()).isFalse();
        assertThat(stale.effective_quota().compareTo(new BigDecimal("100"))).isZero();
        // 旧调用（上月 measured）结算计旧周期：新月行不动，旧月行入账
        seedMeasuredOldCall("cal00000g01", "reply-org-old", "req-old-1", prev);
        var result = accounting.settleCall("req-old-1", 0);
        assertThat(result.alreadyAccounted()).isFalse();
        BigDecimal currentUsed = jdbc.queryForObject(
                "SELECT used_credits FROM business_organization_member_quota WHERE period = ?",
                BigDecimal.class,
                period(0));
        BigDecimal prevUsed = jdbc.queryForObject(
                "SELECT used_credits FROM business_organization_member_quota WHERE period = ?",
                BigDecimal.class,
                prev);
        assertThat(currentUsed.compareTo(BigDecimal.ZERO)).isZero();
        // tokens 1000/1000 × 1.7/5.1 → raw 6.8 ≥ 最低费 0.1
        assertThat(prevUsed.compareTo(new BigDecimal("6.8"))).isZero();
    }

    /** 旧月 measured 在途调用（守卫-5 结算半边；带 tokens 与模型子集快照）。 */
    private void seedMeasuredOldCall(String id, String replyId, String requestId, String period) {
        jdbc.update(
                "INSERT INTO business_gateway_call_record (id, reply_id, account_id, device_id,"
                        + " auth_session_id, owner_type, owner_id, quota_period, channel_id, model_id,"
                        + " upstream_model_id, request_id, request_digest, retry_seq, status,"
                        + " usage_precision, input_tokens, output_tokens, pricing_snapshot, is_billable)"
                        + " VALUES (?, ?, ?, 'dev00000000g', 'ses00000000g', 'organization',"
                        + " 'org000000001', ?, 'chn00000000g', 'deepseek-chat', 'deepseek-chat', ?, 'digestold1', 0,"
                        + " 'ended', 'measured', 1000, 1000, '{\"models\":{\"deepseek-chat\":{\"rate_version\":1,"
                        + "\"cache_in_prompt_tokens\":false,\"input_credits_per_ktok\":\"1.7\","
                        + "\"output_credits_per_ktok\":\"5.1\",\"cache_read_credits_per_ktok\":\"0.17\","
                        + "\"cache_write_credits_per_ktok\":\"2.0\",\"min_charge_credits\":\"0.1\","
                        + "\"bands\":[]}}}', 1)",
                id,
                replyId,
                accountId,
                period,
                requestId);
    }

    /** T06 守卫-6：无个人订阅但有有效余额 → 个人默认 2（不因 null 放行无限）。 */
    @Test
    void 无个人订阅沿用个人默认并发二() throws Exception {
        // setup 未种订阅：reply-g1 已占一名 → 第二轮准入、第三轮拒绝（默认 2）
        precheck("reply-g6a", "sess-reply-g6a", "spc000000003");
        MvcResult third = precheckRaw("reply-g6b", "spc000000003");
        assertThat(third.getResponse().getStatus()).isEqualTo(429);
        assertThat(third.getResponse().getContentAsString(java.nio.charset.StandardCharsets.UTF_8))
                .contains("BILLING_CONCURRENCY_LIMIT")
                .contains("\"occupied\":2")
                .contains("\"limit\":2");
    }

    /** T06 守卫-6：试用未配置 max_concurrent_runs 键 → 继承个人默认 2。 */
    @Test
    void 试用未配置并发键继承个人默认二() throws Exception {
        seedAccountPlanVersionNoLimits(); // 试用形态：有订阅、无该限额键
        precheck("reply-g6a", "sess-reply-g6a", "spc000000003");
        MvcResult third = precheckRaw("reply-g6b", "spc000000003");
        assertThat(third.getResponse().getStatus()).isEqualTo(429);
        assertThat(third.getResponse().getContentAsString(java.nio.charset.StandardCharsets.UTF_8))
                .contains("\"limit\":2");
    }

    /** T06 守卫-6：组织策略缺省 → 继承有效套餐限额（此处套餐配 1）。 */
    @Test
    void 组织策略缺省继承套餐限额() throws Exception {
        seedOrganizationRig(); // 无组织策略行
        seedOrgSubscriptionWithLimit(1);
        precheck("reply-org", "sess-reply-org", "spc000000004");
        MvcResult second = precheckRaw("reply-org2", "spc000000004");
        assertThat(second.getResponse().getStatus()).isEqualTo(429);
        assertThat(second.getResponse().getContentAsString(java.nio.charset.StandardCharsets.UTF_8))
                .contains("\"occupied\":1")
                .contains("\"limit\":1");
    }

    /** T06 守卫-6：组织缺有效订阅/席位 → 拒绝组织新执行（ORG_ENTITLEMENT_NOT_READY）。 */
    @Test
    void 组织缺有效订阅拒绝新执行() throws Exception {
        seedOrganizationRig(); // 有组织、无订阅
        MvcResult result = precheckRaw("reply-org", "spc000000004");
        assertThat(result.getResponse().getStatus()).isEqualTo(409);
        assertThat(result.getResponse().getContentAsString(java.nio.charset.StandardCharsets.UTF_8))
                .contains("ORG_ENTITLEMENT_NOT_READY");
    }

    /** T06 守卫-6：组织策略 max_concurrent_runs=0 非法配置 → 明确拒绝不以 0 放行。 */
    @Test
    void 组织策略非法零值拒绝() throws Exception {
        seedOrganizationRig();
        seedOrgSubscriptionWithLimit(2);
        jdbc.update(
                "INSERT INTO business_organization_policy (organization_id, max_concurrent_runs)"
                        + " VALUES ('org000000001', 0)");
        MvcResult result = precheckRaw("reply-org", "spc000000004");
        assertThat(result.getResponse().getStatus()).isEqualTo(400);
        assertThat(result.getResponse().getContentAsString(java.nio.charset.StandardCharsets.UTF_8))
                .contains("GATEWAY_PARAM_REJECTED");
    }

    /** 个人套餐不再承载并发限额，平台默认二始终生效。 */
    @Test
    void 个人并发忽略旧套餐限额概念固定默认二() throws Exception {
        seedAccountPlanVersionNoLimits();
        MvcResult result = precheckRaw("reply-g6a", "spc000000003");
        assertThat(result.getResponse().getStatus()).isEqualTo(200);
        MvcResult third = precheckRaw("reply-g6c", "spc000000003");
        assertThat(third.getResponse().getStatus()).isEqualTo(429);
        assertThat(third.getResponse().getContentAsString(java.nio.charset.StandardCharsets.UTF_8))
                .contains("\"limit\":2");
    }

    /** T07 账务-5 守卫半边：全部由平台承担也可能已有应计——不能以实扣是否大于 0 判断
     * 最低费是否已覆盖（守卫不得对已确认应计重复要求最低费）。 */
    @Test
    void 守卫不因实扣为零重复要求最低费() throws Exception {
        seedOrganizationRoundWithQuota("0.05", "0"); // 成员余量 0.05 < 最低费 0.1
        seedLot("organization", "org000000001", "500");
        // 轮内已确认应计 10（实扣 0：全部平台承担——恒等式 accrued = settled + platform_covered）
        jdbc.update(
                "UPDATE business_settle_batch SET accrued_credits = 10, platform_covered_credits = 10"
                        + " WHERE reply_id = 'reply-org'");
        GuardVerdict verdict = guard.admitCall("reply-org", "req-org-9");
        assertThat(verdict.should_stop()).isFalse();
    }

    /** 2026-11-29 聊天窗口重设计（§5.5.2-4 修订）：execution_state=terminal 立即使守卫拒绝新调用，
     * 与余额无关——先种足余额，排除耗尽路径干扰。 */
    @Test
    void executionStateTerminal立即使Guard拒绝新调用() throws Exception {
        seedLot("account", accountId, "100"); // 余额充足：拒绝只能来自 terminal 执行态
        precheck("reply-terminal", "sess-terminal", "spc000000002");
        transition("reply-terminal", "terminal", 1L);

        assertThatThrownBy(() -> guard.admitCall("reply-terminal", "req-after-terminal"))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> assertThat(((ApiException) e).code())
                        .isEqualTo("BILLING_ROUND_INVALID"));
    }

    private void registerDeviceAndPrecheck(String replyId) throws Exception {
        registerDevice(accessToken, "guard-dev");
        precheck(replyId, "sess-" + replyId, "spc000000002");
    }

    /** 设备登记并绑定当前会话（§2.7.1 桌面会话必填；多设备守卫-3 用基座）。 */
    private void registerDevice(String bearerToken, String name) throws Exception {
        java.security.KeyPairGenerator generator = java.security.KeyPairGenerator.getInstance("Ed25519");
        byte[] der = generator.generateKeyPair().getPublic().getEncoded();
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .post("/api/v1/devices")
                        .header("Authorization", "Bearer " + bearerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"" + name + "\",\"platform\":\"darwin\",\"public_key\":\""
                                + java.util.Base64.getEncoder().encodeToString(der)
                                + "\",\"public_key_fingerprint\":\""
                                + cn.hutool.crypto.digest.DigestUtil.sha256Hex(der) + "\"}"))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.status()
                        .isOk());
    }

    /** 预检（§5.6 2026-11-29 登记：session_id 必填）。 */
    private void precheck(String replyId, String sessionId, String spaceId) throws Exception {
        MvcResult result = mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .post("/api/v1/billing/rounds")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reply_id\":\"" + replyId + "\",\"session_id\":\"" + sessionId
                                + "\",\"space_id\":\"" + spaceId + "\",\"model_id\":\"deepseek-chat\"}"))
                .andReturn();
        if (result.getResponse().getStatus() != 200) {
            throw new IllegalStateException("预检失败：" + result.getResponse().getContentAsString());
        }
    }

    /** 执行状态转换（CAS 必填；2026-11-29 轮契约红测用）。 */
    private void transition(String replyId, String state, Long expectedVersion) throws Exception {
        MvcResult result = mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .post("/api/v1/billing/rounds/" + replyId + "/execution-state")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"execution_state\":\"" + state + "\",\"expected_state_version\":"
                                + expectedVersion + "}"))
                .andReturn();
        if (result.getResponse().getStatus() != 200) {
            throw new IllegalStateException(
                    "执行状态转换失败：" + result.getResponse().getContentAsString());
        }
    }

    /** 预检原样返回（守卫-6 断言拒绝状态与响应体用；session_id 必填口径）。 */
    private MvcResult precheckRaw(String replyId, String spaceId) throws Exception {
        return mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .post("/api/v1/billing/rounds")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reply_id\":\"" + replyId + "\",\"session_id\":\"sess-" + replyId + "\",\"space_id\":\"" + spaceId
                                + "\",\"model_id\":\"deepseek-chat\"}"))
                .andReturn();
    }

    /** checkpoint 协议断言（守卫-2：与模型准入同一裁决）。 */
    private void checkpointExpect(String replyId, boolean shouldStop, String stopReason) throws Exception {
        MvcResult result = mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .post("/api/v1/billing/rounds/" + replyId + "/checkpoint")
                        .header("Authorization", "Bearer " + accessToken))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(
                                "$.should_stop").value(shouldStop))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(
                                "$.stop_reason").value(stopReason))
                .andReturn();
        if (result.getResponse().getStatus() != 200) {
            throw new IllegalStateException("checkpoint 失败：" + result.getResponse().getContentAsString());
        }
    }

    private void closeRound(String replyId) throws Exception {
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .post("/api/v1/billing/rounds/" + replyId + "/close")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"finished_reason\":\"completed\"}"))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.status()
                        .isOk());
    }

    /** UTC 月份周期（守卫-5 跨月种子；offsetMonths=-1 为上一月）。 */
    private static String period(int offsetMonths) {
        return java.time.format.DateTimeFormatter.ofPattern("yyyy-MM")
                .format(java.time.Instant.now().atZone(java.time.ZoneOffset.UTC)
                        .minusMonths(-offsetMonths));
    }

    private void seedPrice() {
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok, min_charge_credits,"
                        + " effective_from) VALUES ('prc00000000g', 'deepseek-chat', 'deepseek', 0, 1,"
                        + " 1.7, 5.1, 0.17, 2.0, 0.1, '2026-01-01 00:00:00')");
        // T05：供应商成本行种子（逐尝试冻结成本快照）
        jdbc.update(
                "INSERT INTO business_provider_price (id, provider, model_id, currency,"
                        + " input_per_mtok, output_per_mtok, cache_read_per_mtok, cache_write_per_mtok,"
                        + " effective_from) VALUES ('ppr00000000g', 'deepseek', 'deepseek-chat', 'USD', 0.27,"
                        + " 1.1, 0.027, 0.27, '2026-01-01 00:00:00') ON DUPLICATE KEY UPDATE"
                        + " effective_from = VALUES(effective_from)");
    }

    private static int lotSeq = 0;

    private void seedLot(String ownerType, String ownerId, String amount) {
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount, remaining,"
                        + " rate_snapshot) VALUES (?, ?, ?, 'purchase', ?, ?, '{}')",
                "lot" + String.format("%09d", ++lotSeq),
                ownerType,
                ownerId,
                amount,
                amount);
    }

    private static int callSeq = 0;

    private void seedInflightCall(String replyId, String requestId, String observed) {
        String ownerType = replyId.startsWith("reply-org") ? "organization" : "account";
        String ownerId = ownerType.equals("organization") ? "org000000001" : accountId;
        String seq = String.format("%09d", ++callSeq);
        jdbc.update(
                "INSERT INTO business_gateway_call_record (id, reply_id, account_id, device_id,"
                        + " auth_session_id, owner_type, owner_id, channel_id, model_id, request_id,"
                        + " request_digest, status, usage_precision, observed_credits, pricing_snapshot,"
                        + " is_billable) VALUES (?, ?, ?, 'dev00000000g', 'ses00000000g', ?, ?,"
                        + " 'chn00000000g', 'deepseek-chat', ?, ?, 'streaming', 'estimated', ?, '{}', 1)",
                "cal" + seq,
                replyId,
                accountId,
                ownerType,
                ownerId,
                requestId,
                "digest" + seq,
                observed);
    }

    private void seedOrganizationRoundWithQuota(String quota, String used) throws Exception {
        seedOrganizationRig();
        seedOrgSubscriptionWithLimit(2); // 组织资格就绪（缺订阅时预检即 ORG_ENTITLEMENT_NOT_READY）
        seedQuotaRow(period(0), quota, used);
        precheck("reply-org", "sess-reply-org", "spc000000004");
    }

    /** 组织基座：组织＋空间＋成员（不种订阅/策略/额度，供守卫-6 变体分别叠加）。 */
    private void seedOrganizationRig() {
        jdbc.update(
                "INSERT INTO business_organization (id, name, owner_account_id, status) VALUES"
                        + " ('org000000001', '守卫组织', ?, 'active')",
                accountId);
        jdbc.update(
                "INSERT INTO business_organization_space (id, organization_id, name, created_by)"
                        + " VALUES ('spc000000004', 'org000000001', '团队空间', ?)",
                accountId);
        jdbc.update(
                "INSERT INTO business_membership (id, organization_id, account_id, role, status,"
                        + " membership_version, joined_at) VALUES ('mem000000002', 'org000000001', ?,"
                        + " 'owner', 'active', 1, NOW(6))",
                accountId);
    }

    /** 组织订阅快照，席位即并发基础值。 */
    private void seedOrgSubscriptionWithLimit(int seatCount) {
        ItPlans.insertPlan(jdbc, "pl000000g01", "organization", java.math.BigDecimal.ZERO,
                "monthly", java.math.BigDecimal.ZERO, java.math.BigDecimal.ZERO, null, seatCount,
                "active");
        String snapshotId = ItPlans.insertSnapshot(jdbc, "ps000000g01", "pl000000g01");
        ItPlans.insertSubscription(jdbc, "sub000000g01", "organization", "org000000001",
                snapshotId);
    }

    /** 成员周期额度行（守卫-5 支持新旧两期并存；id 按期派生避免覆盖）。 */
    private void seedQuotaRow(String period, String quota, String used) {
        jdbc.update(
                "INSERT INTO business_organization_member_quota (id, organization_id, account_id,"
                        + " period, quota_credits, used_credits) VALUES (?, 'org000000001',"
                        + " ?, ?, ?, ?) ON DUPLICATE KEY UPDATE quota_credits = VALUES(quota_credits),"
                        + " used_credits = VALUES(used_credits)",
                "mqtg" + period.replace("-", ""),
                accountId,
                period,
                quota,
                used);
    }

    /** 旧月批次（守卫-5：quota_period＝上一月；open 未停止、租期未过）。 */
    private void seedOrgRoundWithPeriod(String replyId, String period) {
        jdbc.update(
                "INSERT INTO business_settle_batch (reply_id, account_id, device_id,"
                        + " auth_session_id, space_id, owner_type, owner_id, membership_version,"
                        + " quota_period, status, rate_version, rules_version, rules_snapshot,"
                        + " pricing_snapshot, opened_at, expires_at, last_activity_at)"
                        + " VALUES (?, ?, 'dev00000000g', 'ses00000000g', 'spc000000004',"
                        + " 'organization', 'org000000001', 1, ?, 'open', 1, 1, '{}',"
                        + " '{\"models\":{\"deepseek-chat\":{\"rate_version\":1,\"cache_in_prompt_tokens\":false,"
                        + "\"input_credits_per_ktok\":\"1.7\",\"output_credits_per_ktok\":\"5.1\","
                        + "\"cache_read_credits_per_ktok\":\"0.17\",\"cache_write_credits_per_ktok\":"
                        + "\"2.0\",\"min_charge_credits\":\"0.1\",\"bands\":[]}}}',"
                        + " NOW(6), NOW(6) + INTERVAL 2 HOUR, NOW(6))",
                replyId,
                accountId,
                period);
    }

    /** 个人订阅快照；个人并发固定平台默认，不读取套餐限额。 */
    private void seedAccountPlanVersionNoLimits() {
        ItPlans.insertPlan(jdbc, "pl000000g02", "personal", java.math.BigDecimal.ZERO,
                "monthly", java.math.BigDecimal.ZERO, java.math.BigDecimal.ZERO, null, null,
                "active");
        String snapshotId = ItPlans.insertSnapshot(jdbc, "ps000000g02", "pl000000g02");
        ItPlans.insertSubscription(jdbc, "sub000000g02", "account", accountId, snapshotId);
    }
}
