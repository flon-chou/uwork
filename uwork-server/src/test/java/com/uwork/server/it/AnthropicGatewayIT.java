package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.it.support.FakeUpstreamServer;
import com.uwork.server.it.support.GatewayProvision;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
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

/**
 * 网关 Anthropic 出口（§6.9 2026-11-22 登记：/api/v1/model-gateway/anthropic/v1/messages，
 * x-api-key 鉴权；2026-11-22 用户裁定网关兼容 Anthropic 协议）。
 * 判据：官方 Anthropic 形态经网关转发（thinking 白名单透传＋上游模型名替换＋x-api-key/anthropic-version）、
 * 用量帧归并（message_start 持 input、message_delta 持 output→计量域 OpenAI 形态）进结算、
 * 白名单外字段与协议不匹配显式拒绝。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class AnthropicGatewayIT extends ItBase {

    private static final String URL = "/api/v1/model-gateway/anthropic/v1/messages";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.mail.DevLogMailSender mailBox;
    String operatorToken;

    private FakeUpstreamServer upstream;
    private String accessToken;
    private String gatewayToken;
    private String accountId;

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
        jdbc.update("DELETE FROM business_billing_subject");
        jdbc.update("DELETE FROM business_model_channel");
        jdbc.update("DELETE FROM business_model_price");
        jdbc.update("DELETE FROM business_plan_version_limit");
        jdbc.update("DELETE FROM business_subscription");
        jdbc.update("DELETE FROM business_plan_version");
        jdbc.update("DELETE FROM business_organization_member_quota");
        jdbc.update("DELETE FROM business_membership");
        jdbc.update("DELETE FROM business_organization_space");
        jdbc.update("DELETE FROM business_organization");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        upstream = FakeUpstreamServer.start();
        var provisioned = GatewayProvision.registerLoginDeviceToken(mvc, jdbc, mailBox, "ant-user@example.com");
        accessToken = provisioned.accessToken();
        gatewayToken = provisioned.gatewayToken();
        accountId = jdbc.queryForObject("SELECT id FROM business_account", String.class);
        GatewayProvision.seedPrice(jdbc, 0.1);
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "ant-operator@example.com");
        // Anthropic 协议渠道：param_mapping.protocol=anthropic（§6.9）；provider 仅关联
        // 供应商成本价（T05 准入），与 seedPrice 的 deepseek 行对齐；上游模型名替换 model-a→model-a-upstream
        mvc.perform(post("/api/v1/admin/channels")
                        .header("Authorization", "Bearer " + operatorToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"ant-primary\",\"provider\":\"deepseek\",\"base_url\":\""
                                + upstream.anthropicBaseUrl() + "\",\"api_key\":\"sk-z\","
                                + "\"retry_policy\":{\"max_retries\":0},"
                                + "\"param_mapping\":{\"protocol\":\"anthropic\",\"passthrough_fields\":"
                                + "[\"model\",\"messages\",\"system\",\"max_tokens\",\"stream\","
                                + "\"thinking\",\"temperature\",\"top_p\"]},"
                                + "\"model_catalog\":[{\"model_id\":\"model-a\","
                                + "\"upstream_model_id\":\"model-a-upstream\"}]}"))
                .andExpect(status().isOk());
    }

    @AfterEach
    void teardown() {
        if (upstream != null) {
            upstream.stop();
        }
    }

    /** 主链：官方 Anthropic 形态流式经网关转发，thinking 透传＋用量帧归并（input/output 分帧）落结算。 */
    @Test
    void anthropic流式经网关转发思考透传并归并用量结算() throws Exception {
        upstream.setSseScript(List.of(
                "event: message_start\n"
                        + "data: {\"type\":\"message_start\",\"message\":{\"id\":\"msg_1\",\"usage\":"
                        + "{\"input_tokens\":25,\"output_tokens\":1,\"cache_read_input_tokens\":4,"
                        + "\"cache_creation_input_tokens\":2}}}\n\n",
                "event: content_block_start\n"
                        + "data: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":"
                        + "{\"type\":\"text\",\"text\":\"\"}}\n\n",
                "event: content_block_delta\n"
                        + "data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":"
                        + "{\"type\":\"text_delta\",\"text\":\"好\"}}\n\n",
                "event: message_delta\n"
                        + "data: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},"
                        + "\"usage\":{\"output_tokens\":15}}\n\n",
                "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"));
        GatewayProvision.seedLot(jdbc, "lot0000ant01", "account", accountId, "50", false);
        GatewayProvision.precheck(mvc, accessToken, "reply-ant-1", "spc000000010");

        MvcResult result = mvc.perform(post(URL)
                        .header("x-api-key", gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-ant-1")
                        .header("X-UWork-Request-Id", "req-ant-1")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"model-a\",\"messages\":[{\"role\":\"user\","
                                + "\"content\":\"hi\"}],\"max_tokens\":100,\"stream\":true,"
                                + "\"thinking\":{\"type\":\"enabled\",\"budget_tokens\":2048}}"))
                .andReturn();
        assertThat(result.getResponse().getStatus()).isEqualTo(200);
        if (result.getRequest().isAsyncStarted()) {
            mvc.perform(asyncDispatch(result)).andExpect(status().isOk());
        }

        // 上游收到：Anthropic 路径＋thinking 白名单透传＋模型名替换＋x-api-key/anthropic-version 头
        FakeUpstreamServer.Captured sent = upstream.lastRequest();
        assertThat(sent.path()).isEqualTo("/v1/messages");
        assertThat(sent.body()).contains("\"model\":\"model-a-upstream\"");
        assertThat(sent.body()).contains("\"thinking\":{\"type\":\"enabled\",\"budget_tokens\":2048}");
        assertThat(headerValue(sent.headers(), "x-api-key")).isEqualTo("sk-z");
        assertThat(headerValue(sent.headers(), "anthropic-version")).isEqualTo("2023-06-01");

        // 用量帧归并：message_start 持 input（含缓存读/写）＋message_delta 持 output → measured 结算
        var row = jdbc.queryForMap(
                "SELECT status, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,"
                        + " usage_precision FROM business_gateway_call_record WHERE request_id = 'req-ant-1'");
        assertThat(row.get("status")).isEqualTo("ended");
        assertThat(((Number) row.get("input_tokens")).longValue()).isEqualTo(25L);
        assertThat(((Number) row.get("output_tokens")).longValue()).isEqualTo(15L);
        assertThat(((Number) row.get("cache_read_tokens")).longValue()).isEqualTo(4L);
        assertThat(((Number) row.get("cache_write_tokens")).longValue()).isEqualTo(2L);
        assertThat(row.get("usage_precision")).isEqualTo("measured");
    }

    /** 头取值（仿真上游 Headers 键名大小写不保证与发送侧一致，按名忽略大小写取首值）。 */
    private static String headerValue(java.util.Map<String, java.util.List<String>> headers, String name) {
        for (var entry : headers.entrySet()) {
            if (entry.getKey().equalsIgnoreCase(name) && !entry.getValue().isEmpty()) {
                return entry.getValue().get(0);
            }
        }
        return null;
    }

    /** 白名单外字段显式拒绝（§6.5.3-③ 语义两口一致）：stream_options 非 Anthropic 字段面。
     * 本例经 Authorization Bearer 头（钉版 anthropic SDK api_key 实发形态）——兼证双头鉴权可达。 */
    @Test
    void anthropic入口白名单外字段显式拒绝() throws Exception {
        // 拒绝发生在解码阶段（先于准入），无需开轮
        MvcResult rejected = mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-ant-2")
                        .header("X-UWork-Request-Id", "req-ant-2")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"model-a\",\"messages\":[{\"role\":\"user\","
                                + "\"content\":\"hi\"}],\"max_tokens\":10,"
                                + "\"stream_options\":{\"include_usage\":true}}"))
                .andReturn();
        assertThat(rejected.getResponse().getStatus()).isEqualTo(400);
        assertThat(rejected.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .contains("GATEWAY_PARAM_REJECTED");
        assertThat(upstream.requestCount()).isZero();
    }

    /** 两鉴权头全缺＝401（Anthropic 出口双头：x-api-key 优先，回落 Authorization Bearer）。 */
    @Test
    void anthropic入口缺令牌拒绝() throws Exception {
        MvcResult noKey = mvc.perform(post(URL)
                        .header("X-UWork-Reply-Id", "reply-ant-3")
                        .header("X-UWork-Request-Id", "req-ant-3")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"model-a\",\"messages\":[{\"role\":\"user\","
                                + "\"content\":\"hi\"}],\"max_tokens\":10}"))
                .andReturn();
        assertThat(noKey.getResponse().getStatus()).isEqualTo(401);
        assertThat(noKey.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .contains("GATEWAY_TOKEN_INVALID");
    }

    /** 非流式：完整 Anthropic message JSON（stream 缺省）——顶层 usage 吸收归一并结算。 */
    @Test
    void anthropic非流式完整响应吸收顶层usage结算() throws Exception {
        upstream.setJsonBody("{\"id\":\"msg_2\",\"type\":\"message\",\"role\":\"assistant\","
                + "\"content\":[{\"type\":\"text\",\"text\":\"好\"}],\"model\":\"model-a-upstream\","
                + "\"stop_reason\":\"end_turn\",\"usage\":{\"input_tokens\":30,\"output_tokens\":18,"
                + "\"cache_read_input_tokens\":5,\"cache_creation_input_tokens\":3}}");
        GatewayProvision.seedLot(jdbc, "lot0000ant04", "account", accountId, "50", false);
        GatewayProvision.precheck(mvc, accessToken, "reply-ant-5", "spc000000010");
        MvcResult result = mvc.perform(post(URL)
                        .header("x-api-key", gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-ant-5")
                        .header("X-UWork-Request-Id", "req-ant-5")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"model-a\",\"messages\":[{\"role\":\"user\","
                                + "\"content\":\"hi\"}],\"max_tokens\":100}"))
                .andReturn();
        assertThat(result.getResponse().getStatus()).isEqualTo(200);
        if (result.getRequest().isAsyncStarted()) {
            mvc.perform(asyncDispatch(result)).andExpect(status().isOk());
        }
        var row = jdbc.queryForMap(
                "SELECT status, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,"
                        + " usage_precision FROM business_gateway_call_record WHERE request_id = 'req-ant-5'");
        assertThat(row.get("status")).isEqualTo("ended");
        assertThat(((Number) row.get("input_tokens")).longValue()).isEqualTo(30L);
        assertThat(((Number) row.get("output_tokens")).longValue()).isEqualTo(18L);
        assertThat(((Number) row.get("cache_read_tokens")).longValue()).isEqualTo(5L);
        assertThat(((Number) row.get("cache_write_tokens")).longValue()).isEqualTo(3L);
        assertThat(row.get("usage_precision")).isEqualTo("measured");
    }

    /** 畸形流（缺 message_start，仅 message_delta 持 output）：input 事实缺失＝整行 unknown，
     * 不把缺 input 记 0 冒充实测（§5.5.2-3「usage 缺失＝unknown 不当 0」）。 */
    @Test
    void anthropic畸形流缺input事实按unknown记账不当零() throws Exception {
        upstream.setSseScript(List.of(
                "event: message_delta\n"
                        + "data: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},"
                        + "\"usage\":{\"output_tokens\":15}}\n\n",
                "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"));
        GatewayProvision.seedLot(jdbc, "lot0000ant05", "account", accountId, "50", false);
        GatewayProvision.precheck(mvc, accessToken, "reply-ant-6", "spc000000010");
        MvcResult result = mvc.perform(post(URL)
                        .header("x-api-key", gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-ant-6")
                        .header("X-UWork-Request-Id", "req-ant-6")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"model-a\",\"messages\":[{\"role\":\"user\","
                                + "\"content\":\"hi\"}],\"max_tokens\":100,\"stream\":true}"))
                .andReturn();
        assertThat(result.getResponse().getStatus()).isEqualTo(200);
        if (result.getRequest().isAsyncStarted()) {
            mvc.perform(asyncDispatch(result)).andExpect(status().isOk());
        }
        var row = jdbc.queryForMap(
                "SELECT status, input_tokens, output_tokens, usage_precision"
                        + " FROM business_gateway_call_record WHERE request_id = 'req-ant-6'");
        assertThat(row.get("status")).isEqualTo("ended");
        assertThat(row.get("usage_precision")).isEqualTo("unknown");
        assertThat(row.get("input_tokens")).isNull(); // 缺事实＝NULL，不落 0
        assertThat(row.get("output_tokens")).isNull();
    }

    /** 协议路由边界：Anthropic 入口命中缺省 openai 协议渠道＝显式拒绝，不静默错协议转发。 */
    @Test
    void anthropic入口命中openai渠道显式拒绝() throws Exception {
        jdbc.update("DELETE FROM business_model_channel");
        GatewayProvision.seedChannel(mvc, operatorToken, upstream.baseUrl()); // 缺省 openai 协议
        // 拒绝发生在干跑校验阶段（先于准入），无需开轮
        MvcResult mismatch = mvc.perform(post(URL)
                        .header("x-api-key", gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-ant-4")
                        .header("X-UWork-Request-Id", "req-ant-4")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"model-a\",\"messages\":[{\"role\":\"user\","
                                + "\"content\":\"hi\"}],\"max_tokens\":10}"))
                .andReturn();
        assertThat(mismatch.getResponse().getStatus()).isEqualTo(400);
        assertThat(mismatch.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .contains("GATEWAY_PARAM_REJECTED");
        assertThat(upstream.requestCount()).isZero();
    }
}
