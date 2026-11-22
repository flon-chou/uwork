package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.mail.DevLogMailSender;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;

/**
 * 账号级偏好端点（计划 T-c01；§3.11.1/§9.10；ADR-022 直调真实接口）：
 * 多端后写胜出收敛、无行空态、切账号隔离、策略外能力启用被拒（三层拒绝第①层）、pref_version 单调递增。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class PreferenceIT extends ItBase {

    private static final String ORG_ID = "org00005c01";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired DevLogMailSender mailBox;

    @BeforeEach
    void clean() {
        jdbc.update("DELETE FROM business_model_preference");
        jdbc.update("DELETE FROM business_capability_preference");
        jdbc.update("DELETE FROM business_organization_policy");
        jdbc.update("DELETE FROM business_membership");
        jdbc.update("DELETE FROM business_organization");
        jdbc.update("DELETE FROM business_subscription");
        jdbc.update("DELETE FROM business_plan_version");
        jdbc.update("DELETE FROM business_plan");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
    }

    // ===== 模型偏好：无行空态 / 未登录 401 / 多端后写胜出（两次 PUT 版本递增终值为后者）/ 切账号隔离 =====

    @Test
    void 模型偏好_无行空态_多端后写胜出_切账号隔离() throws Exception {
        String tokenA = ItAccounts.registerUser(mvc, mailBox, jdbc, "t-c01-mp-a@example.com");
        String tokenB = ItAccounts.registerUser(mvc, mailBox, jdbc, "t-c01-mp-b@example.com");
        // 未登录拒绝
        mvc.perform(get("/api/v1/me/model-preferences")).andExpect(status().isUnauthorized());
        // 无行 GET 空态：pref_version=0＋空对象（版本计已保存写次数，空态与首写不碰撞）
        mvc.perform(get("/api/v1/me/model-preferences")
                        .header("Authorization", ItAccounts.bearer(tokenA)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.pref_version").value(0))
                .andExpect(jsonPath("$.defaults").isEmpty())
                .andExpect(jsonPath("$.overrides").isEmpty());
        // 端 1 首写
        mvc.perform(put("/api/v1/me/model-preferences")
                        .header("Authorization", ItAccounts.bearer(tokenA))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"defaults\":{\"thinking_enabled\":true,\"thinking_level\":\"high\"},"
                                + "\"overrides\":{\"glm-5\":{\"thinking_level\":\"low\"}}}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.pref_version").value(1))
                .andExpect(jsonPath("$.defaults.thinking_level").value("high"))
                .andExpect(jsonPath("$.overrides.glm-5.thinking_level").value("low"));
        // 端 2 后写胜出：全量替换（旧 overrides 消失），pref_version 递增
        mvc.perform(put("/api/v1/me/model-preferences")
                        .header("Authorization", ItAccounts.bearer(tokenA))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"defaults\":{\"thinking_enabled\":false},"
                                + "\"overrides\":{\"deepseek-v4\":{\"window_ratio\":0.4}}}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.pref_version").value(2));
        mvc.perform(get("/api/v1/me/model-preferences")
                        .header("Authorization", ItAccounts.bearer(tokenA)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.pref_version").value(2))
                .andExpect(jsonPath("$.defaults.thinking_enabled").value(false))
                .andExpect(jsonPath("$.overrides.deepseek-v4.window_ratio").value(0.4))
                .andExpect(jsonPath("$.overrides.glm-5").doesNotExist());
        // 切账号隔离：账号 B 仍空态，互不可见
        mvc.perform(get("/api/v1/me/model-preferences")
                        .header("Authorization", ItAccounts.bearer(tokenB)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.pref_version").value(0))
                .andExpect(jsonPath("$.defaults").isEmpty())
                .andExpect(jsonPath("$.overrides").isEmpty());
        // 载荷非法：缺 overrides / defaults 非 JSON 对象 → 400 PREFERENCE_INVALID
        mvc.perform(put("/api/v1/me/model-preferences")
                        .header("Authorization", ItAccounts.bearer(tokenA))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"defaults\":{\"thinking_enabled\":true}}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("PREFERENCE_INVALID"));
        mvc.perform(put("/api/v1/me/model-preferences")
                        .header("Authorization", ItAccounts.bearer(tokenA))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"defaults\":[],\"overrides\":{}}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("PREFERENCE_INVALID"));
        // 拒绝路径不递增不落行改动
        mvc.perform(get("/api/v1/me/model-preferences")
                        .header("Authorization", ItAccounts.bearer(tokenA)))
                .andExpect(jsonPath("$.pref_version").value(2));
    }

    // ===== 能力偏好：无行空态 / 全量替换数组后写胜出 / 版本单调递增 / 双域版本独立 =====

    @Test
    void 能力偏好_空态_全量替换后写胜出_版本单调递增_双域独立() throws Exception {
        String token = ItAccounts.registerUser(mvc, mailBox, jdbc, "t-c01-cp@example.com");
        mvc.perform(get("/api/v1/me/capability-preferences"))
                .andExpect(status().isUnauthorized());
        mvc.perform(get("/api/v1/me/capability-preferences")
                        .header("Authorization", ItAccounts.bearer(token)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.pref_version").value(0))
                .andExpect(jsonPath("$.enabled_capability_ids").isEmpty());
        // 三次 PUT：pref_version 单调递增 1→2→3，终值=最后一次（后写胜出收敛）
        mvc.perform(put("/api/v1/me/capability-preferences")
                        .header("Authorization", ItAccounts.bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"enabled_capability_ids\":[\"capdoc0001\",\"capweb0002\"]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.pref_version").value(1))
                .andExpect(jsonPath("$.enabled_capability_ids.length()").value(2));
        mvc.perform(put("/api/v1/me/capability-preferences")
                        .header("Authorization", ItAccounts.bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"enabled_capability_ids\":[\"capdoc0001\"]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.pref_version").value(2));
        mvc.perform(put("/api/v1/me/capability-preferences")
                        .header("Authorization", ItAccounts.bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"enabled_capability_ids\":[\"capocr0003\",\"capdoc0001\"]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.pref_version").value(3))
                .andExpect(jsonPath("$.enabled_capability_ids[0]").value("capocr0003"));
        mvc.perform(get("/api/v1/me/capability-preferences")
                        .header("Authorization", ItAccounts.bearer(token)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.pref_version").value(3))
                .andExpect(jsonPath("$.enabled_capability_ids.length()").value(2));
        // 双域版本独立：模型偏好写不改变能力偏好版本，反之亦然
        mvc.perform(put("/api/v1/me/model-preferences")
                        .header("Authorization", ItAccounts.bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"defaults\":{},\"overrides\":{}}"))
                .andExpect(jsonPath("$.pref_version").value(1));
        mvc.perform(get("/api/v1/me/capability-preferences")
                        .header("Authorization", ItAccounts.bearer(token)))
                .andExpect(jsonPath("$.pref_version").value(3));
        // 重复元素去重（保持首现次序）；载荷非数组 → 400 PREFERENCE_INVALID
        mvc.perform(put("/api/v1/me/capability-preferences")
                        .header("Authorization", ItAccounts.bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"enabled_capability_ids\":[\"capdoc0001\",\"capdoc0001\"]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.enabled_capability_ids.length()").value(1));
        mvc.perform(put("/api/v1/me/capability-preferences")
                        .header("Authorization", ItAccounts.bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"enabled_capability_ids\":\"capdoc0001\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("PREFERENCE_INVALID"));
    }

    // ===== 策略外能力启用被拒（三层拒绝第①层；负例用组织成员账号造数）＋无组织跳过判定 =====

    @Test
    void 策略外能力启用被拒_组织成员_个人账号全部可启用() throws Exception {
        var rig = ItAccounts.seedOrganization(
                mvc, mailBox, jdbc, ORG_ID, "t-c01-org-owner@example.com", 3);
        String memberToken = ItAccounts.seedOrgMember(
                mvc, mailBox, jdbc, ORG_ID, "t-c01-org-member@example.com", "member");
        String personalToken = ItAccounts.registerUser(mvc, mailBox, jdbc, "t-c01-personal@example.com");
        // 组织未配置能力白名单（allowed_capability_ids 空）→ 成员启用不受限
        mvc.perform(put("/api/v1/me/capability-preferences")
                        .header("Authorization", ItAccounts.bearer(memberToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"enabled_capability_ids\":[\"capfree001\"]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.pref_version").value(1));
        // owner 配置白名单（真实策略端点链）
        mvc.perform(put("/api/v1/organizations/" + ORG_ID + "/policy")
                        .header("Authorization", ItAccounts.bearer(rig.ownerToken()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"allowed_capability_ids\":[\"capdoc0001\"]}"))
                .andExpect(status().isOk());
        // 策略外启用 → 403 CAPABILITY_POLICY_DENIED（扩展成员列策略外项）；拒绝不落行不递增
        mvc.perform(put("/api/v1/me/capability-preferences")
                        .header("Authorization", ItAccounts.bearer(memberToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"enabled_capability_ids\":[\"capdoc0001\",\"capout0999\"]}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("CAPABILITY_POLICY_DENIED"))
                .andExpect(jsonPath("$.rejected_capability_ids[0]").value("capout0999"));
        mvc.perform(get("/api/v1/me/capability-preferences")
                        .header("Authorization", ItAccounts.bearer(memberToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.pref_version").value(1))
                .andExpect(jsonPath("$.enabled_capability_ids[0]").value("capfree001"));
        // 白名单内启用通过
        mvc.perform(put("/api/v1/me/capability-preferences")
                        .header("Authorization", ItAccounts.bearer(memberToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"enabled_capability_ids\":[\"capdoc0001\"]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.pref_version").value(2));
        // 个人账号无组织=全部可启用（跳过策略判定）
        mvc.perform(put("/api/v1/me/capability-preferences")
                        .header("Authorization", ItAccounts.bearer(personalToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"enabled_capability_ids\":[\"capout0999\"]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.pref_version").value(1));
        // owner 同组织也受限（成员账号全域强制，§5.3 治理类例外）
        mvc.perform(put("/api/v1/me/capability-preferences")
                        .header("Authorization", ItAccounts.bearer(rig.ownerToken()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"enabled_capability_ids\":[\"capout0999\"]}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("CAPABILITY_POLICY_DENIED"));
        // 行级终态核对：组织内仅成员一行（owner 全程被拒不落行），个人一行
        Integer orgRows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability_preference WHERE account_id IN"
                        + " (SELECT account_id FROM business_membership WHERE organization_id = ?)",
                Integer.class,
                ORG_ID);
        assertThat(orgRows).isEqualTo(1);
        mvc.perform(get("/api/v1/me/capability-preferences")
                        .header("Authorization", ItAccounts.bearer(rig.ownerToken())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.pref_version").value(0))
                .andExpect(jsonPath("$.enabled_capability_ids").isEmpty());
    }
}
