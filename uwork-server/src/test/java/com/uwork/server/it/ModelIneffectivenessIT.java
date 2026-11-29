package com.uwork.server.it;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.security.KeyPairGenerator;
import java.util.Base64;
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
 * 模型参数不生效率聚合（计划 T-c06；US-PLT-17；§9.5 诊断上送与聚合；§2.7.1
 * business_diagnostic_event）：端侧批量上送（登录态＋设备一致校验、白名单校验失败整批拒
 * DIAGNOSTIC_EVENT_INVALID、零正文红线 REQ-QUALITY-04）；管理面按模型聚合事件率＋空正文
 * 两码占比＋完成原因分型统计（不断言错因）；时间与模型渠道过滤；operator 鉴权。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class ModelIneffectivenessIT extends ItBase {

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;

    private String token;
    private String accountId;
    private String operatorToken;
    private String plainToken;

    @BeforeEach
    void setup() throws Exception {
        jdbc.update("DELETE FROM business_diagnostic_event");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_device");
        jdbc.update("DELETE FROM business_account");
        token = ItAccounts.registerAndLogin(mvc, mailBox, "t-c06-user@example.com");
        accountId = jdbc.queryForObject(
                "SELECT id FROM business_account WHERE primary_email = ?", String.class,
                "t-c06-user@example.com");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "t-c06-op@example.com");
        plainToken = ItAccounts.registerAndLogin(mvc, mailBox, "t-c06-plain@example.com");
        registerDevice(token);
    }

    // ===== 上送-1：批量受理＋设备一致校验 =====

    @Test
    void 批量上送受理_设备一致校验() throws Exception {
        // 未登录拒
        mvc.perform(post("/api/v1/diagnostics/events")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(batch(deviceId(), events())))
                .andExpect(status().isUnauthorized());
        // 登录态＋名下设备：整批受理
        mvc.perform(post("/api/v1/diagnostics/events")
                        .header("Authorization", ItAccounts.bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(batch(deviceId(), events())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.accepted").value(2));
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_diagnostic_event WHERE account_id = ?",
                        Integer.class,
                        accountId))
                .isEqualTo(2);
        // 非名下设备拒（设备一致校验，形制同 audit/events）
        mvc.perform(post("/api/v1/diagnostics/events")
                        .header("Authorization", ItAccounts.bearer(plainToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(batch(deviceId(), events())))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("DIAGNOSTIC_EVENT_INVALID"));
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_diagnostic_event WHERE account_id = ?",
                        Integer.class,
                        accountId))
                .isEqualTo(2); // 拒绝零落库
    }

    // ===== 上送-2：白名单校验失败整批拒（枚举/结构/detail 白名单）=====

    @Test
    void 白名单校验失败整批拒() throws Exception {
        // 事件类型枚举外
        mvc.perform(post("/api/v1/diagnostics/events")
                        .header("Authorization", ItAccounts.bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(batch(deviceId(), new String[] {
                                "{\"event_type\":\"content_leak\",\"model_id\":\"glm-5\","
                                        + "\"channel_id\":\"chan-a\",\"finish_reason\":\"complete\","
                                        + "\"occurred_at\":\"2026-11-23T00:00:00Z\","
                                        + "\"detail\":{}}",
                                events()[0]
                        })))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("DIAGNOSTIC_EVENT_INVALID"));
        // 完成原因分型枚举外
        mvc.perform(post("/api/v1/diagnostics/events")
                        .header("Authorization", ItAccounts.bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(batch(deviceId(), new String[] {
                                "{\"event_type\":\"param_ineffective\",\"model_id\":\"glm-5\","
                                        + "\"channel_id\":\"chan-a\",\"finish_reason\":\"crashed\","
                                        + "\"occurred_at\":\"2026-11-23T00:00:00Z\","
                                        + "\"detail\":{}}",
                                events()[0]
                        })))
                .andExpect(status().isBadRequest());
        // 空正文两码枚举外
        mvc.perform(post("/api/v1/diagnostics/events")
                        .header("Authorization", ItAccounts.bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(batch(deviceId(), new String[] {
                                "{\"event_type\":\"empty_output\",\"model_id\":\"glm-5\","
                                        + "\"channel_id\":\"chan-a\",\"finish_reason\":\"complete\","
                                        + "\"occurred_at\":\"2026-11-23T00:00:00Z\","
                                        + "\"detail\":{\"error_code\":\"SOMETHING_ELSE\"}}",
                                events()[0]
                        })))
                .andExpect(status().isBadRequest());
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_diagnostic_event", Integer.class))
                .isZero(); // 整批拒＝零落库
        // 空批次/缺 occurred_at 同拒
        mvc.perform(post("/api/v1/diagnostics/events")
                        .header("Authorization", ItAccounts.bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(batch(deviceId(), new String[] {})))
                .andExpect(status().isBadRequest());
        mvc.perform(post("/api/v1/diagnostics/events")
                        .header("Authorization", ItAccounts.bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(batch(deviceId(), new String[] {
                                "{\"event_type\":\"thinking_risk\",\"model_id\":\"glm-5\","
                                        + "\"channel_id\":\"chan-a\",\"finish_reason\":\"timeout\"}"
                        })))
                .andExpect(status().isBadRequest());
    }

    // ===== 红线：任意诊断内容不含正文（REQ-QUALITY-04）=====

    @Test
    void 诊断不含正文红线() throws Exception {
        // detail 白名单外键（正文类字段）→ 整批拒
        mvc.perform(post("/api/v1/diagnostics/events")
                        .header("Authorization", ItAccounts.bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(batch(deviceId(), new String[] {
                                "{\"event_type\":\"param_ineffective\",\"model_id\":\"glm-5\","
                                        + "\"channel_id\":\"chan-a\",\"finish_reason\":\"complete\","
                                        + "\"occurred_at\":\"2026-11-23T00:00:00Z\","
                                        + "\"detail\":{\"assistant_text\":\"模型回复正文\"}}"
                        })))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("DIAGNOSTIC_EVENT_INVALID"));
        // 嵌套对象/非字符串标量同拒
        mvc.perform(post("/api/v1/diagnostics/events")
                        .header("Authorization", ItAccounts.bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(batch(deviceId(), new String[] {
                                "{\"event_type\":\"param_ineffective\",\"model_id\":\"glm-5\","
                                        + "\"channel_id\":\"chan-a\",\"finish_reason\":\"complete\","
                                        + "\"occurred_at\":\"2026-11-23T00:00:00Z\","
                                        + "\"detail\":{\"nested\":{\"x\":\"y\"}}}"
                        })))
                .andExpect(status().isBadRequest());
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_diagnostic_event", Integer.class))
                .isZero();
        // 合法上送后落库内容仅白名单字段：DB 无自由文本（任意行 detail_json 不含正文）
        mvc.perform(post("/api/v1/diagnostics/events")
                        .header("Authorization", ItAccounts.bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(batch(deviceId(), events())))
                .andExpect(status().isOk());
        String detail = jdbc.queryForObject(
                "SELECT detail_json FROM business_diagnostic_event LIMIT 1", String.class);
        assertThat(detail).doesNotContain("正文").doesNotContain("prompt");
        // 管理面聚合响应为纯计数聚合，不回传 detail/正文
        MvcResult aggregated = mvc.perform(get("/api/v1/admin/model-ineffectiveness")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(aggregated.getResponse().getContentAsString())
                .doesNotContain("detail_json")
                .doesNotContain("assistant_text");
    }

    // ===== 聚合-1：按模型事件率＋两码占比＋完成原因分型（数值核对）=====

    @Test
    void 事件率聚合正确_两码占比_分型统计不断言错因() throws Exception {
        // glm-5：10 事件＝param_ineffective×4＋empty_output×5（两码 3/2）＋thinking_risk×1；
        // 完成原因 timeout×2/interrupted×1/complete×7；kimi-k2：2 事件
        String[] glmEvents = new String[10];
        for (int i = 0; i < 4; i++) {
            glmEvents[i] = event("param_ineffective", "glm-5", "chan-a", "complete", "{}");
        }
        for (int i = 4; i < 7; i++) {
            glmEvents[i] = event("empty_output", "glm-5", "chan-a", "complete",
                    "{\"error_code\":\"EMPTY_ASSISTANT_OUTPUT\"}");
        }
        for (int i = 7; i < 9; i++) {
            glmEvents[i] = event("empty_output", "glm-5", "chan-a", "timeout",
                    "{\"error_code\":\"UPSTREAM_EMPTY\"}");
        }
        glmEvents[9] = event("thinking_risk", "glm-5", "chan-b", "interrupted",
                "{\"source\":\"kernel\"}");
        String[] kimiEvents = new String[] {
                event("param_ineffective", "kimi-k2", "chan-a", "complete", "{}"),
                event("param_ineffective", "kimi-k2", "chan-a", "complete", "{}")
        };
        mvc.perform(post("/api/v1/diagnostics/events")
                        .header("Authorization", ItAccounts.bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(batch(deviceId(), glmEvents)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.accepted").value(10));
        mvc.perform(post("/api/v1/diagnostics/events")
                        .header("Authorization", ItAccounts.bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(batch(deviceId(), kimiEvents)))
                .andExpect(status().isOk());
        mvc.perform(get("/api/v1/admin/model-ineffectiveness")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.models.length()").value(2))
                // glm-5：事件率 4/10=0.4；两码占比 3/5、2/5；分型 2/1/7（不断言错因＝只分型计数）
                .andExpect(jsonPath("$.models[0].model_id").value("glm-5"))
                .andExpect(jsonPath("$.models[0].total_events").value(10))
                .andExpect(jsonPath("$.models[0].by_event_type.param_ineffective").value(4))
                .andExpect(jsonPath("$.models[0].by_event_type.empty_output").value(5))
                .andExpect(jsonPath("$.models[0].by_event_type.thinking_risk").value(1))
                .andExpect(jsonPath("$.models[0].param_ineffective_rate").value(0.4))
                .andExpect(jsonPath(
                        "$.models[0].empty_output_codes.EMPTY_ASSISTANT_OUTPUT.count").value(3))
                .andExpect(jsonPath(
                        "$.models[0].empty_output_codes.UPSTREAM_EMPTY.count").value(2))
                .andExpect(jsonPath(
                        "$.models[0].empty_output_codes.EMPTY_ASSISTANT_OUTPUT.share").value(0.6))
                .andExpect(jsonPath("$.models[0].by_finish_reason.timeout").value(2))
                .andExpect(jsonPath("$.models[0].by_finish_reason.interrupted").value(1))
                .andExpect(jsonPath("$.models[0].by_finish_reason.complete").value(7))
                // kimi-k2：2/2=1.0 事件率、无空正文（两码 0）
                .andExpect(jsonPath("$.models[1].model_id").value("kimi-k2"))
                .andExpect(jsonPath("$.models[1].param_ineffective_rate").value(1.0));
        // 渠道过滤：chan-b 仅 thinking_risk×1 → glm-5 剩 1 事件
        mvc.perform(get("/api/v1/admin/model-ineffectiveness?channel_id=chan-b")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.models.length()").value(1))
                .andExpect(jsonPath("$.models[0].total_events").value(1))
                .andExpect(jsonPath("$.models[0].by_event_type.thinking_risk").value(1));
        // 模型过滤
        mvc.perform(get("/api/v1/admin/model-ineffectiveness?model_id=kimi-k2")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(jsonPath("$.models.length()").value(1))
                .andExpect(jsonPath("$.models[0].model_id").value("kimi-k2"));
        // 时间过滤：未来起点排除全部（occurred_at 均为过去注入值）
        mvc.perform(get("/api/v1/admin/model-ineffectiveness?from=2999-01-01T00:00:00Z")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(jsonPath("$.models.length()").value(0));
    }

    // ===== 聚合-2：operator 鉴权（非 operator 403）=====

    @Test
    void 非operator拒管理面() throws Exception {
        mvc.perform(get("/api/v1/admin/model-ineffectiveness")
                        .header("Authorization", ItAccounts.bearer(plainToken)))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ADMIN_FORBIDDEN"));
    }

    // ===== 装配助手 =====

    /** 两事件基线（param_ineffective＋empty_output 两码）。 */
    private String[] events() {
        return new String[] {
                event("param_ineffective", "glm-5", "chan-a", "complete", "{}"),
                event("empty_output", "glm-5", "chan-a", "timeout",
                        "{\"error_code\":\"UPSTREAM_EMPTY\"}")
        };
    }

    private String event(String type, String model, String channel, String finish, String detail) {
        return "{\"event_type\":\"" + type + "\",\"model_id\":\"" + model
                + "\",\"channel_id\":\"" + channel + "\",\"finish_reason\":\"" + finish
                + "\",\"occurred_at\":\"2026-11-23T00:00:00Z\",\"detail\":" + detail + "}";
    }

    private String batch(String deviceId, String[] events) {
        return "{\"device_id\":\"" + deviceId + "\",\"events\":[" + String.join(",", events)
                + "]}";
    }

    private String deviceId() {
        return jdbc.queryForObject(
                "SELECT id FROM business_device WHERE account_id = ? LIMIT 1", String.class,
                accountId);
    }

    /** 设备登记并绑定当前会话（GuardIT 先例形制）。 */
    private void registerDevice(String bearerToken) throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("Ed25519");
        byte[] der = generator.generateKeyPair().getPublic().getEncoded();
        mvc.perform(post("/api/v1/devices")
                        .header("Authorization", ItAccounts.bearer(bearerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"c06-dev\",\"platform\":\"darwin\",\"public_key\":\""
                                + Base64.getEncoder().encodeToString(der)
                                + "\",\"public_key_fingerprint\":\""
                                + cn.hutool.crypto.digest.DigestUtil.sha256Hex(der) + "\"}"))
                .andExpect(status().isOk());
    }
}
