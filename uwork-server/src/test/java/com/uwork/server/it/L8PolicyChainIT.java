package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.hutool.crypto.digest.DigestUtil;
import com.uwork.server.it.support.FakeUpstreamServer;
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
    @Autowired com.uwork.server.mail.DevLogMailSender mailBox;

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
        jdbc.update("DELETE FROM business_plan_version_limit");
        jdbc.update("DELETE FROM business_subscription");
        jdbc.update("DELETE FROM business_plan_version");
        jdbc.update("DELETE FROM business_plan");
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
        seedPrice("model-a");
        seedPrice("model-b");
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
        seedPolicyWhitelist("[\"model-a\"]");
        // 白名单内：预检＋网关调用成功（上游命中）
        precheck("reply-l8a", "model-a").andExpect(status().isOk());
        int rulesVersion = jdbc.queryForObject(
                "SELECT rules_version FROM business_settle_batch WHERE reply_id = 'reply-l8a'",
                Integer.class);
        call("reply-l8a", "req-l8-a1", "model-a");
        assertThat(upstream.requestCount()).isEqualTo(1);
        // 预检层：白名单外 model-b → 400（预检拒绝）
        precheck("reply-l8b", "model-b").andExpect(status().isBadRequest());
        // 网关层：白名单外 model-b 直调网关 → 403（三层拒绝第①层，US-ENT-09）
        MvcResult denied = gatewayRaw("reply-l8a", "req-l8-b1", "model-b");
        assertThat(denied.getResponse().getStatus()).isEqualTo(403);
        assertThat(denied.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .contains("组织白名单");
        assertThat(upstream.requestCount()).isEqualTo(1); // 拒绝不达上游
        // 在途轮快照不热更：策略改为 [model-b] 后，旧轮 rules_version 不变
        jdbc.update(
                "UPDATE business_organization_policy SET allowed_model_ids = '[\"model-b\"]'"
                        + " WHERE organization_id = ?",
                ORG_ID);
        assertThat(jdbc.queryForObject(
                        "SELECT rules_version FROM business_settle_batch WHERE reply_id ="
                                + " 'reply-l8a'",
                        Integer.class))
                .isEqualTo(rulesVersion);
        // 新预检 model-a → 400（下一轮按新策略）；旧轮新调用 model-a → 网关 403（逐调用复验撤权）
        precheck("reply-l8c", "model-a").andExpect(status().isBadRequest());
        MvcResult revoked = gatewayRaw("reply-l8a", "req-l8-a2", "model-a");
        assertThat(revoked.getResponse().getStatus()).isEqualTo(403);
        // 余额/额度耗尽仍立即停新调用（并发空位仍在）：额度清零 → 网关 402 QUOTA_EXCEEDED
        // 额度耗尽＝余量清零（quota=used，避免 CHECK used≤quota 越界）
        jdbc.update(
                "UPDATE business_organization_member_quota SET quota_credits = used_credits"
                        + " WHERE id = 'mqt00000l81'");
        precheck("reply-l8d", "model-b").andExpect(status().isOk());
        MvcResult exhausted = gatewayRaw("reply-l8d", "req-l8-b2", "model-b");
        assertThat(exhausted.getResponse().getStatus()).isEqualTo(402);
        assertThat(exhausted.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .contains("BILLING_QUOTA_EXCEEDED");
    }

    // ===== 策略-3：逐层收紧——更严格者胜（套餐限额 < 席位；策略仅可再收窄；额度无放宽例外）=====

    @Test
    void 逐层收紧更严格者胜_套餐限额小于席位_策略再收窄_额度硬边界() throws Exception {
        // 席位 3；套餐限额 max_concurrent_runs=1 → 有效 1（套餐层比席位更严）
        seedPlanConcurrencyLimit("1");
        precheck("reply-l8e", "model-a").andExpect(status().isOk());
        MvcResult second = precheckRaw("reply-l8f", "model-a");
        assertThat(second.getResponse().getStatus()).isEqualTo(429);
        assertThat(second.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .contains("\"limit\":1");
        // 组织策略配 3（>套餐）→ 仍有效 1（更严格者胜，策略只能收窄不能放宽）
        jdbc.update(
                "INSERT INTO business_organization_policy (organization_id, max_concurrent_runs)"
                        + " VALUES (?, 3)",
                ORG_ID);
        MvcResult third = precheckRaw("reply-l8g", "model-a");
        assertThat(third.getResponse().getStatus()).isEqualTo(429);
        assertThat(third.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .contains("\"limit\":1");
        // 成员额度无放宽例外：额度清零后在途轮新调用即拒（网关 402，无放宽例外）
        jdbc.update(
                "UPDATE business_organization_member_quota SET quota_credits = used_credits"
                        + " WHERE id = 'mqt00000l81'");
        MvcResult quotaDenied = gatewayRaw("reply-l8e", "req-l8-i1", "model-a");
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

    private void seedPlanConcurrencyLimit(String value) {
        jdbc.update(
                "INSERT INTO business_plan_version_limit (id, plan_version_id, limit_key,"
                        + " limit_value) SELECT 'pll00000l81', plan_version_id,"
                        + " 'max_concurrent_runs', ? FROM business_subscription WHERE owner_type ="
                        + " 'organization' AND owner_id = ? AND status IN ('active','past_due')",
                java.math.BigDecimal.valueOf(Long.parseLong(value)),
                ORG_ID);
    }

    private org.springframework.test.web.servlet.ResultActions precheck(
            String replyId, String modelId) throws Exception {
        return mvc.perform(post("/api/v1/billing/rounds")
                .header("Authorization", "Bearer " + memberToken)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"reply_id\":\"" + replyId + "\",\"space_id\":\"" + SPACE_ID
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
                        .content("{\"name\":\"l8-primary\",\"provider\":\"deepseek\",\"base_url\":\""
                                + upstream.baseUrl() + "\",\"api_key\":\"sk-upstream-it\","
                                + "\"param_mapping\":{\"passthrough_fields\":[\"model\",\"messages\","
                                + "\"stream\",\"enable_thinking\",\"thinking_budget\","
                                + "\"reasoning_effort\"]},"
                                + "\"model_catalog\":[{\"model_id\":\"model-a\","
                                + "\"upstream_model_id\":\"model-a-upstream\"},"
                                + "{\"model_id\":\"model-b\","
                                + "\"upstream_model_id\":\"model-b-upstream\"}]}"))
                .andExpect(status().isOk());
    }

    private void seedPrice(String modelId) {
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok,"
                        + " min_charge_credits, effective_from) VALUES (?, ?, 'deepseek', 0, 1, '1.7',"
                        + " '5.1', '0.17', '2.0', 0.1, '2026-01-01 00:00:00')",
                "prcl8" + modelId,
                modelId);
        jdbc.update(
                "INSERT INTO business_provider_price (id, provider, model_id, currency,"
                        + " input_per_mtok, output_per_mtok, cache_read_per_mtok,"
                        + " cache_write_per_mtok, effective_from) VALUES (?, 'deepseek', ?, 'USD',"
                        + " 0.27, 1.1, 0.027, 0.27, '2026-01-01 00:00:00')",
                "ppl8" + modelId,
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
