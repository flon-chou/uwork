package com.uwork.server.it;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;

/** 登录态鉴权基建（Task 5）：无/伪/过期 Bearer、会话吊销、policy_version 漂移各 401。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class SessionAuthIT extends ItBase {

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;

    private String accessToken;

    @BeforeEach
    void setup() throws Exception {
        jdbc.update("DELETE FROM system_auth_config");
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        accessToken = ItAccounts.registerAndLogin(mvc, mailBox, "session-auth@example.com");
    }

    @Test
    void 无Bearer与伪Bearer与过期会话各401() throws Exception {
        mvc.perform(get("/api/v1/models")).andExpect(status().isUnauthorized());
        mvc.perform(get("/api/v1/models").header("Authorization", "Bearer not-a-jwt"))
                .andExpect(status().isUnauthorized());
        mvc.perform(get("/api/v1/models").header("Authorization", "Basic dXNlcjpwYXNz"))
                .andExpect(status().isUnauthorized());

        // 有效 access 通过
        mvc.perform(get("/api/v1/models").header("Authorization", "Bearer " + accessToken))
                .andExpect(status().isOk());

        // 会话过期（行级过期）：旧 access 拒绝
        jdbc.update("UPDATE business_auth_session SET expires_at = '2020-01-01 00:00:00'");
        mvc.perform(get("/api/v1/models").header("Authorization", "Bearer " + accessToken))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void 会话吊销后旧access拒绝() throws Exception {
        jdbc.update("UPDATE business_auth_session SET revoked_at = NOW(6)");
        mvc.perform(get("/api/v1/models").header("Authorization", "Bearer " + accessToken))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void 改密后policy_version漂移旧access拒绝() throws Exception {
        mvc.perform(get("/api/v1/models").header("Authorization", "Bearer " + accessToken))
                .andExpect(status().isOk());
        // 模拟改密/安全策略升级：账号 policy_version+1，旧 access 携带旧版本 → 拒绝
        jdbc.update("UPDATE business_account SET policy_version = policy_version + 1");
        mvc.perform(get("/api/v1/models").header("Authorization", "Bearer " + accessToken))
                .andExpect(status().isUnauthorized());
    }
}
