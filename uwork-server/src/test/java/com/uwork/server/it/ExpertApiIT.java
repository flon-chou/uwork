package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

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
import com.uwork.server.platform.mail.manager.DevLogMailSender;
import tools.jackson.databind.ObjectMapper;

/**
 * 专家消费面五接口（§4.9）：detail 鉴权/no-store/304/频控；响应白名单（A 级不下发、人设仅经 detail）；
 * version-check 批量与 CONFLICT；bindings 去重。
 */
@Tag("it")
@SpringBootTest(properties = "uwork.expert.detail-rate-limit-per-minute=3")
@AutoConfigureMockMvc
class ExpertApiIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final String PERSONA = "PERSONA-BODY-MARKER 你是政务文档整理专家";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired DevLogMailSender mailBox;

    static final java.util.concurrent.atomic.AtomicInteger USER_SEQ = new java.util.concurrent.atomic.AtomicInteger();

    String operatorToken;
    String userToken;
    String expertId;
    String definitionHash;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_expert_version");
        jdbc.update("DELETE FROM business_expert");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "expapi-op@example.com");
        // 每用例独立账号：detail 频控窗口按账号计（本 IT 阈值=3，避免跨用例串扰）
        userToken = ItAccounts.registerUser(mvc, mailBox, jdbc,
                "expapi-user-" + USER_SEQ.incrementAndGet() + "@example.com");
        expertId = createPublishedExpert();
        definitionHash = jdbc.queryForObject(
                "SELECT definition_hash FROM business_expert_version WHERE expert_id = ?",
                String.class, expertId);
    }

    @Test
    void detailRequiresAuthNoStoreAndSupports304() throws Exception {
        // 无凭证 401
        mvc.perform(get("/api/v1/experts/" + expertId + "/detail"))
                .andExpect(status().isUnauthorized());
        // 有令牌 200＋no-store＋persona＋ETag
        MvcResult first = mvc.perform(get("/api/v1/experts/" + expertId + "/detail")
                        .header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.persona").value(PERSONA))
                .andReturn();
        assertThat(first.getResponse().getHeader("Cache-Control")).contains("no-store");
        String etag = first.getResponse().getHeader("ETag");
        assertThat(etag).contains(definitionHash);
        // 同 ETag 请求 304
        mvc.perform(get("/api/v1/experts/" + expertId + "/detail")
                        .header("Authorization", ItAccounts.bearer(userToken))
                        .header("If-None-Match", etag))
                .andExpect(status().isNotModified());
    }

    @Test
    void detailRateLimitedBeyondThreshold() throws Exception {
        // 阈值=3（本 IT 专用属性）：3 次 200 后第 4 次 429
        for (int i = 0; i < 3; i++) {
            mvc.perform(get("/api/v1/experts/" + expertId + "/detail")
                            .header("Authorization", ItAccounts.bearer(userToken)))
                    .andExpect(status().isOk());
        }
        mvc.perform(get("/api/v1/experts/" + expertId + "/detail")
                        .header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("EXPERT_RATE_LIMITED"));
    }

    @Test
    void responseWhitelistExcludesPersonaOutsideDetail() throws Exception {
        // 列表
        MvcResult list = mvc.perform(get("/api/v1/experts"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(1))
                .andReturn();
        assertThat(list.getResponse().getContentAsString()).doesNotContain("PERSONA-BODY-MARKER");
        assertThat(list.getResponse().getContentAsString()).doesNotContain("eval_set");
        // schema：无人设
        MvcResult schema = mvc.perform(get("/api/v1/experts/" + expertId + "/schema"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.definition_version").value(1))
                .andReturn();
        assertThat(schema.getResponse().getContentAsString()).doesNotContain("PERSONA-BODY-MARKER");
        assertThat(schema.getResponse().getHeader("Cache-Control")).contains("max-age");
        // detail 字段白名单断言：仅 §4.2 schema 字段＋persona，无运营元数据/密钥/评估集
        MvcResult detail = mvc.perform(get("/api/v1/experts/" + expertId + "/detail")
                        .header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isOk())
                .andReturn();
        var fields = JSON.readTree(detail.getResponse().getContentAsString()).propertyNames();
        assertThat(fields).containsExactlyInAnyOrder(
                "expert_id", "kind", "display_name", "summary", "icon_url", "definition_version",
                "definition_hash", "bindings", "permissions", "authorization_requirements",
                "team_config", "persona");
    }

    // T04 隐私-3（F11）：团队定义含成员摘要与委派规则正文——匿名 schema 只有摘要，
    // 完整正文仅在鉴权 detail（no-store）
    @Test
    void anonymousSchemaCarriesTeamSummaryOnly() throws Exception {
        MvcResult schema = mvc.perform(get("/api/v1/experts/" + expertId + "/schema"))
                .andExpect(status().isOk())
                .andReturn();
        String body = schema.getResponse().getContentAsString();
        assertThat(body).doesNotContain("TEAM-DELEGATE-MARKER");
        var team = JSON.readTree(body).path("team_config");
        // 摘要保留：成员名与角色
        assertThat(team.path("members").get(0).path("account").asString()).isEqualTo("member-1");
        assertThat(team.path("members").get(0).path("role").asString()).isEqualTo("editor");
        // detail 持正文＋no-store
        MvcResult detail = mvc.perform(get("/api/v1/experts/" + expertId + "/detail")
                        .header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isOk())
                .andReturn();
        String detailBody = detail.getResponse().getContentAsString();
        assertThat(detailBody).contains("TEAM-DELEGATE-MARKER");
        assertThat(detail.getResponse().getHeader("Cache-Control")).contains("no-store");
    }

    @Test
    void bindingsAreDeduplicated() throws Exception {
        mvc.perform(get("/api/v1/experts/" + expertId + "/bindings"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.bindings.length()").value(1))
                .andExpect(jsonPath("$.bindings[0].capability_id").value("cap1"))
                .andExpect(jsonPath("$.bindings[0].version_range").value(">=1.0.0"));
    }

    @Test
    void versionCheckBatchAndConflict() throws Exception {
        // 命中变更：本地 0（未装）→ latest 1，changed
        mvc.perform(post("/api/v1/experts/version-check")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"items\":[{\"expert_id\":\"" + expertId
                                + "\",\"definition_version\":0}]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].changed").value(true))
                .andExpect(jsonPath("$[0].latest_version").value(1));
        // 无变更：本地=latest
        mvc.perform(post("/api/v1/experts/version-check")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"items\":[{\"expert_id\":\"" + expertId
                                + "\",\"definition_version\":1}]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].changed").value(false));
        // 本地版本高于云端 → EXPERT_DEFINITION_CONFLICT
        mvc.perform(post("/api/v1/experts/version-check")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"items\":[{\"expert_id\":\"" + expertId
                                + "\",\"definition_version\":9}]}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("EXPERT_DEFINITION_CONFLICT"));
        // 未知/退役专家：changed=false、latest null（已安装者无新更新）
        mvc.perform(post("/api/v1/experts/version-check")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"items\":[{\"expert_id\":\"nope\",\"definition_version\":1}]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].changed").value(false))
                .andExpect(jsonPath("$[0].latest_version").doesNotExist());
    }

    @Test
    void unpublishedExpertIsNotFoundOnAllConsumptionEndpoints() throws Exception {
        jdbc.update("UPDATE business_expert SET status = 'draft' WHERE expert_id = ?", expertId);
        mvc.perform(get("/api/v1/experts"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(0));
        mvc.perform(get("/api/v1/experts/" + expertId + "/schema"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("EXPERT_NOT_FOUND"));
        mvc.perform(get("/api/v1/experts/" + expertId + "/bindings"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("EXPERT_NOT_FOUND"));
        mvc.perform(get("/api/v1/experts/" + expertId + "/detail")
                        .header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("EXPERT_NOT_FOUND"));
    }

    private String createPublishedExpert() throws Exception {
        MvcResult created = mvc.perform(post("/api/v1/admin/experts")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"kind\":\"expert\",\"display_name\":\"政务文档整理\","
                                + "\"publisher\":\"uwork\",\"persona\":\"" + PERSONA + "\","
                                + "\"bindings\":[{\"capability_id\":\"cap1\",\"kind\":\"skill\","
                                + "\"version_range\":\">=1.0.0\"},{\"capability_id\":\"cap1\","
                                + "\"kind\":\"skill\"}],\"permissions\":[\"fs.read\"],"
                                + "\"authorization_requirements\":[],\"team_config\":{"
                                + "\"members\":[{\"account\":\"member-1\",\"role\":\"editor\"}],"
                                + "\"delegate_rules\":\"TEAM-DELEGATE-MARKER 完整委派规则正文，仅鉴权 detail 下发\"}}"))
                .andExpect(status().isOk())
                .andReturn();
        String id = JSON.readTree(created.getResponse().getContentAsString())
                .path("expert_id").asString();
        mvc.perform(post("/api/v1/admin/experts/" + id + "/versions/1/publish")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk());
        return id;
    }
}
