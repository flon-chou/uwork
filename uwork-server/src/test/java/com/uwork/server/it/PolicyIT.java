package com.uwork.server.it;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import com.uwork.server.common.ShortId;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.Base64;
import java.util.List;
import java.util.Map;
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

/** 组织策略配置面（计划 T06：策略-1/4/5 配置半边；US-ENT-09/10/11；§5.3/§3.12.3）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class PolicyIT extends ItBase {

    private static final String ORG_ID = "org00000t12";
    private static final String SPACE_ID = "spc00000t12";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;

    private String ownerToken;
    private String memberToken;
    private String memberId;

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
        jdbc.update("DELETE FROM business_model_price");
        seedPrice("deepseek-chat");
        seedPrice("deepseek-reasoner");
        com.uwork.server.it.support.GatewayProvision.seedReadinessFixture(jdbc, "deepseek-chat");
        com.uwork.server.it.support.GatewayProvision.seedReadinessFixture(jdbc, "deepseek-reasoner");
        ItAccounts.seedOrganization(mvc, mailBox, jdbc, ORG_ID, "p4-p-owner@example.com", 2);
        ownerToken = ItAccounts.loginEmail(mvc, "p4-p-owner@example.com");
        memberToken = ItAccounts.seedOrgMember(mvc, mailBox, jdbc, ORG_ID, "p4-p-member@example.com", "member");
        memberId = accountId("p4-p-member@example.com");
        jdbc.update(
                "INSERT INTO business_organization_space (id, organization_id, name, created_by)"
                        + " VALUES (?, ?, '团队空间', (SELECT owner_account_id FROM"
                        + " business_organization WHERE id = ?))",
                SPACE_ID,
                ORG_ID,
                ORG_ID);
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount,"
                        + " remaining, rate_snapshot) VALUES ('lot00000p01', 'organization', ?,"
                        + " 'purchase', 10000, 10000, '{}')",
                ORG_ID);
        registerDeviceWith(memberToken);
    }
    // ===== 整改 F-11 红验：载荷含引号/控制字符 → 400 校验拒绝（不再手拼 JSON 冒充 500）=====

    @Test
    void 策略载荷引号与控制字符400校验拒绝() throws Exception {
        // 红验①：模型 id 含双引号 → ORG_POLICY_INVALID（现状手拼 JSON 破坏 → 500——红）
        mvc.perform(put("/api/v1/organizations/" + ORG_ID + "/policy")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"allowed_model_ids\":[\"model\\\"a\"]}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("ORG_POLICY_INVALID"));
        // 红验②：模型 id 含控制字符 → ORG_POLICY_INVALID（现状 500——红）
        mvc.perform(put("/api/v1/organizations/" + ORG_ID + "/policy")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"allowed_model_ids\":[\"mod\\u0001el\"]}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("ORG_POLICY_INVALID"));
        // 护栏：合法含连字符模型 id 保存不受影响
        mvc.perform(put("/api/v1/organizations/" + ORG_ID + "/policy")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"allowed_model_ids\":[\"deepseek-chat-v2\"]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.allowed_model_ids[0]").value("deepseek-chat-v2"));
    }


    // ===== 策略-1：白名单配置保存＋审计前后值＋下一轮生效 =====

    @Test
    void 策略保存审计前后值_下一轮按新策略预检() throws Exception {
        mvc.perform(put("/api/v1/organizations/" + ORG_ID + "/policy")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"allowed_model_ids\":[\"deepseek-chat\"],"
                                + "\"allowed_capability_ids\":[\"cap-a\"],"
                                + "\"custom_capability_disabled\":true}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.allowed_model_ids[0]").value("deepseek-chat"))
                .andExpect(jsonPath("$.allowed_capability_ids[0]").value("cap-a"))
                .andExpect(jsonPath("$.custom_capability_disabled").value(true));
        // GET 回读（owner/admin）；member 不可读 policy 端点（Q-1：授权集经 /me/organization 下发）
        mvc.perform(get("/api/v1/organizations/" + ORG_ID + "/policy")
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.allowed_model_ids[0]").value("deepseek-chat"));
        mvc.perform(get("/api/v1/organizations/" + ORG_ID + "/policy")
                        .header("Authorization", "Bearer " + memberToken))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ORG_ACCESS_DENIED"));
        // 成员可见摘要经 /me/organization 下发（§7.4 登记：allowed_model_ids/
        // allowed_capability_ids/custom_capability_disabled——2026-11-23 审核轮补断言：
        // BV-3/4/5 数据源；修复前该三字段缺失）
        mvc.perform(get("/api/v1/me/organization")
                        .header("Authorization", "Bearer " + memberToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.allowed_model_ids[0]").value("deepseek-chat"))
                .andExpect(jsonPath("$.allowed_capability_ids[0]").value("cap-a"))
                .andExpect(jsonPath("$.custom_capability_disabled").value(true));
        mvc.perform(put("/api/v1/organizations/" + ORG_ID + "/policy")
                        .header("Authorization", "Bearer " + memberToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isForbidden());
        // 审计前后值
        Map<String, Object> audit = jdbc.queryForMap(
                "SELECT metadata FROM system_audit_event WHERE action = 'policy.update'"
                        + " AND outcome = 'success'");
        String metadata = String.valueOf(audit.get("metadata"));
        assertThat(metadata).contains("allowed_model_ids").contains("deepseek-chat").contains("before");
        // 下一轮生效（生效时机必测）：白名单内模型可预检；白名单外预检拒
        precheck(memberToken, "reply-p1", SPACE_ID, "deepseek-chat").andExpect(status().isOk());
        precheck(memberToken, "reply-p2", SPACE_ID, "deepseek-reasoner").andExpect(status().isBadRequest());
    }

    // ===== 策略-4：个人空间会话 × 组织策略（OQ-09 分层：计费/模型类不参与个人主体求值）=====

    @Test
    void 个人空间会话不受组织模型白名单影响() throws Exception {
        mvc.perform(put("/api/v1/organizations/" + ORG_ID + "/policy")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"allowed_model_ids\":[\"deepseek-chat\"]}"))
                .andExpect(status().isOk());
        // 组织空间：deepseek-reasoner 拒
        precheck(memberToken, "reply-p3", SPACE_ID, "deepseek-reasoner").andExpect(status().isBadRequest());
        // 个人空间（个人主体）：deepseek-reasoner 放行——组织策略不参与个人主体求值
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount,"
                        + " remaining, rate_snapshot) VALUES ('lot00000p02', 'account', ?,"
                        + " 'purchase', 500, 500, '{}')",
                memberId);
        precheck(memberToken, "reply-p4", "spcpersonal4", "deepseek-reasoner").andExpect(status().isOk());
    }

    // ===== 策略-5：max_concurrent_runs（默认=席位、只能收窄、超限带占用与上限、预留位不受理）=====

    @Test
    void 并发上限默认席位_显式配置只能收窄_预留位不受理() throws Exception {
        // 默认＝有效席位（2）：两轮可开、第三轮 429 带占用与上限
        precheck(memberToken, "reply-p5a", SPACE_ID, "deepseek-chat").andExpect(status().isOk());
        precheck(memberToken, "reply-p5b", SPACE_ID, "deepseek-chat").andExpect(status().isOk());
        MvcResult third = mvc.perform(post("/api/v1/billing/rounds")
                        .header("Authorization", "Bearer " + memberToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reply_id\":\"reply-p5c\",\"session_id\":\"sess-reply-p5c\",\"space_id\":\"" + SPACE_ID
                                + "\",\"model_id\":\"deepseek-chat\"}"))
                .andExpect(status().isTooManyRequests())
                .andReturn();
        assertThat(third.getResponse().getContentAsString())
                .contains("BILLING_CONCURRENCY_LIMIT")
                .contains("\"occupied\":2")
                .contains("\"limit\":2");
        // 显式配置 1（收窄）：在途两轮继续占用（配置变更不改变在途轮），新轮按 limit=1 拒
        mvc.perform(put("/api/v1/organizations/" + ORG_ID + "/policy")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"max_concurrent_runs\":1}"))
                .andExpect(status().isOk());
        MvcResult over = mvc.perform(post("/api/v1/billing/rounds")
                        .header("Authorization", "Bearer " + memberToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reply_id\":\"reply-p5d\",\"session_id\":\"sess-reply-p5d\",\"space_id\":\"" + SPACE_ID
                                + "\",\"model_id\":\"deepseek-chat\"}"))
                .andExpect(status().isTooManyRequests())
                .andReturn();
        assertThat(over.getResponse().getContentAsString()).contains("\"limit\":1");
        // 非法值（0）→ ORG_POLICY_INVALID（配置时校验；直落 0 由求值 GATEWAY_PARAM_REJECTED 兜底）
        mvc.perform(put("/api/v1/organizations/" + ORG_ID + "/policy")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"max_concurrent_runs\":0}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("ORG_POLICY_INVALID"));
        // 预留位不受理（D-13：max_effort_level/max_window_ratio 界面不展示、配置拒）
        mvc.perform(put("/api/v1/organizations/" + ORG_ID + "/policy")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"max_effort_level\":\"high\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("ORG_POLICY_INVALID"));
        // 载荷非法（白名单非字符串数组）→ ORG_POLICY_INVALID
        mvc.perform(put("/api/v1/organizations/" + ORG_ID + "/policy")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"allowed_model_ids\":\"deepseek-chat\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("ORG_POLICY_INVALID"));
    }

    // ===== 装配助手 =====

    private org.springframework.test.web.servlet.ResultActions precheck(
            String token, String replyId, String spaceId, String modelId) throws Exception {
        return mvc.perform(post("/api/v1/billing/rounds")
                .header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"reply_id\":\"" + replyId + "\",\"session_id\":\"sess-" + replyId + "\",\"space_id\":\"" + spaceId
                        + "\",\"model_id\":\"" + modelId + "\"}"));
    }

    private void registerDeviceWith(String access) throws Exception {
        java.security.KeyPairGenerator generator = java.security.KeyPairGenerator.getInstance("Ed25519");
        byte[] der = generator.generateKeyPair().getPublic().getEncoded();
        mvc.perform(post("/api/v1/devices")
                        .header("Authorization", "Bearer " + access)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"p4-p-dev\",\"platform\":\"darwin\","
                                + "\"public_key\":\"" + Base64.getEncoder().encodeToString(der) + "\","
                                + "\"public_key_fingerprint\":\""
                                + cn.hutool.crypto.digest.DigestUtil.sha256Hex(der) + "\"}"))
                .andExpect(status().isOk());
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

    private void seedPrice(String modelId) {
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok,"
                        + " min_charge_credits, effective_from) VALUES (?, ?, 'deepseek', 0, 1, '1.7',"
                        + " '5.1', '0.17', '2.0', 0.1, '2026-01-01 00:00:00')",
                ShortId.next(),
                modelId);
    }
}
