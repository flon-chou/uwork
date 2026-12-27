package com.uwork.server.it;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import com.uwork.server.commerce.billing.service.GuardService;
import com.uwork.server.commerce.billing.service.ReconcileJob;
import com.uwork.server.commerce.billing.service.RoundService;
import com.uwork.server.common.ShortId;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.hutool.crypto.digest.DigestUtil;
import com.uwork.server.it.support.GatewayProvision;
import java.security.KeyPairGenerator;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.Base64;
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

/** 轮次时序（§5.5.2-1/7、§5.6；REQ-BILLING-02 云端判据）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class RoundIT extends ItBase {

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;
    @Autowired com.uwork.server.commerce.billing.service.RoundService roundService;
    @Autowired com.uwork.server.commerce.billing.service.GuardService guard;
    @Autowired com.uwork.server.commerce.billing.service.ReconcileJob recovery;

    private String accessToken;
    private String accountId;

    @BeforeEach
    void setup() throws Exception {
        jdbc.update("DELETE FROM system_auth_config");
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_settle_batch");
        jdbc.update("DELETE FROM business_gateway_token");
        jdbc.update("DELETE FROM business_device");
        ItDatabase.clearLedgerEntries(jdbc); // append-only 触发器下清账本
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
        jdbc.update("DELETE FROM business_model_overlay");
        jdbc.update("DELETE FROM business_model_channel");
        com.uwork.server.it.support.PriceSeed.clear(jdbc);
        accessToken = ItAccounts.registerAndLogin(mvc, mailBox, "round-user@example.com");
        accountId = jdbc.queryForObject("SELECT id FROM business_account", String.class);
        seedPrice("deepseek-chat", 1, "1.7", "5.1", "0.17", "2.0");
        GatewayProvision.seedReadinessFixture(jdbc, "deepseek-chat");
    }

    @Test
    void 预检先open重复预检幂等回读一轮恒一批次() throws Exception {
        String deviceId = registerDevice();
        MvcResult first = precheck("reply-r1", "sess-reply-r1", "spc000000002", "deepseek-chat")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("open"))
                .andExpect(jsonPath("$.rules_version").value(1))
                .andExpect(jsonPath("$.rate_version").value(1))
                .andExpect(jsonPath("$.pricing_snapshot").isString())
                .andExpect(jsonPath("$.expires_at").isString())
                .andReturn();
        String firstBody = first.getResponse().getContentAsString();
        precheck("reply-r1", "sess-reply-r1", "spc000000002", "deepseek-chat")
                .andExpect(status().isOk())
                .andExpect(result -> assertThat(result.getResponse().getContentAsString())
                        .isEqualTo(firstBody));
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_settle_batch WHERE reply_id = 'reply-r1'", Integer.class);
        assertThat(count).isEqualTo(1);
        assertThat(deviceId).isNotNull();
    }

    @Test
    void 下架模型预检返回MODEL_NOT_READY且不创建批次() throws Exception {
        registerDevice();
        jdbc.update("UPDATE business_model_overlay SET is_available = 0 WHERE model_id = 'deepseek-chat'");

        precheck("reply-down", "sess-reply-down", "spc000000002", "deepseek-chat")
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("MODEL_NOT_READY"));

        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_settle_batch WHERE reply_id = 'reply-down'", Integer.class);
        assertThat(count).isZero();
    }

    @Test
    void 会话未绑定设备预检拒绝() throws Exception {
        precheck("reply-nodev", "sess-reply-nodev", "spc000000002", "deepseek-chat").andExpect(status().isConflict());
    }

    @Test
    void closing后收尾closed重放拒绝且重复结束不双扣() throws Exception {
        registerDevice();
        precheck("reply-r2", "sess-reply-r2", "spc000000002", "deepseek-chat").andExpect(status().isOk());
        // 结束请求只进入 closing（T08 恢复-3；stop_reason 口径：完成＝null）
        mvc.perform(post("/api/v1/billing/rounds/reply-r2/close")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"finished_reason\":\"completed\",\"stop_reason\":null}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("closing"))
                .andExpect(jsonPath("$.finished_reason").value("completed"));
        // 恢复收尾：全部尝试已 accounted（本例无调用）→ closed
        recover();
        mvc.perform(post("/api/v1/billing/rounds/reply-r2/close")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"finished_reason\":\"completed\",\"stop_reason\":null}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("closed"))
                .andExpect(jsonPath("$.settled_credits").value(0));
        // closed 后再预检拒绝
        precheck("reply-r2", "sess-reply-r2", "spc000000002", "deepseek-chat").andExpect(status().isConflict());
        Integer rows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_settle_batch WHERE reply_id = 'reply-r2'", Integer.class);
        assertThat(rows).isEqualTo(1);
    }

    @Test
    void close带billing_stopped安全值落库() throws Exception {
        // 2026-11-30 审查登记（Task 4 P2-1；设计 §11.4 表注）：无法定位具体停止原因时
        // 内核以 stop_reason='billing_stopped' 安全值收尾，云端接受并落库（V11 CHECK 扩域）
        registerDevice();
        precheck("reply-stopped", "sess-reply-stopped", "spc000000002", "deepseek-chat")
                .andExpect(status().isOk());
        mvc.perform(post("/api/v1/billing/rounds/reply-stopped/close")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"finished_reason\":\"partial_due_to_credit\","
                                + "\"stop_reason\":\"billing_stopped\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("closing"))
                .andExpect(jsonPath("$.finished_reason").value("partial_due_to_credit"));
        recover();
        var row = jdbc.queryForMap(
                "SELECT status, stop_reason, finished_reason FROM business_settle_batch"
                        + " WHERE reply_id = 'reply-stopped'");
        assertThat(row.get("status")).isEqualTo("closed");
        assertThat(row.get("stop_reason")).isEqualTo("billing_stopped");
        assertThat(row.get("finished_reason")).isEqualTo("partial_due_to_credit");
    }

    @Test
    void 伪造归属他人replyId拒绝() throws Exception {
        registerDevice();
        precheck("reply-r3", "sess-reply-r3", "spc000000002", "deepseek-chat").andExpect(status().isOk());
        // 另一账号（本人设备/会话）重放他人 reply_id
        String otherAccess = ItAccounts.registerAndLogin(mvc, mailBox, "round-other@example.com");
        registerDeviceWith(otherAccess);
        mvc.perform(post("/api/v1/billing/rounds")
                        .header("Authorization", "Bearer " + otherAccess)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reply_id\":\"reply-r3\",\"session_id\":\"sess-reply-r3\","
                                + "\"space_id\":\"spc000000002\",\"model_id\":\"deepseek-chat\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("BILLING_ROUND_INVALID"));
    }

    @Test
    void 无预检轮checkpoint与close拒绝() throws Exception {
        registerDevice();
        mvc.perform(post("/api/v1/billing/rounds/reply-missing/checkpoint")
                        .header("Authorization", "Bearer " + accessToken))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("BILLING_PRECHECK_REQUIRED"));
    }

    @Test
    void 组织主体从组织空间行解析并校验模型许可() throws Exception {
        registerDevice();
        seedOrganization("deepseek-chat", null);
        precheck("reply-org1", "sess-reply-org1", "spc000000001", "deepseek-chat")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rules_version").value(1));
        String ownerType = jdbc.queryForObject(
                "SELECT owner_type FROM business_settle_batch WHERE reply_id = 'reply-org1'", String.class);
        assertThat(ownerType).isEqualTo("organization");
        Integer membershipVersion = jdbc.queryForObject(
                "SELECT membership_version FROM business_settle_batch WHERE reply_id = 'reply-org1'",
                Integer.class);
        assertThat(membershipVersion).isEqualTo(3);
        String quotaPeriod = jdbc.queryForObject(
                "SELECT quota_period FROM business_settle_batch WHERE reply_id = 'reply-org1'", String.class);
        assertThat(quotaPeriod).isEqualTo(
                DateTimeFormatter.ofPattern("yyyy-MM").format(Instant.now().atZone(ZoneOffset.UTC)));

        // 组织白名单不含该模型 → 拒绝
        jdbc.update(
                "INSERT INTO business_organization_policy (organization_id, allowed_model_ids)"
                        + " VALUES ('org000000001', '[\"other-model\"]')");
        precheck("reply-org2", "sess-reply-org2", "spc000000001", "deepseek-chat").andExpect(status().isBadRequest());
    }

    @Test
    void 改价后新轮新快照旧轮不追溯() throws Exception {
        registerDevice();
        precheck("reply-old", "sess-reply-old", "spc000000002", "deepseek-chat")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rate_version").value(1));
        seedPrice("deepseek-chat", 2, "2.0", "6.0", "0.20", "2.4");
        jdbc.update(
                "UPDATE business_model_price_version SET effective_to = NOW(6) WHERE model_id = 'deepseek-chat'"
                        + " AND rate_version = 1 AND effective_to IS NULL");
        precheck("reply-new", "sess-reply-new", "spc000000002", "deepseek-chat")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rate_version").value(2));
        Integer oldVersion = jdbc.queryForObject(
                "SELECT rate_version FROM business_settle_batch WHERE reply_id = 'reply-old'",
                Integer.class);
        assertThat(oldVersion).isEqualTo(1);
    }

    /** T08 恢复-3 ＋ 2026-11-29 轮契约修订：结束请求先 closing（同事务写 terminal 执行态/
     * closing_since/version+1，即刻释放执行名额），恢复收尾后 closed；closing 拒绝新调用；
     * 重复 close 幂等；最终摘要/金额稳定；在途轮全部终态后名额释放。 */
    @Test
    void 恢复3_结束请求先closing再closed且terminal执行态释放名额() throws Exception {
        registerDevice();
        seedOrganization(null, null);
        precheck("reply-cl", "sess-reply-cl", "spc000000002", "deepseek-chat")
                .andExpect(status().isOk());
        GatewayProvision.seedLot(jdbc, "lot0000000cl", "account", accountId, "100", true);
        // 结束请求：open → closing（返回批次资源，消费方须识别 closing；完成＝stop_reason null）
        MvcResult close1 = mvc.perform(post("/api/v1/billing/rounds/reply-cl/close")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"finished_reason\":\"completed\",\"stop_reason\":null}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.execution_state").value("terminal"))
                .andReturn();
        assertThat(close1.getResponse().getContentAsString()).contains("\"status\":\"closing\"");
        var closingRow = jdbc.queryForMap(
                "SELECT status, execution_state, closing_since, state_version FROM"
                        + " business_settle_batch WHERE reply_id = 'reply-cl'");
        assertThat(closingRow.get("status")).isEqualTo("closing");
        assertThat(closingRow.get("execution_state")).isEqualTo("terminal");
        assertThat(closingRow.get("closing_since")).isNotNull();
        assertThat(((Number) closingRow.get("state_version")).longValue()).isEqualTo(2L);
        // closing 拒绝新调用
        assertThatThrownBy(() -> guard.admitCall("reply-cl", "req-cl-1"))
                .isInstanceOf(Exception.class)
                .hasMessageContaining("closing");
        // terminal 执行态即刻释放名额（§5.5.2-0 修订）：占满 2 后第三轮 429
        precheck("reply-cl-2", "sess-reply-cl-2", "spc000000002", "deepseek-chat")
                .andExpect(status().isOk());
        precheck("reply-cl-3", "sess-reply-cl-3", "spc000000002", "deepseek-chat")
                .andExpect(status().isOk());
        mvc.perform(post("/api/v1/billing/rounds")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reply_id\":\"reply-cl-4\",\"session_id\":\"sess-reply-cl-4\","
                                + "\"space_id\":\"spc000000002\",\"model_id\":\"deepseek-chat\"}"))
                .andExpect(status().isTooManyRequests());
        // 重复 close 幂等：仍 closing、finished_reason 稳定
        mvc.perform(post("/api/v1/billing/rounds/reply-cl/close")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"finished_reason\":\"completed\",\"stop_reason\":null}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("closing"));
        // 恢复收尾：closing → closed（digest/settled_at 写入，金额稳定）
        int finalized = recovery.recoverPending();
        assertThat(finalized).isGreaterThanOrEqualTo(1);
        var closed = jdbc.queryForMap(
                "SELECT status, usage_digest, settled_at FROM business_settle_batch"
                        + " WHERE reply_id = 'reply-cl'");
        assertThat(closed.get("status")).isEqualTo("closed");
        assertThat(closed.get("usage_digest")).isNotNull();
        String digestFirst = String.valueOf(closed.get("usage_digest"));
        recovery.recoverPending(); // 重复扫描幂等
        var again = jdbc.queryForMap(
                "SELECT usage_digest, settled_at, settled_credits FROM business_settle_batch"
                        + " WHERE reply_id = 'reply-cl'");
        assertThat(String.valueOf(again.get("usage_digest"))).isEqualTo(digestFirst);
        assertThat(((java.math.BigDecimal) again.get("settled_credits")).signum()).isZero();
        // 名额释放：在途两轮全部终态后第四轮准入
        close("reply-cl-2", "completed", null);
        close("reply-cl-3", "completed", null);
        recover();
        precheck("reply-cl-4", "sess-reply-cl-4", "spc000000002", "deepseek-chat")
                .andExpect(status().isOk());
    }

    @Test
    void checkpoint协议个人额度为空() throws Exception {
        registerDevice();
        seedLot("account", accountId, "100");
        precheck("reply-ckpt", "sess-reply-ckpt", "spc000000002", "deepseek-chat").andExpect(status().isOk());
        mvc.perform(post("/api/v1/billing/rounds/reply-ckpt/checkpoint")
                        .header("Authorization", "Bearer " + accessToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.should_stop").value(false))
                .andExpect(jsonPath("$.settled_credits").value(0))
                .andExpect(jsonPath("$.effective_balance").value(100))
                .andExpect(jsonPath("$.effective_quota").doesNotExist())
                .andExpect(jsonPath("$.precision").value("estimated"));
    }

    @Test
    void open租期超时扫描interrupted零额封账() throws Exception {
        registerDevice();
        precheck("reply-stale", "sess-reply-stale", "spc000000002", "deepseek-chat").andExpect(status().isOk());
        jdbc.update(
                "UPDATE business_settle_batch SET expires_at = '2020-01-01 00:00:00'"
                        + " WHERE reply_id = 'reply-stale'");
        int swept = roundService.sweepExpired();
        assertThat(swept).isGreaterThanOrEqualTo(1);
        // 扫描原子收敛 expired/interrupted/terminal/closing（在途先入 closing 清算）
        var sweptRow = jdbc.queryForMap(
                "SELECT status, execution_state, stop_reason, finished_reason FROM"
                        + " business_settle_batch WHERE reply_id = 'reply-stale'");
        assertThat(sweptRow.get("status")).isEqualTo("closing");
        assertThat(sweptRow.get("execution_state")).isEqualTo("terminal");
        assertThat(sweptRow.get("stop_reason")).isEqualTo("expired");
        assertThat(sweptRow.get("finished_reason")).isEqualTo("interrupted");
        // 恢复收尾（无用量零额）→ closed
        recover();
        var closedRow = jdbc.queryForMap(
                "SELECT status, finished_reason, settled_at FROM business_settle_batch"
                        + " WHERE reply_id = 'reply-stale'");
        assertThat(closedRow.get("status")).isEqualTo("closed");
        assertThat(closedRow.get("finished_reason")).isEqualTo("interrupted");
        assertThat(closedRow.get("settled_at")).isNotNull();
    }

    @Test
    void 模型无生效价格预检拒绝() throws Exception {
        registerDevice();
        precheck("reply-noprice", "sess-reply-noprice", "spc000000002", "model-x").andExpect(status().isConflict());
    }

    /** 2026-11-29 聊天窗口重设计（§5.5.2-1 修订）：closed 轮重复预检直接拒绝、永不重开、不另建批次。 */
    @Test
    void 已关闭轮重复预检拒绝且不重开() throws Exception {
        registerDevice();
        precheck("reply-closed", "sess-closed", "spc000000002", "deepseek-chat")
                .andExpect(status().isOk());
        close("reply-closed", "completed", null);
        recover();

        precheck("reply-closed", "sess-closed", "spc000000002", "deepseek-chat")
                .andExpect(status().isConflict());
        // 不重开：一轮恒一批次（§5.5.1）
        Integer rows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_settle_batch WHERE reply_id = 'reply-closed'",
                Integer.class);
        assertThat(rows).isEqualTo(1);
    }

    /** closed 轮读（GET /api/v1/me/billing/rounds/{reply_id}）：已封账轮 next_poll_after_ms 为空。 */
    @Test
    void closed轮读nextPoll为空() throws Exception {
        registerDevice();
        precheck("reply-read", "sess-read", "spc000000002", "deepseek-chat");
        close("reply-read", "completed", null);
        recover();

        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .get("/api/v1/me/billing/rounds/reply-read")
                        .header("Authorization", "Bearer " + accessToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.next_poll_after_ms")
                        .value(org.hamcrest.Matchers.nullValue()));
    }

    /**
     * P1-1/P1-4（2026-11-30 审查）：执行状态转换契约——awaiting→running 容量不足 429＋
     * waiting_admission 落库＋当前版本；CAS 版本不匹配 409＋current_state_version；
     * running 幂等重放 200 不推版本；双 awaiting 恢复在主体锁内串行重算、不超卖
     * max_concurrent_runs（§5.5.2-0/§11.3）。
     */
    @Test
    void 执行状态转换_容量转换_CAS与幂等() throws Exception {
        registerDevice();
        precheck("reply-t1", "sess-t1", "spc000000002", "deepseek-chat").andExpect(status().isOk());
        precheck("reply-t2", "sess-t2", "spc000000002", "deepseek-chat").andExpect(status().isOk());
        // 个人默认上限 2：r1/r2 占满。r1 → awaiting_permission（释放 1，version 1→2）
        transition("reply-t1", "awaiting_permission", 1L)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.execution_state").value("awaiting_permission"))
                .andExpect(jsonPath("$.state_version").value(2));
        // 释放后可再开一轮：r3 → running（r2/r3 占满）
        precheck("reply-t3", "sess-t3", "spc000000002", "deepseek-chat").andExpect(status().isOk());
        // awaiting→running 容量不足：429＋同事务置 waiting_admission＋返回当前版本（2→3）
        mvc.perform(post("/api/v1/billing/rounds/reply-t1/execution-state")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"execution_state\":\"running\",\"expected_state_version\":2}"))
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("BILLING_CONCURRENCY_LIMIT"))
                .andExpect(jsonPath("$.current_state_version").value(3))
                .andExpect(jsonPath("$.execution_state").value("waiting_admission"));
        var waiting = jdbc.queryForMap(
                "SELECT execution_state, state_version FROM business_settle_batch"
                        + " WHERE reply_id = 'reply-t1'");
        assertThat(waiting.get("execution_state")).isEqualTo("waiting_admission");
        assertThat(((Number) waiting.get("state_version")).longValue()).isEqualTo(3L);
        // CAS 版本不匹配：409＋当前版本（库内状态与版本不动）
        mvc.perform(post("/api/v1/billing/rounds/reply-t1/execution-state")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"execution_state\":\"terminal\",\"expected_state_version\":1}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("BILLING_ROUND_INVALID"))
                .andExpect(jsonPath("$.current_state_version").value(3));
        assertThat(jdbc.queryForObject(
                "SELECT execution_state FROM business_settle_batch WHERE reply_id = 'reply-t1'",
                String.class)).isEqualTo("waiting_admission");
        // running 幂等重放：200 且不推进版本（version 保持 1）
        transition("reply-t2", "running", 1L)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.execution_state").value("running"))
                .andExpect(jsonPath("$.state_version").value(1));
        // 双 awaiting 恢复不超卖：r2 也转 awaiting（r2/r3…重排占用）后补满容量，
        // 两个 awaiting 轮先后恢复均 429→waiting_admission，running 恒为 2
        transition("reply-t2", "awaiting_permission", 1L)
                .andExpect(status().isOk());
        precheck("reply-t4", "sess-t4", "spc000000002", "deepseek-chat").andExpect(status().isOk());
        mvc.perform(post("/api/v1/billing/rounds/reply-t1/execution-state")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"execution_state\":\"running\",\"expected_state_version\":3}"))
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.current_state_version").value(4));
        mvc.perform(post("/api/v1/billing/rounds/reply-t2/execution-state")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"execution_state\":\"running\",\"expected_state_version\":2}"))
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.current_state_version").value(3));
        Integer running = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_settle_batch WHERE owner_type = 'account'"
                        + " AND owner_id = ? AND execution_state = 'running' AND expires_at >= NOW(6)",
                Integer.class,
                accountId);
        assertThat(running).as("双 awaiting 恢复不超卖：running 恒为上限 2").isEqualTo(2);
        var states = jdbc.queryForList(
                "SELECT reply_id, execution_state FROM business_settle_batch"
                        + " WHERE reply_id IN ('reply-t1','reply-t2') ORDER BY reply_id");
        assertThat(states.get(0)).containsEntry("execution_state", "waiting_admission");
        assertThat(states.get(1)).containsEntry("execution_state", "waiting_admission");
    }

    /** P1-2（2026-11-30 审查）：已移除成员（旧设备令牌）对原组织轮 transition 一律拒绝，
     * 与轮读同 404 同形口径、不泄露存在性（§5.6：transition 校验当前有效成员资格）。 */
    @Test
    void 已移除成员对原组织轮transition拒绝() throws Exception {
        registerDevice();
        seedOrganization(null, null); // 本人＝owner（org000000001/spc000000001）
        String memberToken = ItAccounts.registerAndLogin(mvc, mailBox, "round-member@example.com");
        String memberAccountId = jdbc.queryForObject(
                "SELECT id FROM business_account WHERE primary_email = 'round-member@example.com'",
                String.class);
        registerDeviceWith(memberToken);
        jdbc.update(
                "INSERT INTO business_membership (id, organization_id, account_id, role, status,"
                        + " membership_version, joined_at) VALUES ('mem0000000m', 'org000000001', ?,"
                        + " 'member', 'active', 1, NOW(6))",
                memberAccountId);
        String period = DateTimeFormatter.ofPattern("yyyy-MM")
                .format(Instant.now().atZone(ZoneOffset.UTC));
        jdbc.update(
                "INSERT INTO business_organization_member_quota (id, organization_id, account_id,"
                        + " period, quota_credits) VALUES ('mqt0000000m', 'org000000001', ?, ?, 10000)",
                memberAccountId,
                period);
        // 成员在组织空间开轮（version 1）
        mvc.perform(post("/api/v1/billing/rounds")
                        .header("Authorization", "Bearer " + memberToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reply_id\":\"reply-mem1\",\"session_id\":\"sess-reply-mem1\","
                                + "\"space_id\":\"spc000000001\",\"model_id\":\"deepseek-chat\"}"))
                .andExpect(status().isOk());
        // 移除成员（leaving/left 同拒；此处置 left）
        jdbc.update(
                "UPDATE business_membership SET status = 'left' WHERE organization_id ="
                        + " 'org000000001' AND account_id = ?",
                memberAccountId);
        // 旧设备令牌对原组织轮 transition → 404（同轮读口径，不泄露存在性）
        mvc.perform(post("/api/v1/billing/rounds/reply-mem1/execution-state")
                        .header("Authorization", "Bearer " + memberToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"execution_state\":\"awaiting_permission\","
                                + "\"expected_state_version\":1}"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("BILLING_ROUND_INVALID"));
    }

    /** P1-3（2026-11-30 审查）：precision_summary 严格口径——measured+unknown 与
     * estimated+unknown 均判 mixed（含 unknown 不得判 final/estimated），全 measured 判 final。
     * 每轮断言后转 awaiting 释放执行名额（个人默认上限 2），新轮预检不受前轮占位影响。 */
    @Test
    void 轮读精度_measured与unknown并存判mixed() throws Exception {
        registerDevice();
        precheck("reply-prec", "sess-prec", "spc000000002", "deepseek-chat").andExpect(status().isOk());
        seedUsage("reply-prec", "req-prec-m", "measured");
        seedUsage("reply-prec", "req-prec-u", "unknown");
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .get("/api/v1/me/billing/rounds/reply-prec")
                        .header("Authorization", "Bearer " + accessToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.precision_summary").value("mixed"));
        transition("reply-prec", "awaiting_permission", 1L).andExpect(status().isOk());
        // 全映射面（直接对同一只读投影断言）：measured+estimated+unknown→mixed、
        // estimated+unknown→mixed、全 measured→final、全 estimated→estimated、仅 unknown→unknown
        precheck("reply-prec2", "sess-prec2", "spc000000002", "deepseek-chat").andExpect(status().isOk());
        seedUsage("reply-prec2", "req-prec2-e", "estimated");
        seedUsage("reply-prec2", "req-prec2-u", "unknown");
        assertThat(roundService.precisionSummary("reply-prec2")).isEqualTo("mixed");
        transition("reply-prec2", "awaiting_permission", 1L).andExpect(status().isOk());
        precheck("reply-prec3", "sess-prec3", "spc000000002", "deepseek-chat").andExpect(status().isOk());
        seedUsage("reply-prec3", "req-prec3-m", "measured");
        assertThat(roundService.precisionSummary("reply-prec3")).isEqualTo("final");
        transition("reply-prec3", "awaiting_permission", 1L).andExpect(status().isOk());
        precheck("reply-prec4", "sess-prec4", "spc000000002", "deepseek-chat").andExpect(status().isOk());
        seedUsage("reply-prec4", "req-prec4-e", "estimated");
        assertThat(roundService.precisionSummary("reply-prec4")).isEqualTo("estimated");
        transition("reply-prec4", "awaiting_permission", 1L).andExpect(status().isOk());
        precheck("reply-prec5", "sess-prec5", "spc000000002", "deepseek-chat").andExpect(status().isOk());
        seedUsage("reply-prec5", "req-prec5-u", "unknown");
        assertThat(roundService.precisionSummary("reply-prec5")).isEqualTo("unknown");
    }

    // ===== 2026-11-29 轮契约红测辅助（只封装真实 MockMvc/JdbcTemplate/ReconcileJob 调用，
    // 不复制生产状态机；Step 7 收口后为 RoundIT 唯一入口）=====

    /** 预检（会话 ID 必填口径）：POST /api/v1/billing/rounds。 */
    /** 团队并发组（V36）：同非空组运行中批次共享 1 个顶层并发名额，普通批次各自占席。 */
    @Test
    void 团队并发组共享一个并发名额() throws Exception {
        registerDevice();
        precheckGroup("reply-g1", "sess-g1", "team-1").andExpect(status().isOk());
        precheckGroup("reply-g2", "sess-g2", "team-1").andExpect(status().isOk());
        precheckGroup("reply-g3", "sess-g3", "team-1").andExpect(status().isOk());
        // 组占 1 席；普通轮占第 2 席后仍满额，再开普通轮 429
        precheck("reply-g4", "sess-g4", "spc000000002", "deepseek-chat").andExpect(status().isOk());
        precheck("reply-g5", "sess-g5", "spc000000002", "deepseek-chat")
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("BILLING_CONCURRENCY_LIMIT"));
        assertThat(jdbc.queryForObject(
                "SELECT concurrency_group FROM business_settle_batch WHERE reply_id = 'reply-g1'",
                String.class)).isEqualTo("team-1");
        // 名额已满但同组已有运行中批次：新成员加入共享既有组名额，不另占席
        precheckGroup("reply-g6", "sess-g6", "team-1").andExpect(status().isOk());
        // 关掉普通轮释放其名额后，普通轮可再开
        close("reply-g4", "completed", null);
        precheck("reply-g7", "sess-g7", "spc000000002", "deepseek-chat").andExpect(status().isOk());
    }

    private org.springframework.test.web.servlet.ResultActions precheckGroup(
            String replyId, String sessionId, String group) throws Exception {
        return mvc.perform(post("/api/v1/billing/rounds")
                .header("Authorization", "Bearer " + accessToken)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"reply_id\":\"" + replyId + "\",\"session_id\":\"" + sessionId
                        + "\",\"space_id\":\"spc000000002\",\"model_id\":\"deepseek-chat\","
                        + "\"concurrency_group\":\"" + group + "\"}"));
    }

    private org.springframework.test.web.servlet.ResultActions precheck(
            String replyId, String sessionId, String spaceId, String modelId) throws Exception {
        return mvc.perform(post("/api/v1/billing/rounds")
                .header("Authorization", "Bearer " + accessToken)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"reply_id\":\"" + replyId + "\",\"session_id\":\"" + sessionId
                        + "\",\"space_id\":\"" + spaceId + "\",\"model_id\":\"" + modelId + "\"}"));
    }

    /** 结束报告：POST /api/v1/billing/rounds/{reply_id}/close（stop_reason 可空）。 */
    private org.springframework.test.web.servlet.MvcResult close(
            String replyId, String finishedReason, String stopReason) throws Exception {
        StringBuilder body = new StringBuilder("{\"finished_reason\":\"" + finishedReason + "\"");
        if (stopReason != null) {
            body.append(",\"stop_reason\":\"").append(stopReason).append("\"");
        }
        return mvc.perform(post("/api/v1/billing/rounds/" + replyId + "/close")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body.append('}').toString()))
                .andExpect(status().isOk())
                .andReturn();
    }

    /** 执行状态转换：POST /api/v1/billing/rounds/{reply_id}/execution-state（CAS 必填；状态由用例断言）。 */
    private org.springframework.test.web.servlet.ResultActions transition(
            String replyId, String state, Long expectedVersion) throws Exception {
        return mvc.perform(post("/api/v1/billing/rounds/" + replyId + "/execution-state")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"execution_state\":\"" + state + "\",\"expected_state_version\":"
                                + expectedVersion + "}"));
    }

    /** usage 明细种子（轮读精度汇总投影；precision∈measured/estimated/unknown）。 */
    private void seedUsage(String replyId, String requestId, String precision) {
        jdbc.update(
                "INSERT INTO business_usage_record (id, reply_id, request_id, retry_seq, model_id,"
                        + " seq, source, `precision`, non_token_items, pricing_snapshot,"
                        + " charged_credits) VALUES (?, ?, ?, 0, 'deepseek-chat', 1, 'model_call',"
                        + " ?, '{}', '{}', 0)",
                ShortId.next(),
                replyId,
                requestId,
                precision);
    }

    /** 恢复扫描：真实 ReconcileJob.recoverPending（收尾 closing→closed、清算在途）。 */
    private void recover() {
        recovery.recoverPending();
    }

    private String registerDevice() throws Exception {
        return registerDeviceWith(accessToken);
    }

    private String registerDeviceWith(String access) throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("Ed25519");
        byte[] der = generator.generateKeyPair().getPublic().getEncoded();
        MvcResult result = mvc.perform(post("/api/v1/devices")
                        .header("Authorization", "Bearer " + access)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"round-dev\",\"platform\":\"darwin\","
                                + "\"public_key\":\"" + Base64.getEncoder().encodeToString(der) + "\","
                                + "\"public_key_fingerprint\":\"" + DigestUtil.sha256Hex(der) + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        return com.jayway.jsonpath.JsonPath.read(
                result.getResponse().getContentAsString(), "$.device_id");
    }

    private void seedPrice(
            String modelId, int rateVersion, String in, String out, String cacheRead, String cacheWrite) {
        com.uwork.server.it.support.PriceSeed.seedFullVersion(jdbc, modelId, rateVersion,
                in, out, cacheRead, cacheWrite, "0.1");
    }

    private void seedLot(String ownerType, String ownerId, String amount) {
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount, remaining,"
                        + " rate_snapshot) VALUES ('lot00000000r', ?, ?, 'purchase', ?, ?, '{}')",
                ownerType,
                ownerId,
                amount,
                amount);
    }

    private void seedOrganization(String allowedModel, String allowedJson) {
        jdbc.update(
                "INSERT INTO business_organization (id, name, owner_account_id, status) VALUES"
                        + " ('org000000001', '测试组织', ?, 'active')",
                accountId);
        jdbc.update(
                "INSERT INTO business_organization_space (id, organization_id, name, created_by)"
                        + " VALUES ('spc000000001', 'org000000001', '团队空间', ?)",
                accountId);
        jdbc.update(
                "INSERT INTO business_membership (id, organization_id, account_id, role, status,"
                        + " membership_version, joined_at) VALUES ('mem000000001', 'org000000001', ?,"
                        + " 'owner', 'active', 3, NOW(6))",
                accountId);
        // T06 组织资格规则：预检须有有效订阅（缺订阅即 ORG_ENTITLEMENT_NOT_READY）
        ItPlans.insertPlan(jdbc, "pl000000r01", "organization", java.math.BigDecimal.ZERO,
                "monthly", java.math.BigDecimal.ZERO, java.math.BigDecimal.ZERO, null, 2,
                "active");
        ItPlans.insertSubscription(jdbc, "sub000000r1", "organization", "org000000001",
                ItPlans.insertSnapshot(jdbc, "ps000000r1", "pl000000r01"));
        String period = DateTimeFormatter.ofPattern("yyyy-MM").format(Instant.now().atZone(ZoneOffset.UTC));
        jdbc.update(
                "INSERT INTO business_organization_member_quota (id, organization_id, account_id,"
                        + " period, quota_credits) VALUES ('mqt00000000r', 'org000000001', ?, ?, 10000)",
                accountId,
                period);
        if (allowedJson != null) {
            jdbc.update(
                    "INSERT INTO business_organization_policy (organization_id, allowed_model_ids)"
                            + " VALUES (?, ?)",
                    "org000000001",
                    allowedJson);
        }
    }
}
