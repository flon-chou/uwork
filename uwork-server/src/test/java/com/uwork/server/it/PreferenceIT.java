package com.uwork.server.it;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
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
 * 账号级模型偏好端点（计划 T-c01；§9.10；ADR-022 直调真实接口）：
 * 多端后写胜出收敛、无行空态、切账号隔离、pref_version 单调递增；
 * 能力偏好端点已随启停真源改客户端本地退役（§3.11.1），此处只留退役负例。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class PreferenceIT extends ItBase {

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired DevLogMailSender mailBox;

    @BeforeEach
    void clean() {
        jdbc.update("DELETE FROM business_model_preference");
        jdbc.update("DELETE FROM business_organization_policy");
        jdbc.update("DELETE FROM business_membership");
        jdbc.update("DELETE FROM business_organization");
        ItPlans.clear(jdbc);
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

    // ===== 能力偏好端点已退役（§3.11.1：启停真源改客户端本地，云端不再暴露该端点） =====

    @Test
    void 能力偏好端点已退役_读写均404() throws Exception {
        String token = ItAccounts.registerUser(mvc, mailBox, jdbc, "t-c01-cp-retired@example.com");
        mvc.perform(get("/api/v1/me/capability-preferences")
                        .header("Authorization", ItAccounts.bearer(token)))
                .andExpect(status().isNotFound());
        mvc.perform(put("/api/v1/me/capability-preferences")
                        .header("Authorization", ItAccounts.bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"enabled_capability_ids\":[\"capdoc0001\"]}"))
                .andExpect(status().isNotFound());
    }
}
