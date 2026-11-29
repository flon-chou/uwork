package com.uwork.server.it;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import com.uwork.server.identity.account.service.TurnstileProperties;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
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
 * T12 配置-3（§3.6）：人机验证按官方 Siteverify 协议验证——缺失/无效/单次使用/hostname/action
 * 拒绝且不发码；有效证明流程成功且票据携带摘要（uq_reg_ticket_hv 兜底防并发重复证明）；
 * 私钥配置错误与服务不可达映射 UNAVAILABLE。测试服务替身（本地 HTTP，协议同形）证明失败逻辑；
 * 官方测试密钥与真实站点接入需真实网络，登记待验证（替换身与官方协议同形，不互相替代）。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class HumanVerificationIT extends ItBase {

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;
    @Autowired TurnstileProperties turnstile;

    private HttpServer fake;
    private final AtomicReference<String> responseBody = new AtomicReference<>("{}");
    private final AtomicReference<String> lastReceived = new AtomicReference<>("");

    @BeforeEach
    void setup() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_account");
        jdbc.update("DELETE FROM system_auth_config");
        mailBox.clear();
        // 替身 siteverify（动态端口注入持有者；协议与官方同形）
        responseBody.set("{}");
        if (fake != null) {
            fake.stop(0);
        }
        fake = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        fake.createContext("/siteverify", exchange -> {
            lastReceived.set(new String(exchange.getRequestBody().readAllBytes(),
                    StandardCharsets.UTF_8));
            byte[] body = responseBody.get().getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, body.length);
            try (var out = exchange.getResponseBody()) {
                out.write(body); // 关闭流＝响应完成（不关则客户端等 EOF 超时）
            }
        });
        fake.start();
        turnstile.setSiteverifyUrl("http://127.0.0.1:" + fake.getAddress().getPort() + "/siteverify");
        turnstile.setSecretKey("test-secret-key");
        // 登录配置：开启 turnstile＋部署标识（配置真源 system_auth_config 行）
        jdbc.update(
                "INSERT INTO system_auth_config (version, login_methods, registration,"
                        + " login_page, updated_by) VALUES (1, '{}', ?, '{}', 'it')",
                "{\"email\":true,\"open_registration\":true,\"email_domain_allowlist\":[],"
                        + "\"human_verification\":\"turnstile\","
                        + "\"human_verification_hostname\":\"it.example.com\","
                        + "\"human_verification_site_key\":\"site-key-it\"}");
    }

    @AfterEach
    void teardown() {
        if (fake != null) {
            fake.stop(0);
        }
        jdbc.update("DELETE FROM system_auth_config");
    }

    private String successBody(String action) {
        return "{\"success\":true,\"action\":\"" + action + "\","
                + "\"hostname\":\"it.example.com\",\"challenge_ts\":\""
                + java.time.Instant.now() + "\"}";
    }

    @Test
    void 配置关_无证明直接发码不要求验证() throws Exception {
        jdbc.update("DELETE FROM system_auth_config"); // 关（默认）
        mailBox.clear();
        mvc.perform(post("/api/v1/auth/register/email/request-code")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"hv-off@example.com\"}"))
                .andExpect(status().isOk());
        assertThat(mailBox.lastBody()).contains("验证码");
        String digest = jdbc.queryForObject(
                "SELECT human_verification_digest FROM business_registration_ticket"
                        + " WHERE channel = 'email_code'",
                String.class);
        assertThat(digest).isNull(); // 未启用＝无已验证事实
    }

    @Test
    void 配置开_缺证明拒绝且不发码() throws Exception {
        responseBody.set(successBody("register_request_code"));
        mvc.perform(post("/api/v1/auth/register/email/request-code")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"hv-user@example.com\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("HUMAN_VERIFICATION_REQUIRED"));
        assertThat(mailBox.lastBody()).doesNotContain("验证码");
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_registration_ticket", Integer.class)).isZero();
    }

    @Test
    void 配置开_官方失败与单次使用映射拒绝() throws Exception {
        responseBody.set("{\"success\":false,\"error-codes\":[\"invalid-input-response\"]}");
        mvc.perform(post("/api/v1/auth/register/email/request-code")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"hv-user@example.com\","
                                + "\"human_verification_token\":\"bad-proof\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("HUMAN_VERIFICATION_REQUIRED"));
        assertThat(mailBox.lastBody()).doesNotContain("验证码");
        // 单次使用（官方 timeout-or-duplicate 语义）
        responseBody.set("{\"success\":false,\"error-codes\":[\"timeout-or-duplicate\"]}");
        mvc.perform(post("/api/v1/auth/register/email/request-code")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"hv-user@example.com\","
                                + "\"human_verification_token\":\"dup-proof\"}"))
                .andExpect(status().isBadRequest());
        // 私钥配置错误 → UNAVAILABLE
        responseBody.set("{\"success\":false,\"error-codes\":[\"invalid-input-secret\"]}");
        mvc.perform(post("/api/v1/auth/register/email/request-code")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"hv-user@example.com\","
                                + "\"human_verification_token\":\"any\"}"))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("HUMAN_VERIFICATION_UNAVAILABLE"));
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_registration_ticket", Integer.class)).isZero();
    }

    @Test
    void 配置开_hostname与action绑定拒绝() throws Exception {
        // hostname 与部署标识不符
        responseBody.set("{\"success\":true,\"action\":\"register_request_code\","
                + "\"hostname\":\"other.example.com\",\"challenge_ts\":\""
                + java.time.Instant.now() + "\"}");
        mvc.perform(post("/api/v1/auth/register/email/request-code")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"hv-user@example.com\","
                                + "\"human_verification_token\":\"hn-proof\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("HUMAN_VERIFICATION_REQUIRED"));
        // action 与业务不符
        responseBody.set(successBody("password_reset"));
        mvc.perform(post("/api/v1/auth/register/email/request-code")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"hv-user@example.com\","
                                + "\"human_verification_token\":\"act-proof\"}"))
                .andExpect(status().isBadRequest());
        // 证明过期（challenge_ts 超过 5 分钟）
        responseBody.set("{\"success\":true,\"action\":\"register_request_code\","
                + "\"hostname\":\"it.example.com\",\"challenge_ts\":\""
                + java.time.Instant.now().minusSeconds(600) + "\"}");
        mvc.perform(post("/api/v1/auth/register/email/request-code")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"hv-user@example.com\","
                                + "\"human_verification_token\":\"old-proof\"}"))
                .andExpect(status().isBadRequest());
        assertThat(mailBox.lastBody()).doesNotContain("验证码");
    }

    @Test
    void 配置开_有效证明发码且票据携带摘要_单次使用唯一键兜底() throws Exception {
        responseBody.set(successBody("register_request_code"));
        mvc.perform(post("/api/v1/auth/register/email/request-code")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"hv-user@example.com\","
                                + "\"human_verification_token\":\"good-proof\"}"))
                .andExpect(status().isOk());
        assertThat(mailBox.lastBody()).contains("验证码");
        // 票据携带证明摘要（原文不落库）
        String digest = jdbc.queryForObject(
                "SELECT human_verification_digest FROM business_registration_ticket"
                        + " WHERE channel = 'email_code'",
                String.class);
        assertThat(digest).isEqualTo(
                cn.hutool.crypto.digest.DigestUtil.sha256Hex("good-proof"));
        // 并发重复证明：同摘要（换邮箱避开发送冷却）第二次插入触发 uq_reg_ticket_hv → 显式拒绝
        responseBody.set(successBody("register_request_code"));
        String duplicateStatus = mvc.perform(post("/api/v1/auth/register/email/request-code")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"hv-user2@example.com\","
                                + "\"human_verification_token\":\"good-proof\"}"))
                .andReturn().getResponse().getContentAsString();
        assertThat(duplicateStatus).contains("HUMAN_VERIFICATION_REQUIRED");
        Integer tickets = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_registration_ticket"
                        + " WHERE human_verification_digest = ?",
                Integer.class,
                digest);
        assertThat(tickets).isEqualTo(1);
        // 受控页入口：公开配置仅站点标识/模式，不含私钥
        String page = mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .get("/api/v1/auth/human-verification"))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(page).contains("site-key-it").contains("turnstile");
        assertThat(page).doesNotContain("test-secret-key");
        assertThat(lastReceived.get()).contains("test-secret-key").contains("response=");
    }
}
