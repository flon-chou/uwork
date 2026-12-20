package com.uwork.server.it;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import com.uwork.server.common.ShortId;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.hutool.crypto.digest.DigestUtil;
import com.uwork.server.it.support.FakeUpstreamServer;
import com.uwork.server.it.support.GatewayProvision;
import java.nio.charset.StandardCharsets;
import java.security.KeyPairGenerator;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.Base64;
import java.util.List;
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
 * L8 策略链（计划 T06：策略-2 三层拒绝网关/预检两组＋在途快照＋耗尽立即停；策略-3 更严格者胜）。
 * 策略行经 SQL 直播种（链路红验独立于配置端点；配置面在 PolicyIT 覆盖）。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class L8PolicyChainIT extends ItBase {

    private static final String URL = "/api/v1/model-gateway/v1/chat/completions";
    private static final String ORG_ID = "org00000t13";
    private static final String SPACE_ID = "spc00000t13";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;

    private FakeUpstreamServer upstream;
    private String memberToken;
    private String memberId;
    private String gatewayToken;
    private String operatorToken;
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
        jdbc.update("DELETE FROM business_model_channel");
        jdbc.update("DELETE FROM business_model_price");
        jdbc.update("DELETE FROM business_provider_price");
        upstream = FakeUpstreamServer.start();
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "p4-l8-op@example.com");
        seedPrice("deepseek/deepseek-chat-upstream");
        seedPrice("deepseek/deepseek-reasoner-upstream");
        ItAccounts.seedOrganization(mvc, mailBox, jdbc, ORG_ID, "p4-l8-owner@example.com", 3);
        memberToken = ItAccounts.seedOrgMember(mvc, mailBox, jdbc, ORG_ID, "p4-l8-member@example.com", "member");
        memberId = accountId("p4-l8-member@example.com");
        period = DateTimeFormatter.ofPattern("yyyy-MM").format(Instant.now().atZone(ZoneOffset.UTC));
        jdbc.update(
                "INSERT INTO business_organization_space (id, organization_id, name, created_by)"
                        + " VALUES (?, ?, '团队空间', (SELECT owner_account_id FROM"
                        + " business_organization WHERE id = ?))",
                SPACE_ID,
                ORG_ID,
                ORG_ID);
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount,"
                        + " remaining, rate_snapshot) VALUES ('lot00000l81', 'organization', ?,"
                        + " 'purchase', 10000, 10000, '{}')",
                ORG_ID);
        jdbc.update(
                "INSERT INTO business_organization_member_quota (id, organization_id, account_id,"
                        + " period, quota_credits) VALUES ('mqt00000l81', ?, ?, ?, 10000)",
                ORG_ID,
                memberId,
                period);
        registerDeviceAndIssueToken();
        seedChannel();
        GatewayProvision.seedOverlay(jdbc, "deepseek/deepseek-chat-upstream");
        GatewayProvision.seedOverlay(jdbc, "deepseek/deepseek-reasoner-upstream");
    }

    @AfterEach
    void teardown() {
        if (upstream != null) {
            upstream.stop();
        }
    }

    // ===== 策略-2：白名单外模型——网关 403＋预检拒；在途快照不热更；耗尽立即停 =====

    @Test
    void 白名单外模型网关403预检拒_在途快照不热更_额度耗尽立即停() throws Exception {
        seedPolicyWhitelist("[\"deepseek/deepseek-chat-upstream\"]");
        // 白名单内：预检＋网关调用成功（上游命中）
        precheck("reply-l8a", "deepseek/deepseek-chat-upstream").andExpect(status().isOk());
        int rulesVersion = jdbc.queryForObject(
                "SELECT rules_version FROM business_settle_batch WHERE reply_id = 'reply-l8a'",
                Integer.class);
        call("reply-l8a", "req-l8-a1", "deepseek/deepseek-chat-upstream");
        assertThat(upstream.requestCount()).isEqualTo(1);
        // 预检层：白名单外 deepseek/deepseek-reasoner-upstream → 400（预检拒绝）
        precheck("reply-l8b", "deepseek/deepseek-reasoner-upstream").andExpect(status().isBadRequest());
        // 网关层：白名单外 deepseek/deepseek-reasoner-upstream 直调网关 → 403（三层拒绝第①层，US-ENT-09）
        MvcResult denied = gatewayRaw("reply-l8a", "req-l8-b1", "deepseek/deepseek-reasoner-upstream");
        assertThat(denied.getResponse().getStatus()).isEqualTo(403);
        assertThat(denied.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .contains("组织白名单");
        assertThat(upstream.requestCount()).isEqualTo(1); // 拒绝不达上游
        // 在途轮快照不热更：策略改为 [deepseek/deepseek-reasoner-upstream] 后，旧轮 rules_version 不变
        jdbc.update(
                "UPDATE business_organization_policy SET allowed_model_ids = '[\"deepseek/deepseek-reasoner-upstream\"]'"
                        + " WHERE organization_id = ?",
                ORG_ID);
        assertThat(jdbc.queryForObject(
                        "SELECT rules_version FROM business_settle_batch WHERE reply_id ="
                                + " 'reply-l8a'",
                        Integer.class))
                .isEqualTo(rulesVersion);
        // 新预检 deepseek/deepseek-chat-upstream → 400（下一轮按新策略）；旧轮新调用 deepseek/deepseek-chat-upstream → 网关 403（逐调用复验撤权）
        precheck("reply-l8c", "deepseek/deepseek-chat-upstream").andExpect(status().isBadRequest());
        MvcResult revoked = gatewayRaw("reply-l8a", "req-l8-a2", "deepseek/deepseek-chat-upstream");
        assertThat(revoked.getResponse().getStatus()).isEqualTo(403);
        // 余额/额度耗尽仍立即停新调用（并发空位仍在）：额度清零 → 网关 402 QUOTA_EXCEEDED
        // 额度耗尽＝余量清零（quota=used，避免 CHECK used≤quota 越界）
        jdbc.update(
                "UPDATE business_organization_member_quota SET quota_credits = used_credits"
                        + " WHERE id = 'mqt00000l81'");
        precheck("reply-l8d", "deepseek/deepseek-reasoner-upstream").andExpect(status().isOk());
        MvcResult exhausted = gatewayRaw("reply-l8d", "req-l8-b2", "deepseek/deepseek-reasoner-upstream");
        assertThat(exhausted.getResponse().getStatus()).isEqualTo(402);
        assertThat(exhausted.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .contains("BILLING_QUOTA_EXCEEDED");
    }

    // ===== 策略-3：组织策略在快照席位基础上只可收窄 =====

    @Test
    void 组织策略只可收窄快照席位_额度硬边界() throws Exception {
        jdbc.update(
                "INSERT INTO business_organization_policy (organization_id, max_concurrent_runs)"
                        + " VALUES (?, 1)",
                ORG_ID);
        precheck("reply-l8e", "deepseek/deepseek-chat-upstream").andExpect(status().isOk());
        MvcResult second = precheckRaw("reply-l8f", "deepseek/deepseek-chat-upstream");
        assertThat(second.getResponse().getStatus()).isEqualTo(429);
        assertThat(second.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .contains("\"limit\":1");
        jdbc.update(
                "UPDATE business_organization_policy SET max_concurrent_runs = 3"
                        + " WHERE organization_id = ?",
                ORG_ID);
        MvcResult third = precheckRaw("reply-l8g", "deepseek/deepseek-chat-upstream");
        assertThat(third.getResponse().getStatus()).isEqualTo(200);
        jdbc.update("UPDATE business_organization_policy SET max_concurrent_runs = 1"
                + " WHERE organization_id = ?", ORG_ID);
        MvcResult narrowed = precheckRaw("reply-l8h", "deepseek/deepseek-chat-upstream");
        assertThat(narrowed.getResponse().getStatus()).isEqualTo(429);
        assertThat(narrowed.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .contains("\"limit\":1");
        jdbc.update(
                "UPDATE business_organization_member_quota SET quota_credits = used_credits"
                        + " WHERE id = 'mqt00000l81'");
        MvcResult quotaDenied = gatewayRaw("reply-l8e", "req-l8-i1", "deepseek/deepseek-chat-upstream");
        assertThat(quotaDenied.getResponse().getStatus()).isEqualTo(402);
    }

    // ===== 装配助手（形制沿 GatewayProxyIT）=====

    private void seedPolicyWhitelist(String json) {
        jdbc.update(
                "INSERT INTO business_organization_policy (organization_id, allowed_model_ids)"
                        + " VALUES (?, ?)",
                ORG_ID,
                json);
    }

    private org.springframework.test.web.servlet.ResultActions precheck(
            String replyId, String modelId) throws Exception {
        return mvc.perform(post("/api/v1/billing/rounds")
                .header("Authorization", "Bearer " + memberToken)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"reply_id\":\"" + replyId + "\",\"session_id\":\"sess-" + replyId + "\",\"space_id\":\"" + SPACE_ID
                        + "\",\"model_id\":\"" + modelId + "\"}"));
    }

    private MvcResult precheckRaw(String replyId, String modelId) throws Exception {
        return precheck(replyId, modelId).andReturn();
    }

    private void call(String replyId, String requestId, String modelId) throws Exception {
        MvcResult result = gatewayRaw(replyId, requestId, modelId);
        assertThat(result.getResponse().getStatus()).isEqualTo(200);
    }

    private MvcResult gatewayRaw(String replyId, String requestId, String modelId) throws Exception {
        MvcResult result =
                mvc.perform(post(URL)
                                .header("Authorization", "Bearer " + gatewayToken)
                                .header("X-UWork-Reply-Id", replyId)
                                .header("X-UWork-Request-Id", requestId)
                                .contentType(MediaType.APPLICATION_JSON)
                                .content("{\"model\":\"" + modelId
                                        + "\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}"))
                        .andReturn();
        if (result.getRequest().isAsyncStarted()) {
            result = mvc.perform(asyncDispatch(result)).andReturn();
        }
        return result;
    }

    private void registerDeviceAndIssueToken() throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("Ed25519");
        byte[] der = generator.generateKeyPair().getPublic().getEncoded();
        MvcResult deviceResult =
                mvc.perform(post("/api/v1/devices")
                                .header("Authorization", "Bearer " + memberToken)
                                .contentType(MediaType.APPLICATION_JSON)
                                .content("{\"name\":\"l8-dev\",\"platform\":\"darwin\","
                                        + "\"public_key\":\"" + Base64.getEncoder().encodeToString(der)
                                        + "\",\"public_key_fingerprint\":\""
                                        + DigestUtil.sha256Hex(der) + "\"}"))
                        .andExpect(status().isOk())
                        .andReturn();
        String deviceId = com.jayway.jsonpath.JsonPath.read(
                deviceResult.getResponse().getContentAsString(), "$.device_id");
        MvcResult tokenResult =
                mvc.perform(post("/api/v1/gateway-tokens")
                                .header("Authorization", "Bearer " + memberToken)
                                .contentType(MediaType.APPLICATION_JSON)
                                .content("{\"device_id\":\"" + deviceId + "\"}"))
                        .andExpect(status().isOk())
                        .andReturn();
        gatewayToken = com.jayway.jsonpath.JsonPath.read(
                tokenResult.getResponse().getContentAsString(), "$.token");
    }

    private void seedChannel() throws Exception {
        mvc.perform(post("/api/v1/admin/channels")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"l8-primary\",\"provider\":\"deepseek\","
                                + "\"custom_base_url\":\"" + upstream.baseUrl() + "\","
                                + "\"custom_protocol\":\"openai\",\"api_key\":\"sk-upstream-it\"}"))
                .andExpect(status().isOk())
                .andReturn();
        String channelId = jdbc.queryForObject("SELECT id FROM business_model_channel", String.class);
        jdbc.update(
                "UPDATE business_model_channel SET model_catalog = ? WHERE id = ?",
                "[{\"model_id\":\"deepseek/deepseek-chat-upstream\",\"upstream_model_id\":\"deepseek-chat-upstream\"},"
                        + "{\"model_id\":\"deepseek/deepseek-reasoner-upstream\",\"upstream_model_id\":\"deepseek-reasoner-upstream\"}]",
                channelId);
    }

    private void seedPrice(String modelId) {
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok,"
                        + " min_charge_credits, effective_from) VALUES (?, ?, 'deepseek', 0, 1, '1.7',"
                        + " '5.1', '0.17', '2.0', 0.1, '2026-01-01 00:00:00')",
                ShortId.next(),
                modelId);
        jdbc.update(
                "INSERT INTO business_provider_price (id, provider, model_id, currency,"
                        + " input_per_mtok, output_per_mtok, cache_read_per_mtok,"
                        + " cache_write_per_mtok, effective_from) VALUES (?, 'deepseek', ?, 'USD',"
                        + " 0.27, 1.1, 0.027, 0.27, '2026-01-01 00:00:00')",
                ShortId.next(),
                modelId);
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
}
