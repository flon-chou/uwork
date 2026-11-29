package com.uwork.server.it;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import com.uwork.server.identity.device.dao.DeviceRepository;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.security.KeyPairGenerator;
import java.security.SecureRandom;
import java.security.Signature;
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

/** 设备身份协议（§7.14）：Ed25519 公钥＋SHA-256 DER 指纹校验、会话绑定、幂等。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class DeviceIT extends ItBase {

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.identity.device.dao.DeviceRepository devices;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;

    private String accessToken;
    private String publicKeyBase64;
    private String fingerprint;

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
        accessToken = ItAccounts.registerAndLogin(mvc, mailBox, "device-user@example.com");
        KeyPairGenerator generator = KeyPairGenerator.getInstance("Ed25519");
        var keyPair = generator.generateKeyPair();
        byte[] der = keyPair.getPublic().getEncoded();
        publicKeyBase64 = Base64.getEncoder().encodeToString(der);
        fingerprint = cn.hutool.crypto.digest.DigestUtil.sha256Hex(der);
        // 私钥可用性（签名验签自证，非协议逐调用验签——§7.14 性能边界如实披露）
        Signature signature = Signature.getInstance("Ed25519");
        signature.initSign(keyPair.getPrivate(), new SecureRandom());
        signature.update("probe".getBytes());
        signature.sign();
    }

    @Test
    void 指纹与公钥一致通过并落库绑定会话() throws Exception {
        MvcResult result = mvc.perform(post("/api/v1/devices")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"我的MacBook\",\"platform\":\"darwin\","
                                + "\"public_key\":\"" + publicKeyBase64 + "\","
                                + "\"public_key_fingerprint\":\"" + fingerprint.toUpperCase() + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.device_id").isString())
                .andReturn();
        String deviceId =
                com.jayway.jsonpath.JsonPath.read(
                        result.getResponse().getContentAsString(), "$.device_id");
        Integer rows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_device WHERE id = ? AND account_id ="
                        + " (SELECT id FROM business_account LIMIT 1) AND public_key_fingerprint = ?",
                Integer.class,
                deviceId,
                fingerprint);
        assertThat(rows).isEqualTo(1);
        // 公钥本体不落库（DDL 无该列；防指纹/公钥不一致登记面）
        Integer pkColumns = jdbc.queryForObject(
                "SELECT COUNT(*) FROM information_schema.columns WHERE table_name ="
                        + " 'business_device' AND column_name = 'public_key'",
                Integer.class);
        assertThat(pkColumns).isZero();
        // 会话绑定设备（§2.7.1 桌面会话必填）
        String boundDevice = jdbc.queryForObject(
                "SELECT device_id FROM business_auth_session WHERE revoked_at IS NULL"
                        + " ORDER BY created_at DESC LIMIT 1",
                String.class);
        assertThat(boundDevice).isEqualTo(deviceId);
    }

    @Test
    void 指纹与公钥不一致拒绝() throws Exception {
        mvc.perform(post("/api/v1/devices")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"x\",\"platform\":\"darwin\","
                                + "\"public_key\":\"" + publicKeyBase64 + "\","
                                + "\"public_key_fingerprint\":\""
                                + fingerprint.substring(0, 63) + "0" + "\"}"))
                .andExpect(status().isBadRequest());
        Integer count = jdbc.queryForObject("SELECT COUNT(*) FROM business_device", Integer.class);
        assertThat(count).isZero();
    }

    @Test
    void 未登录注册设备401() throws Exception {
        mvc.perform(post("/api/v1/devices")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"x\",\"platform\":\"darwin\","
                                + "\"public_key\":\"" + publicKeyBase64 + "\","
                                + "\"public_key_fingerprint\":\"" + fingerprint + "\"}"))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void 同指纹重复注册幂等回读() throws Exception {
        String first = register();
        String second = register();
        assertThat(second).isEqualTo(first);
        Integer count = jdbc.queryForObject("SELECT COUNT(*) FROM business_device", Integer.class);
        assertThat(count).isEqualTo(1);
    }

    // T03（桌面-4）：吊销设备不自动复活——同指纹注册拒绝、不回读 revoked 行、不新建行
    @Test
    void revokedDeviceFingerprintIsNotResurrected() throws Exception {
        String deviceId = register();
        jdbc.update("UPDATE business_device SET status = 'revoked' WHERE id = ?", deviceId);
        mvc.perform(post("/api/v1/devices")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"dev\",\"platform\":\"darwin\","
                                + "\"public_key\":\"" + publicKeyBase64 + "\","
                                + "\"public_key_fingerprint\":\"" + fingerprint + "\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("DEVICE_REVOKED"));
        // 不新建同指纹行；原行保持 revoked
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_device WHERE public_key_fingerprint = ?",
                Integer.class, fingerprint);
        assertThat(count).isEqualTo(1);
        String status = jdbc.queryForObject(
                "SELECT status FROM business_device WHERE public_key_fingerprint = ?",
                String.class, fingerprint);
        assertThat(status).isEqualTo("revoked");
    }

    @Test
    void 两账号同指纹各查自己的设备行() throws Exception {
        String otherAccess = ItAccounts.registerAndLogin(mvc, mailBox, "same-key-other@example.com");
        KeyPairGenerator generator = KeyPairGenerator.getInstance("Ed25519");
        byte[] der = generator.generateKeyPair().getPublic().getEncoded();
        String sharedFingerprint = cn.hutool.crypto.digest.DigestUtil.sha256Hex(der);
        String deviceA = registerDeviceWithKey(accessToken, "same-key-a", der, sharedFingerprint);
        String deviceB = registerDeviceWithKey(otherAccess, "same-key-b", der, sharedFingerprint);
        String accountA = jdbc.queryForObject(
                "SELECT id FROM business_account WHERE primary_email = ?",
                String.class, "device-user@example.com");
        String accountB = jdbc.queryForObject(
                "SELECT id FROM business_account WHERE primary_email = ?",
                String.class, "same-key-other@example.com");
        assertThat(devices.findByAccountAndFingerprint(accountA, sharedFingerprint).orElseThrow().id())
                .isEqualTo(deviceA);
        assertThat(devices.findByAccountAndFingerprint(accountB, sharedFingerprint).orElseThrow().id())
                .isEqualTo(deviceB);
    }

    private String register() throws Exception {
        return registerDeviceWithKey(accessToken, "dev", Base64.getDecoder().decode(publicKeyBase64), fingerprint);
    }

    private String registerDeviceWithKey(
            String access, String name, byte[] der, String keyFingerprint) throws Exception {
        MvcResult result = mvc.perform(post("/api/v1/devices")
                        .header("Authorization", "Bearer " + access)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"" + name + "\",\"platform\":\"darwin\","
                                + "\"public_key\":\"" + Base64.getEncoder().encodeToString(der) + "\","
                                + "\"public_key_fingerprint\":\"" + keyFingerprint + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        return com.jayway.jsonpath.JsonPath.read(result.getResponse().getContentAsString(), "$.device_id");
    }
}
