package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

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
import org.springframework.test.web.servlet.MvcResult;
import com.uwork.server.platform.audit.service.AuditQueryService;
import com.uwork.server.it.support.FakeUpstreamServer;
import com.uwork.server.it.support.GatewayProvision;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 运营鉴权拦截器与审计框架收口（US-PLT-01 后端半边；P-2/P-3）：
 * 非 operator 403 ADMIN_FORBIDDEN＋denied 审计；无凭证/无效令牌 401；operator 写操作审计含前后值；
 * 审计查询按操作人/时间/对象筛选且响应白名单（元数据级上限 REQ-QUALITY-04）。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class AdminGuardIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;

    String operatorToken;
    String operatorAccountId;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_model_channel");
        operatorToken = GatewayProvision.bootstrapOperator(mvc, jdbc);
        operatorAccountId =
                jdbc.queryForObject(
                        "SELECT id FROM business_account WHERE primary_email = 'super@uwork.io'",
                        String.class);
    }

    @Test
    void nonOperatorIsForbiddenWithDeniedAuditAndNoSideEffect() throws Exception {
        String token = GatewayProvision.seedAccountAndLogin(mvc, jdbc, "guard-user@example.com");
        mvc.perform(post("/api/v1/admin/channels")
                        .header("Authorization", ItAccounts.bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(channelBody()))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ADMIN_FORBIDDEN"));
        Integer channels =
                jdbc.queryForObject("SELECT COUNT(*) FROM business_model_channel", Integer.class);
        assertThat(channels).isZero();
        Integer denied =
                jdbc.queryForObject(
                        "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.access.denied'"
                                + " AND outcome = 'denied' AND actor_type = 'account'",
                        Integer.class);
        assertThat(denied).isEqualTo(1);
    }

    @Test
    void missingOrInvalidCredentialIsUnauthorized() throws Exception {
        mvc.perform(get("/api/v1/admin/channels"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("AUTH_INVALID_CREDENTIALS"));
        mvc.perform(get("/api/v1/admin/channels").header("Authorization", "Bearer not-a-jwt"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("AUTH_INVALID_CREDENTIALS"));
        mvc.perform(get("/api/v1/admin/audit-events").header("Authorization", "Bearer not-a-jwt"))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void operatorPassesAndAuditCarriesOperatorActorWithBeforeAfter() throws Exception {
        String channelId = createChannel("sk-guard-1");
        mvc.perform(patch("/api/v1/admin/channels/" + channelId)
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"api_key\":\"sk-guard-2\",\"name\":\"guarded\",\"status\":\"disabled\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.name").value("guarded"))
                .andExpect(jsonPath("$.status").value("disabled"));
        String auditJson =
                jdbc.queryForObject(
                        "SELECT metadata FROM system_audit_event WHERE action = 'admin.channel.updated'",
                        String.class);
        JsonNode metadata = JSON.readTree(auditJson);
        assertThat(metadata.path("before").path("name").asText()).isEqualTo("primary");
        assertThat(metadata.path("after").path("name").asText()).isEqualTo("guarded");
        assertThat(metadata.path("after").path("status").asText()).isEqualTo("disabled");
        assertThat(metadata.path("after").path("api_key_rotated").asBoolean()).isTrue();
        assertThat(metadata.toString()).doesNotContain("sk-guard-2", "priority", "weight",
                "retry_policy", "param_mapping");
        var actor =
                jdbc.queryForMap(
                        "SELECT actor_type, actor_id, subject_type, subject_id, outcome FROM"
                                + " system_audit_event WHERE action = 'admin.channel.created'");
        assertThat(actor.get("actor_type")).isEqualTo("operator");
        assertThat(actor.get("actor_id")).isEqualTo(operatorAccountId);
        assertThat(actor.get("subject_type")).isEqualTo("model_channel");
        assertThat(actor.get("subject_id")).isEqualTo(channelId);
        assertThat(actor.get("outcome")).isEqualTo("success");
    }

    @Test
    void auditQueryFiltersByActorActionSubjectAndWhitelistsColumns() throws Exception {
        String channelId = createChannel("sk-guard-q");
        mvc.perform(get("/api/v1/admin/audit-events")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .queryParam("actor_id", operatorAccountId)
                        .queryParam("action", "admin.channel.created")
                        .queryParam("subject_type", "model_channel")
                        .queryParam("subject_id", channelId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(1))
                .andExpect(jsonPath("$.items[0].actor_type").value("operator"))
                .andExpect(jsonPath("$.items[0].metadata.after.provider").value("deepseek"));
        // 非命名筛选维度的其他操作人不出现
        GatewayProvision.seedAccountAndLogin(mvc, jdbc, "guard-other@example.com");
        MvcResult result =
                mvc.perform(get("/api/v1/admin/audit-events")
                                .header("Authorization", ItAccounts.bearer(operatorToken))
                                .queryParam("actor_id", "guard-other-account-missing"))
                        .andExpect(status().isOk())
                        .andReturn();
        assertThat(JSON.readTree(result.getResponse().getContentAsString()).path("total").asInt())
                .isZero();
    }

    @Test
    void auditQueryResponseColumnsAreWhitelisted() throws Exception {
        createChannel("sk-guard-w");
        MvcResult result =
                mvc.perform(get("/api/v1/admin/audit-events")
                                .header("Authorization", ItAccounts.bearer(operatorToken)))
                        .andExpect(status().isOk())
                        .andReturn();
        JsonNode items = JSON.readTree(result.getResponse().getContentAsString()).path("items");
        assertThat(items.size()).isGreaterThan(0);
        List<String> allowed = AuditQueryService.ALLOWED_COLUMNS;
        items.forEach(
                item -> item.propertyNames().forEach(
                        field -> assertThat(allowed).as("白名单外字段：%s", field).contains(field)));
    }

    @Test
    void auditQueryIsOperatorOnly() throws Exception {
        String token = GatewayProvision.seedAccountAndLogin(mvc, jdbc, "guard-query@example.com");
        mvc.perform(get("/api/v1/admin/audit-events").header("Authorization", ItAccounts.bearer(token)))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ADMIN_FORBIDDEN"));
    }

    private String createChannel(String apiKey) throws Exception {
        FakeUpstreamServer upstream = FakeUpstreamServer.start();
        try {
            String body = "{\"name\":\"primary\",\"provider\":\"deepseek\","
                    + "\"custom_base_url\":\"" + upstream.baseUrl() + "\","
                    + "\"custom_protocol\":\"openai\",\"api_key\":"
                    + JSON.writeValueAsString(apiKey) + "}";
            MvcResult result = mvc.perform(post("/api/v1/admin/channels")
                            .header("Authorization", ItAccounts.bearer(operatorToken))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(body))
                    .andExpect(status().isOk())
                    .andReturn();
            return JSON.readTree(result.getResponse().getContentAsString()).path("id").asText();
        } finally {
            upstream.stop();
        }
    }

    private static String channelBody() {
        return "{\"name\":\"primary\",\"provider\":\"deepseek\","
                + "\"custom_base_url\":\"http://127.0.0.1:9/v1\","
                + "\"custom_protocol\":\"openai\",\"api_key\":\"sk-live-X\"}";
    }
}
