package com.uwork.server.it;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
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
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;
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
        com.uwork.server.it.support.PriceSeed.clear(jdbc);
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
        jdbc.update("UPDATE business_provider_price_version SET thinking_output_price = 10"
                + " WHERE model_id = 'deepseek/deepseek-chat-upstream' AND rate_version = 1");
        jdbc.update("UPDATE business_model_price_version SET thinking_output_credits_per_mtok = 10000"
                + " WHERE model_id = 'deepseek/deepseek-chat-upstream' AND rate_version = 1");
        operatorToken = GatewayProvision.bootstrapOperator(mvc, jdbc);
        GatewayProvision.seedChannel(mvc, jdbc, operatorToken, upstream.anthropicBaseUrl(), "anthropic");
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
                        + "{\"type\":\"thinking\",\"thinking\":\"\"}}\n\n",
                "event: content_block_delta\n"
                        + "data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":"
                        + "{\"type\":\"thinking_delta\",\"thinking\":\"推理\"}}\n\n",
                "event: content_block_start\n"
                        + "data: {\"type\":\"content_block_start\",\"index\":1,\"content_block\":"
                        + "{\"type\":\"text\",\"text\":\"\"}}\n\n",
                "event: content_block_delta\n"
                        + "data: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":"
                        + "{\"type\":\"text_delta\",\"text\":\"好\"}}\n\n",
                "event: message_delta\n"
                        + "data: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},"
                        + "\"usage\":{\"output_tokens\":15}}\n\n",
                "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"));
        GatewayProvision.seedLot(jdbc, "lot0000ant01", "account", accountId, "50", false);
        GatewayProvision.precheck(mvc, accessToken, "reply-ant-1", "sess-reply-ant-1", "spc000000010");

        MvcResult result = mvc.perform(post(URL)
                        .header("x-api-key", gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-ant-1")
                        .header("X-UWork-Request-Id", "req-ant-1")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"deepseek/deepseek-chat-upstream\",\"messages\":[{\"role\":\"user\","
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
        assertThat(sent.body()).contains("\"model\":\"deepseek-chat-upstream\"");
        assertThat(sent.body()).contains("\"thinking\":{\"type\":\"enabled\",\"budget_tokens\":2048}");
        assertThat(headerValue(sent.headers(), "x-api-key")).isEqualTo("sk-z");
        assertThat(headerValue(sent.headers(), "anthropic-version")).isEqualTo("2023-06-01");

        // 用量帧归并：message_start 持 input（不含缓存读/写）＋message_delta 持 output → measured 结算
        var row = jdbc.queryForMap(
                "SELECT status, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,"
                        + " reasoning_tokens, usage_precision FROM business_gateway_call_record"
                        + " WHERE request_id = 'req-ant-1'");
        assertThat(row.get("status")).isEqualTo("ended");
        assertThat(((Number) row.get("input_tokens")).longValue()).isEqualTo(25L);
        assertThat(((Number) row.get("output_tokens")).longValue()).isEqualTo(15L);
        assertThat(((Number) row.get("cache_read_tokens")).longValue()).isEqualTo(4L);
        assertThat(((Number) row.get("cache_write_tokens")).longValue()).isEqualTo(2L);
        assertThat(row.get("usage_precision")).isEqualTo("measured");
        // 思考块：流式 content_block_start type=thinking 持久化判定标记
        assertThat(((Number) row.get("reasoning_tokens")).longValue()).isGreaterThan(0L);
        // Anthropic 缓存口径：input_tokens 不含缓存读/写，不重复扣减；
        // 思考模式输出价（原价 10 × 兑换比例 1000 × 系数 1 → 平台价 10000/百万 token）适用全部输出：
        // 25×1700/1e6 + 15×10000/1e6 + 4×170/1e6 + 2×2000/1e6 = 0.19718
        var usage = jdbc.queryForMap(
                "SELECT raw_credits FROM business_usage_record WHERE request_id = 'req-ant-1'");
        assertThat(new java.math.BigDecimal(String.valueOf(usage.get("raw_credits"))))
                .isEqualByComparingTo("0.19718");
    }

    @Test
    void anthropic阶梯输入长度按输入加缓存读加缓存写匹配() throws Exception {
        // 阶梯上限 30：Anthropic input 25 + 缓存读 4 + 缓存写 2 = 31 > 30 → 未命中回落实基础价；
        // 若错误地只按 input=25 匹配会命中 30 档（各维 1.0）而非基础价。
        com.uwork.server.it.support.PriceSeed.seedTier(jdbc, "deepseek/deepseek-chat-upstream", 1, 30,
                "1", "1", "1", "1");
        upstream.setJsonBody("{\"id\":\"msg_3\",\"type\":\"message\",\"role\":\"assistant\","
                + "\"content\":[{\"type\":\"text\",\"text\":\"好\"}],\"model\":\"deepseek-chat-upstream\","
                + "\"stop_reason\":\"end_turn\",\"usage\":{\"input_tokens\":25,\"output_tokens\":15,"
                + "\"cache_read_input_tokens\":4,\"cache_creation_input_tokens\":2}}");
        GatewayProvision.seedLot(jdbc, "lot0000ant06", "account", accountId, "50", false);
        GatewayProvision.precheck(mvc, accessToken, "reply-ant-6", "sess-reply-ant-6", "spc000000010");
        MvcResult result = mvc.perform(post(URL)
                        .header("x-api-key", gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-ant-6")
                        .header("X-UWork-Request-Id", "req-ant-6")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"deepseek/deepseek-chat-upstream\",\"messages\":[{\"role\":\"user\","
                                + "\"content\":\"hi\"}],\"max_tokens\":100}"))
                .andReturn();
        assertThat(result.getResponse().getStatus()).isEqualTo(200);
        if (result.getRequest().isAsyncStarted()) {
            mvc.perform(asyncDispatch(result)).andExpect(status().isOk());
        }
        var usage = jdbc.queryForMap(
                "SELECT raw_credits FROM business_usage_record WHERE request_id = 'req-ant-6'");
        // 基础价：25×1700/1e6 + 15×5100/1e6 + 4×170/1e6 + 2×2000/1e6 = 0.12368
        assertThat(new java.math.BigDecimal(String.valueOf(usage.get("raw_credits"))))
                .isEqualByComparingTo("0.12368");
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
                        .content("{\"model\":\"deepseek/deepseek-chat-upstream\",\"messages\":[{\"role\":\"user\","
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
                        .content("{\"model\":\"deepseek/deepseek-chat-upstream\",\"messages\":[{\"role\":\"user\","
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
                + "\"content\":[{\"type\":\"thinking\",\"thinking\":\"推理\"},"
                + "{\"type\":\"text\",\"text\":\"好\"}],\"model\":\"deepseek-chat-upstream\","
                + "\"stop_reason\":\"end_turn\",\"usage\":{\"input_tokens\":30,\"output_tokens\":18,"
                + "\"cache_read_input_tokens\":5,\"cache_creation_input_tokens\":3}}");
        GatewayProvision.seedLot(jdbc, "lot0000ant04", "account", accountId, "50", false);
        GatewayProvision.precheck(mvc, accessToken, "reply-ant-5", "sess-reply-ant-5", "spc000000010");
        MvcResult result = mvc.perform(post(URL)
                        .header("x-api-key", gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-ant-5")
                        .header("X-UWork-Request-Id", "req-ant-5")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"deepseek/deepseek-chat-upstream\",\"messages\":[{\"role\":\"user\","
                                + "\"content\":\"hi\"}],\"max_tokens\":100}"))
                .andReturn();
        assertThat(result.getResponse().getStatus()).isEqualTo(200);
        if (result.getRequest().isAsyncStarted()) {
            mvc.perform(asyncDispatch(result)).andExpect(status().isOk());
        }
        var row = jdbc.queryForMap(
                "SELECT status, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,"
                        + " reasoning_tokens, usage_precision FROM business_gateway_call_record"
                        + " WHERE request_id = 'req-ant-5'");
        assertThat(row.get("status")).isEqualTo("ended");
        assertThat(((Number) row.get("input_tokens")).longValue()).isEqualTo(30L);
        assertThat(((Number) row.get("output_tokens")).longValue()).isEqualTo(18L);
        assertThat(((Number) row.get("cache_read_tokens")).longValue()).isEqualTo(5L);
        assertThat(((Number) row.get("cache_write_tokens")).longValue()).isEqualTo(3L);
        assertThat(row.get("usage_precision")).isEqualTo("measured");
        // 非流式 content 中 thinking 块同样识别为思考输出（模式价适用全部输出）
        assertThat(((Number) row.get("reasoning_tokens")).longValue()).isGreaterThan(0L);
        // 30×1.7/1000 + 18×10/1000 + 5×0.17/1000 + 3×2.0/1000 = 0.23785
        var usage = jdbc.queryForMap(
                "SELECT raw_credits FROM business_usage_record WHERE request_id = 'req-ant-5'");
        assertThat(new java.math.BigDecimal(String.valueOf(usage.get("raw_credits"))))
                .isEqualByComparingTo("0.23785");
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
        GatewayProvision.precheck(mvc, accessToken, "reply-ant-6", "sess-reply-ant-6", "spc000000010");
        MvcResult result = mvc.perform(post(URL)
                        .header("x-api-key", gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-ant-6")
                        .header("X-UWork-Request-Id", "req-ant-6")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"deepseek/deepseek-chat-upstream\",\"messages\":[{\"role\":\"user\","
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

    /** 协议路由边界：Anthropic 入口没有协议一致候选＝明确无可用渠道。 */
    @Test
    void anthropic入口命中openai渠道返回无可用渠道() throws Exception {
        jdbc.update("DELETE FROM business_model_channel");
        GatewayProvision.seedChannel(mvc, jdbc, operatorToken, upstream.baseUrl()); // 缺省 openai 协议
        // 拒绝发生在干跑校验阶段（先于准入），无需开轮
        MvcResult mismatch = mvc.perform(post(URL)
                        .header("x-api-key", gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-ant-4")
                        .header("X-UWork-Request-Id", "req-ant-4")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"deepseek/deepseek-chat-upstream\",\"messages\":[{\"role\":\"user\","
                                + "\"content\":\"hi\"}],\"max_tokens\":10}"))
                .andReturn();
        assertThat(mismatch.getResponse().getStatus()).isEqualTo(503);
        assertThat(mismatch.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .contains("GATEWAY_CHANNEL_UNAVAILABLE");
        assertThat(upstream.requestCount()).isZero();
    }
}
