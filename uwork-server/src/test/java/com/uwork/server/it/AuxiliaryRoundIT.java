package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.commerce.billing.service.ReconcileJob;
import com.uwork.server.it.support.FakeUpstreamServer;
import com.uwork.server.it.support.GatewayProvision;
import com.uwork.server.it.support.PriceSeed;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

/**
 * 辅助轮（§5.13.1、ADR-032）：合成轮标识与会话为空建轮、round_kind 随轮读下发、
 * 与聊天轮共享并发名额、无 HITL 不进入等待态、租期固定两小时、复用预检归属校验、
 * 经网关调用归属辅助轮并计费。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class AuxiliaryRoundIT extends ItBase {

    private static final String MODEL = "deepseek/deepseek-chat-upstream";
    private static final String AUX_ID = "aux_qz4m2xk7ab3c";
    private static final String CHAT_URL = "/api/v1/model-gateway/v1/chat/completions";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;
    @Autowired ReconcileJob recovery;

    private FakeUpstreamServer upstream;
    private String accessToken;
    private String gatewayToken;
    private String accountId;
    private String operatorToken;

    @BeforeEach
    void setup() throws Exception {
        jdbc.update("DELETE FROM system_auth_config");
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_settle_batch");
        jdbc.update("DELETE FROM business_gateway_call_record");
        jdbc.update("DELETE FROM business_usage_record");
        jdbc.update("DELETE FROM business_gateway_token");
        jdbc.update("DELETE FROM business_device");
        ItDatabase.clearLedgerEntries(jdbc);
        jdbc.update("DELETE FROM business_credit_lot");
        jdbc.update("DELETE FROM business_organization_member_quota");
        jdbc.update("DELETE FROM business_billing_subject");
        jdbc.update("DELETE FROM business_organization_policy");
        jdbc.update("DELETE FROM business_model_overlay");
        jdbc.update("DELETE FROM business_model_channel");
        jdbc.update("DELETE FROM system_exchange_ratio");
        PriceSeed.clear(jdbc);
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        upstream = FakeUpstreamServer.start();
        accessToken = ItAccounts.registerAndLogin(mvc, mailBox, "aux-round-user@example.com");
        accountId = jdbc.queryForObject(
                "SELECT id FROM business_account WHERE primary_email = 'aux-round-user@example.com'",
                String.class);
        gatewayToken = GatewayProvision.issueGatewayToken(mvc, jdbc, accessToken);
        operatorToken = GatewayProvision.bootstrapOperator(mvc, jdbc);
        GatewayProvision.seedPrice(jdbc, MODEL, 0.1);
        GatewayProvision.seedChannel(mvc, jdbc, operatorToken, upstream.baseUrl());
        GatewayProvision.seedLot(jdbc, "lot0000aux01", "account", accountId, "100", false);
    }

    @AfterEach
    void teardown() {
        if (upstream != null) {
            upstream.stop();
        }
    }

    @Test
    void 辅助轮预检建轮_轮读下发round_kind_租期两小时_重放幂等_收口terminal() throws Exception {
        String body = "{\"reply_id\":\"" + AUX_ID + "\",\"session_id\":null,"
                + "\"space_id\":\"spc000000041\",\"model_id\":\"" + MODEL + "\","
                + "\"round_kind\":\"auxiliary\"}";
        MvcResult first = mvc.perform(post("/api/v1/billing/rounds")
                        .header("Authorization", ItAccounts.bearer(accessToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.reply_id").value(AUX_ID))
                .andExpect(jsonPath("$.status").value("open"))
                .andReturn();

        var row = jdbc.queryForMap(
                "SELECT session_id, round_kind, execution_state, state_version,"
                        + " TIMESTAMPDIFF(SECOND, opened_at, expires_at) AS lease_seconds"
                        + " FROM business_settle_batch WHERE reply_id = ?", AUX_ID);
        assertThat(row.get("session_id")).isNull();
        assertThat(row.get("round_kind")).isEqualTo("auxiliary");
        assertThat(row.get("execution_state")).isEqualTo("running");
        assertThat(((Number) row.get("state_version")).longValue()).isEqualTo(1L);
        assertThat(((Number) row.get("lease_seconds")).longValue()).isEqualTo(7200L);

        mvc.perform(get("/api/v1/me/billing/rounds/" + AUX_ID)
                        .header("Authorization", ItAccounts.bearer(accessToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.reply_id").value(AUX_ID))
                .andExpect(jsonPath("$.round_kind").value("auxiliary"))
                .andExpect(jsonPath("$.session_id").doesNotExist())
                .andExpect(jsonPath("$.execution_state").value("running"));

        // 同 reply_id 重复预检：归属一致返回冻结快照，不延长租期
        String expiresAt = jdbc.queryForObject(
                "SELECT DATE_FORMAT(expires_at, '%Y-%m-%d %H:%i:%s.%f') FROM business_settle_batch"
                        + " WHERE reply_id = ?", String.class, AUX_ID);
        MvcResult replay = mvc.perform(post("/api/v1/billing/rounds")
                        .header("Authorization", ItAccounts.bearer(accessToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(replay.getResponse().getContentAsString())
                .isEqualTo(first.getResponse().getContentAsString());
        assertThat(jdbc.queryForObject(
                "SELECT DATE_FORMAT(expires_at, '%Y-%m-%d %H:%i:%s.%f') FROM business_settle_batch"
                        + " WHERE reply_id = ?", String.class, AUX_ID)).isEqualTo(expiresAt);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_settle_batch WHERE reply_id = ?", Integer.class, AUX_ID))
                .isEqualTo(1);

        // 显式收口：执行态置 terminal；恢复扫描兜底封账 closed
        mvc.perform(post("/api/v1/billing/rounds/" + AUX_ID + "/close")
                        .header("Authorization", ItAccounts.bearer(accessToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"finished_reason\":\"completed\",\"stop_reason\":null}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("closing"))
                .andExpect(jsonPath("$.execution_state").value("terminal"));
        recovery.recoverPending();
        mvc.perform(get("/api/v1/me/billing/rounds/" + AUX_ID)
                        .header("Authorization", ItAccounts.bearer(accessToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.round_kind").value("auxiliary"))
                .andExpect(jsonPath("$.status").value("closed"));
    }

    @Test
    void 辅助轮入参形状校验_缺省chat仍必填会话() throws Exception {
        for (String body : new String[] {
            // 合成轮标识不合形
            "{\"reply_id\":\"reply-plain\",\"session_id\":null,\"space_id\":\"spc000000041\","
                    + "\"model_id\":\"" + MODEL + "\",\"round_kind\":\"auxiliary\"}",
            "{\"reply_id\":\"aux_short\",\"session_id\":null,\"space_id\":\"spc000000041\","
                    + "\"model_id\":\"" + MODEL + "\",\"round_kind\":\"auxiliary\"}",
            // 辅助轮会话须为空
            "{\"reply_id\":\"" + AUX_ID + "\",\"session_id\":\"sess-x\",\"space_id\":\"spc000000041\","
                    + "\"model_id\":\"" + MODEL + "\",\"round_kind\":\"auxiliary\"}",
            // round_kind 非法
            "{\"reply_id\":\"reply-plain\",\"session_id\":\"sess-x\",\"space_id\":\"spc000000041\","
                    + "\"model_id\":\"" + MODEL + "\",\"round_kind\":\"shadow\"}"
        }) {
            mvc.perform(post("/api/v1/billing/rounds")
                            .header("Authorization", ItAccounts.bearer(accessToken))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(body))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"));
        }
        // chat 仍必填 session_id
        mvc.perform(post("/api/v1/billing/rounds")
                        .header("Authorization", ItAccounts.bearer(accessToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reply_id\":\"reply-chat-nosess\",\"space_id\":\"spc000000041\","
                                + "\"model_id\":\"" + MODEL + "\"}"))
                .andExpect(status().isBadRequest());
        // 缺省 round_kind 按 chat 建轮并随轮读下发
        mvc.perform(post("/api/v1/billing/rounds")
                        .header("Authorization", ItAccounts.bearer(accessToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reply_id\":\"reply-chat-ok\",\"session_id\":\"sess-chat-ok\","
                                + "\"space_id\":\"spc000000041\",\"model_id\":\"" + MODEL + "\"}"))
                .andExpect(status().isOk());
        assertThat(jdbc.queryForObject(
                "SELECT round_kind FROM business_settle_batch WHERE reply_id = 'reply-chat-ok'",
                String.class)).isEqualTo("chat");
        mvc.perform(get("/api/v1/me/billing/rounds/reply-chat-ok")
                        .header("Authorization", ItAccounts.bearer(accessToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.round_kind").value("chat"));
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_settle_batch WHERE round_kind = 'auxiliary'",
                Integer.class)).isZero();
    }

    @Test
    void 辅助轮重复预检按round_kind与归属校验_终态不重开() throws Exception {
        precheck("{\"reply_id\":\"" + AUX_ID + "\",\"session_id\":null,"
                + "\"space_id\":\"spc000000041\",\"model_id\":\"" + MODEL + "\","
                + "\"round_kind\":\"auxiliary\"}")
                .andExpect(status().isOk());
        // 归属校验：space 不同拒绝
        precheck("{\"reply_id\":\"" + AUX_ID + "\",\"session_id\":null,"
                + "\"space_id\":\"spc000000042\",\"model_id\":\"" + MODEL + "\","
                + "\"round_kind\":\"auxiliary\"}")
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("BILLING_ROUND_INVALID"));
        // 归属校验：round_kind 与既有批次不一致拒绝
        precheck("{\"reply_id\":\"" + AUX_ID + "\",\"session_id\":\"sess-x\","
                + "\"space_id\":\"spc000000041\",\"model_id\":\"" + MODEL + "\","
                + "\"round_kind\":\"chat\"}")
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("BILLING_ROUND_INVALID"));
        // 收口后重复预检拒绝、不重开
        mvc.perform(post("/api/v1/billing/rounds/" + AUX_ID + "/close")
                        .header("Authorization", ItAccounts.bearer(accessToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"finished_reason\":\"completed\",\"stop_reason\":null}"))
                .andExpect(status().isOk());
        precheck("{\"reply_id\":\"" + AUX_ID + "\",\"session_id\":null,"
                + "\"space_id\":\"spc000000041\",\"model_id\":\"" + MODEL + "\","
                + "\"round_kind\":\"auxiliary\"}")
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("BILLING_ROUND_INVALID"));
    }

    @Test
    void 辅助轮占用主体并发名额_无HITL不可进入等待态() throws Exception {
        String aux2 = "aux_aaaaaaaaaaaa";
        precheck("{\"reply_id\":\"" + AUX_ID + "\",\"session_id\":null,"
                + "\"space_id\":\"spc000000041\",\"model_id\":\"" + MODEL + "\","
                + "\"round_kind\":\"auxiliary\"}")
                .andExpect(status().isOk());
        precheck("{\"reply_id\":\"" + aux2 + "\",\"session_id\":null,"
                + "\"space_id\":\"spc000000041\",\"model_id\":\"" + MODEL + "\","
                + "\"round_kind\":\"auxiliary\"}")
                .andExpect(status().isOk());
        // 个人默认并发 2：与聊天轮共用同一计数
        precheck("{\"reply_id\":\"reply-chat-third\",\"session_id\":\"sess-chat-third\","
                + "\"space_id\":\"spc000000041\",\"model_id\":\"" + MODEL + "\"}")
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("BILLING_CONCURRENCY_LIMIT"));
        // 辅助轮无 HITL：不可转 awaiting_permission（版本与执行态不动）
        mvc.perform(post("/api/v1/billing/rounds/" + AUX_ID + "/execution-state")
                        .header("Authorization", ItAccounts.bearer(accessToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"execution_state\":\"awaiting_permission\",\"expected_state_version\":1}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("BILLING_ROUND_INVALID"));
        assertThat(jdbc.queryForObject(
                "SELECT execution_state FROM business_settle_batch WHERE reply_id = ?",
                String.class, AUX_ID)).isEqualTo("running");
        // 显式收口释放名额后可再建辅助轮
        mvc.perform(post("/api/v1/billing/rounds/" + AUX_ID + "/close")
                        .header("Authorization", ItAccounts.bearer(accessToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"finished_reason\":\"completed\",\"stop_reason\":null}"))
                .andExpect(status().isOk());
        precheck("{\"reply_id\":\"aux_bbbbbbbbbbbb\",\"session_id\":null,"
                + "\"space_id\":\"spc000000041\",\"model_id\":\"" + MODEL + "\","
                + "\"round_kind\":\"auxiliary\"}")
                .andExpect(status().isOk());
    }

    @Test
    void 辅助轮经网关调用归属该轮并按模型价格计费() throws Exception {
        precheck("{\"reply_id\":\"" + AUX_ID + "\",\"session_id\":null,"
                + "\"space_id\":\"spc000000041\",\"model_id\":\"" + MODEL + "\","
                + "\"round_kind\":\"auxiliary\"}")
                .andExpect(status().isOk());
        MvcResult result = mvc.perform(post(CHAT_URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", AUX_ID)
                        .header("X-UWork-Request-Id", "req-aux-1")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"" + MODEL + "\",\"messages\":[{\"role\":\"user\","
                                + "\"content\":\"hi\"}]}"))
                .andReturn();
        if (result.getRequest().isAsyncStarted()) {
            result = mvc.perform(asyncDispatch(result)).andReturn();
        }
        assertThat(result.getResponse().getStatus()).isEqualTo(200);
        var usage = jdbc.queryForMap(
                "SELECT reply_id, source, `precision`, charged_credits FROM business_usage_record"
                        + " WHERE request_id = 'req-aux-1'");
        assertThat(usage.get("reply_id")).isEqualTo(AUX_ID);
        assertThat(usage.get("source")).isEqualTo("model_call");
        assertThat(usage.get("precision")).isEqualTo("measured");
        // 10 输入×1700/1e6＋5 输出×5100/1e6＝0.0425，低于最低计费 0.1 → 实扣 0.1
        assertThat((BigDecimal) usage.get("charged_credits")).isEqualByComparingTo("0.1");
        assertThat(jdbc.queryForObject(
                "SELECT accrued_credits FROM business_settle_batch WHERE reply_id = ?",
                BigDecimal.class, AUX_ID)).isEqualByComparingTo("0.1");
        mvc.perform(post("/api/v1/billing/rounds/" + AUX_ID + "/close")
                        .header("Authorization", ItAccounts.bearer(accessToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"finished_reason\":\"completed\",\"stop_reason\":null}"))
                .andExpect(status().isOk());
        recovery.recoverPending();
        assertThat(jdbc.queryForObject(
                "SELECT status FROM business_settle_batch WHERE reply_id = ?", String.class, AUX_ID))
                .isEqualTo("closed");
    }

    private org.springframework.test.web.servlet.ResultActions precheck(String body) throws Exception {
        return mvc.perform(post("/api/v1/billing/rounds")
                .header("Authorization", ItAccounts.bearer(accessToken))
                .contentType(MediaType.APPLICATION_JSON)
                .content(body));
    }
}
