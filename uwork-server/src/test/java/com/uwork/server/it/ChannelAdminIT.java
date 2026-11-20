package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.util.concurrent.atomic.AtomicInteger;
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

/** 渠道管理后端（US-PLT-05 后端半边）：密钥信封不回显、JSON 结构校验、探活、审计。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class ChannelAdminIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.gateway.ChannelKeyCipher cipher;
    @Autowired com.uwork.server.mail.DevLogMailSender mailBox;

    String operatorToken;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_model_channel");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "channel-admin-op@example.com");
    }

    @Test
    void createChannelEncryptsKeyAndNeverEchoesIt() throws Exception {
        MvcResult result = mvc.perform(post("/api/v1/admin/channels")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(channelBody("sk-live-SECRET-123", "[]")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").isString())
                .andExpect(jsonPath("$.api_key_configured").value(true))
                .andExpect(jsonPath("$.updated_at").isString())
                .andReturn();
        assertThat(result.getResponse().getContentAsString()).doesNotContain("sk-live-SECRET-123");

        byte[] stored =
                jdbc.queryForObject(
                        "SELECT api_key_cipher FROM business_model_channel", byte[].class);
        assertThat(stored).isNotNull();
        assertThat(new String(stored)).doesNotContain("sk-live-SECRET-123");
        assertThat(cipher.decrypt(stored)).isEqualTo("sk-live-SECRET-123");
        Integer audit = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.channel.created'",
                Integer.class);
        assertThat(audit).isEqualTo(1);
    }

    @Test
    void paramMappingWithoutWhitelistIsRejected() throws Exception {
        mvc.perform(post("/api/v1/admin/channels")
                .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(channelBody("sk", "[{\"model_id\":\"m\",\"upstream_model_id\":\"m\"}]")
                                .replace("\"passthrough_fields\":[\"model\",\"messages\",\"stream\","
                                                + "\"enable_thinking\",\"thinking_budget\",\"reasoning_effort\"]",
                                        "\"x\"")
                                .replace("\"param_mapping\":{\"x\"}", "\"param_mapping\":{}")))
                .andExpect(status().isBadRequest());
    }

    @Test
    void modelCatalogStructureIsRejectedWhenMalformed() throws Exception {
        mvc.perform(post("/api/v1/admin/channels")
                .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(channelBody("sk", "[{\"model_id\":\"m\"}]")))
                .andExpect(status().isBadRequest());
        mvc.perform(post("/api/v1/admin/channels")
                .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(channelBody("sk", "{\"not\":\"array\"}")))
                .andExpect(status().isBadRequest());
    }

    @Test
    void patchRotatesKeyWithoutEcho() throws Exception {
        String id = createChannel("sk-first");
        mvc.perform(patch("/api/v1/admin/channels/" + id)
                .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"api_key\":\"sk-second-KEY\",\"priority\":5}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.priority").value(5))
                .andExpect(jsonPath("$.api_key_configured").value(true))
                .andExpect(result -> assertThat(result.getResponse().getContentAsString())
                        .doesNotContain("sk-second-KEY"));
        byte[] stored = jdbc.queryForObject(
                "SELECT api_key_cipher FROM business_model_channel WHERE id = ?", byte[].class, id);
        assertThat(cipher.decrypt(stored)).isEqualTo("sk-second-KEY");
        Integer audit = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.channel.updated'",
                Integer.class);
        assertThat(audit).isEqualTo(1);
    }

    @Test
    void listChannelsShowsConfiguredButNotKey() throws Exception {
        createChannel("sk-listed");
        MvcResult result = mvc.perform(get("/api/v1/admin/channels")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode body = JSON.readTree(result.getResponse().getContentAsString());
        assertThat(body.isArray()).isTrue();
        assertThat(body.get(0).path("api_key_configured").asBoolean()).isTrue();
        assertThat(result.getResponse().getContentAsString()).doesNotContain("sk-listed");
    }

    @Test
    void probeHitsUpstreamWithoutUserTrafficAndRecordsAudit() throws Exception {
        AtomicInteger hits = new AtomicInteger();
        HttpServer server = startFakeUpstream(hits);
        try {
            String id = createChannel("sk-probe", "http://127.0.0.1:" + server.getAddress().getPort() + "/v1");
            mvc.perform(post("/api/v1/admin/channels/" + id + "/probe")
                            .header("Authorization", ItAccounts.bearer(operatorToken)))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.ok").value(true))
                    .andExpect(jsonPath("$.http_status").value(200));
            assertThat(hits.get()).isEqualTo(1);
            Integer audit = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.channel.probed'",
                    Integer.class);
            assertThat(audit).isEqualTo(1);
        } finally {
            server.stop(0);
        }
    }

    private HttpServer startFakeUpstream(AtomicInteger hits) throws IOException {
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/v1/models", exchange -> {
            hits.incrementAndGet();
            byte[] body = "{\"data\":[]}".getBytes();
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, body.length);
            exchange.getResponseBody().write(body);
            exchange.close();
        });
        server.start();
        return server;
    }

    private String createChannel(String apiKey) throws Exception {
        return createChannel(apiKey, "http://upstream.invalid/v1");
    }

    private String createChannel(String apiKey, String baseUrl) throws Exception {
        MvcResult result = mvc.perform(post("/api/v1/admin/channels")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(channelBody(apiKey, "[]").replace("http://upstream.invalid/v1", baseUrl)))
                .andExpect(status().isOk())
                .andReturn();
        return JSON.readTree(result.getResponse().getContentAsString()).path("id").asText();
    }

    private static String channelBody(String apiKey, String catalogJson) {
        return "{\"name\":\"primary\",\"provider\":\"deepseek\","
                + "\"base_url\":\"http://upstream.invalid/v1\","
                + "\"api_key\":\""
                + apiKey
                + "\",\"priority\":0,\"weight\":1,"
                + "\"retry_policy\":{\"max_retries\":2,\"timeout_ms\":30000},"
                + "\"param_mapping\":{\"passthrough_fields\":[\"model\",\"messages\",\"stream\","
                + "\"enable_thinking\",\"thinking_budget\",\"reasoning_effort\"]},"
                + "\"model_catalog\":"
                + catalogJson
                + "}";
    }
}
