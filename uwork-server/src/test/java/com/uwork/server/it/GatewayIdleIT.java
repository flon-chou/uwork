package com.uwork.server.it;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.it.support.FakeUpstreamServer;
import com.uwork.server.it.support.GatewayProvision;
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
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

/** 体流空闲看守：阈值内慢首 token 不被杀，超阈值断流并按中断收尾。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
@TestPropertySource(properties = "uwork.upstream.body-idle-ms=1000")
class GatewayIdleIT extends ItBase {

    private static final String URL = "/api/v1/model-gateway/v1/chat/completions";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;

    private FakeUpstreamServer upstream;
    private String accessToken;
    private String gatewayToken;

    @BeforeEach
    void setup() throws Exception {
        jdbc.update("DELETE FROM business_gateway_call_record");
        jdbc.update("DELETE FROM business_gateway_token");
        jdbc.update("DELETE FROM business_device");
        jdbc.update("DELETE FROM business_account");
        jdbc.update("DELETE FROM business_model_channel");
        com.uwork.server.it.support.PriceSeed.clear(jdbc);
        ItDatabase.clearLedgerEntries(jdbc);
        jdbc.update("DELETE FROM business_credit_lot");
        jdbc.update("DELETE FROM business_billing_subject");
        upstream = FakeUpstreamServer.start();
        var provisioned = GatewayProvision.registerLoginDeviceToken(mvc, jdbc, mailBox, "idle@example.com");
        accessToken = provisioned.accessToken();
        gatewayToken = provisioned.gatewayToken();
        String accountId = jdbc.queryForObject("SELECT id FROM business_account", String.class);
        String operatorToken = GatewayProvision.bootstrapOperator(mvc, jdbc);
        GatewayProvision.seedPrice(jdbc, 0.1);
        GatewayProvision.seedLot(jdbc, "lot00000000i", "account", accountId, "1000", false);
        GatewayProvision.seedChannel(mvc, jdbc, operatorToken, upstream.baseUrl());
    }

    @AfterEach
    void teardown() {
        upstream.stop();
    }

    @Test
    void 阈值内的慢首token不被杀() throws Exception {
        upstream.setSlowScript(frames(), 300);
        String response = relay("req-idle-1");
        assertThat(response).contains("[DONE]");
        assertThat(jdbc.queryForObject("SELECT status FROM business_gateway_call_record WHERE request_id = 'req-idle-1'", String.class))
                .isEqualTo("ended");
    }

    @Test
    void 超过阈值的空闲断流并按中断收尾() throws Exception {
        upstream.setSlowScript(frames(), 1500);
        String response = relay("req-idle-2");
        assertThat(response).doesNotContain("[DONE]");
        assertThat(jdbc.queryForObject("SELECT status FROM business_gateway_call_record WHERE request_id = 'req-idle-2'", String.class))
                .isEqualTo("interrupted");
    }

    private static List<String> frames() {
        return List.of(
                "data: {\"id\":\"c1\",\"object\":\"chat.completion.chunk\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"a\"},\"finish_reason\":null}]}", "",
                "data: {\"id\":\"c1\",\"object\":\"chat.completion.chunk\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"b\"},\"finish_reason\":null}]}", "",
                "data: {\"id\":\"c1\",\"object\":\"chat.completion.chunk\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]}", "",
                "data: [DONE]", "");
    }

    private String relay(String requestId) throws Exception {
        GatewayProvision.precheck(mvc, accessToken, "reply-" + requestId, "sess-" + requestId, "spc000000007");
        MvcResult result = mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-" + requestId)
                        .header("X-UWork-Request-Id", requestId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"deepseek/deepseek-chat-upstream\",\"stream\":true,\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}"))
                .andExpect(status().isOk()).andReturn();
        result = mvc.perform(asyncDispatch(result)).andReturn();
        return result.getResponse().getContentAsString();
    }
}
