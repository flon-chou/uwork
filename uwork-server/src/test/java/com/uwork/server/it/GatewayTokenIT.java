package com.uwork.server.it;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.hutool.crypto.digest.DigestUtil;
import com.uwork.server.identity.device.service.GatewayTokenAuthenticator;
import java.security.KeyPairGenerator;
import java.util.Base64;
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

/** 网关令牌（§6.5.1/§6.9）：一次性回显、库中仅哈希、多设备互不干扰、吊销即时生效。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class GatewayTokenIT extends ItBase {

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;
    @Autowired com.uwork.server.identity.device.service.GatewayTokenAuthenticator authenticator;

    private String accessToken;

    @BeforeEach
    void setup() throws Exception {
        jdbc.update("DELETE FROM system_auth_config");
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_gateway_token");
        jdbc.update("DELETE FROM business_device");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        accessToken = ItAccounts.registerAndLogin(mvc, mailBox, "token-user@example.com");
    }

    @Test
    void 签发回显一次库中仅哈希() throws Exception {
        String deviceId = registerDevice("dev-1");
        MvcResult result = mvc.perform(post("/api/v1/gateway-tokens")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"device_id\":\"" + deviceId + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").isString())
                .andExpect(jsonPath("$.device_id").value(deviceId))
                .andExpect(jsonPath("$.token").isString())
                .andReturn();
        String token = com.jayway.jsonpath.JsonPath.read(
                result.getResponse().getContentAsString(), "$.token");

        String storedHash = jdbc.queryForObject(
                "SELECT token_hash FROM business_gateway_token WHERE device_id = ?", String.class, deviceId);
        assertThat(storedHash).isEqualTo(DigestUtil.sha256Hex(token));
        assertThat(storedHash).isNotEqualTo(token);
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_gateway_token", Integer.class);
        assertThat(count).isEqualTo(1);
    }

    @Test
    void 网关令牌鉴权解析设备与账号() throws Exception {
        String deviceId = registerDevice("auth-dev");
        String token = issue(deviceId);
        String accountId = jdbc.queryForObject("SELECT id FROM business_account", String.class);

        GatewayTokenAuthenticator.Device device = authenticator.authenticate(token);

        assertThat(device.accountId()).isEqualTo(accountId);
        assertThat(device.deviceId()).isEqualTo(deviceId);
    }

    @Test
    void 多设备重复签发互不干扰() throws Exception {
        String deviceA = registerDevice("dev-a");
        String secondAccess = ItAccounts.loginEmail(mvc, "token-user@example.com");
        String deviceB = registerDeviceWith(secondAccess, "dev-b");
        String tokenA = issue(deviceA);
        String tokenB = issueWith(secondAccess, deviceB);
        assertThat(tokenA).isNotEqualTo(tokenB);
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_gateway_token", Integer.class);
        assertThat(count).isEqualTo(2);
    }

    @Test
    void 会话绑定设备A请求设备B拒绝且不写令牌() throws Exception {
        String deviceA = registerDevice("dev-a");
        String deviceB = registerDevice("dev-b");
        mvc.perform(post("/api/v1/gateway-tokens")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"device_id\":\"" + deviceB + "\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("GATEWAY_TOKEN_INVALID"));
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_gateway_token", Integer.class);
        assertThat(count).isZero();
        assertThat(deviceA).isNotEqualTo(deviceB);
    }

    @Test
    void 吊销即时生效行级断言() throws Exception {
        String deviceId = registerDevice("dev-2");
        MvcResult result = mvc.perform(post("/api/v1/gateway-tokens")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"device_id\":\"" + deviceId + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        String id = com.jayway.jsonpath.JsonPath.read(
                result.getResponse().getContentAsString(), "$.id");

        mvc.perform(delete("/api/v1/gateway-tokens/" + id)
                        .header("Authorization", "Bearer " + accessToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("revoked"));
        // 再吊销幂等
        mvc.perform(delete("/api/v1/gateway-tokens/" + id)
                        .header("Authorization", "Bearer " + accessToken))
                .andExpect(status().isOk());
        String status = jdbc.queryForObject(
                "SELECT status FROM business_gateway_token WHERE id = ?", String.class, id);
        assertThat(status).isEqualTo("revoked");
        // 吊销后行存在 revoked_at
        java.sql.Timestamp revokedAt = jdbc.queryForObject(
                "SELECT revoked_at FROM business_gateway_token WHERE id = ?",
                java.sql.Timestamp.class,
                id);
        assertThat(revokedAt).isNotNull();
    }

    @Test
    void 为他人设备签发被拒() throws Exception {
        // 另一账号注册设备
        String otherAccess = ItAccounts.registerAndLogin(mvc, mailBox, "other-user@example.com");
        String otherDevice = registerDeviceWith(otherAccess, "other-dev");
        mvc.perform(post("/api/v1/gateway-tokens")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"device_id\":\"" + otherDevice + "\"}"))
                .andExpect(status().isForbidden());
    }

    private String registerDevice(String name) throws Exception {
        return registerDeviceWith(accessToken, name);
    }

    private String registerDeviceWith(String access, String name) throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("Ed25519");
        byte[] der = generator.generateKeyPair().getPublic().getEncoded();
        MvcResult result = mvc.perform(post("/api/v1/devices")
                        .header("Authorization", "Bearer " + access)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"" + name + "\",\"platform\":\"darwin\","
                                + "\"public_key\":\"" + Base64.getEncoder().encodeToString(der) + "\","
                                + "\"public_key_fingerprint\":\"" + DigestUtil.sha256Hex(der) + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        return com.jayway.jsonpath.JsonPath.read(
                result.getResponse().getContentAsString(), "$.device_id");
    }

    private String issue(String deviceId) throws Exception {
        return issueWith(accessToken, deviceId);
    }

    private String issueWith(String access, String deviceId) throws Exception {
        MvcResult result = mvc.perform(post("/api/v1/gateway-tokens")
                        .header("Authorization", "Bearer " + access)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"device_id\":\"" + deviceId + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        return com.jayway.jsonpath.JsonPath.read(result.getResponse().getContentAsString(), "$.token");
    }
}
