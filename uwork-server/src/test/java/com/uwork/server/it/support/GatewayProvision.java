package com.uwork.server.it.support;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.hutool.crypto.digest.DigestUtil;
import com.uwork.server.common.PasswordHasher;
import com.uwork.server.common.ShortId;
import java.security.KeyPairGenerator;
import java.util.Base64;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

/** 网关链 IT 共享开通设施：账号→设备→网关令牌→价格→渠道→批次→预检。 */
public final class GatewayProvision {

    private static final String IT_PASSWORD = "it-pass-phrase";

    private GatewayProvision() {}

    public record Provisioned(String accessToken, String gatewayToken) {}

    public static String bootstrapOperator(MockMvc mvc, JdbcTemplate jdbc) throws Exception {
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_account WHERE primary_email = 'super@uwork.io'",
                Integer.class);
        if (count == null || count == 0) {
            jdbc.update(
                    "INSERT INTO business_account (id, primary_email, email_verified_at, password_hash,"
                            + " display_name, platform_role, status) VALUES ('ops000000001', 'super@uwork.io',"
                            + " NOW(6), ?, '平台运营', 'operator', 'active')",
                    PasswordHasher.encode("UWork@2026"));
        }
        MvcResult result = mvc.perform(post("/api/v1/admin/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"super@uwork.io\",\"password\":\"UWork@2026\"}"))
                .andExpect(status().isOk())
                .andReturn();
        return com.jayway.jsonpath.JsonPath.read(
                result.getResponse().getContentAsString(), "$.access_token");
    }

    public static String seedAccountAndLogin(MockMvc mvc, JdbcTemplate jdbc, String email) throws Exception {
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_account WHERE primary_email = ?", Integer.class, email);
        if (count == null || count == 0) {
            jdbc.update(
                    "INSERT INTO business_account (id, primary_email, email_verified_at, password_hash,"
                            + " display_name, status) VALUES (?, ?, NOW(6), ?, ?, 'active')",
                    ShortId.next(),
                    email,
                    PasswordHasher.encode(IT_PASSWORD),
                    "IT用户");
        }
        return com.uwork.server.it.ItAccounts.loginEmail(mvc, email);
    }

    public static Provisioned registerLoginDeviceToken(MockMvc mvc, JdbcTemplate jdbc,
            com.uwork.server.platform.mail.manager.DevLogMailSender mailBox, String email) throws Exception {
        String access = seedAccountAndLogin(mvc, jdbc, email);
        String gatewayToken = issueGatewayToken(mvc, jdbc, access);
        return new Provisioned(access, gatewayToken);
    }

    public static String issueGatewayToken(MockMvc mvc, JdbcTemplate jdbc, String access) throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("Ed25519");
        byte[] der = generator.generateKeyPair().getPublic().getEncoded();
        MvcResult deviceResult = mvc.perform(post("/api/v1/devices")
                        .header("Authorization", "Bearer " + access)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"it-dev\",\"platform\":\"darwin\",\"public_key\":\""
                                + Base64.getEncoder().encodeToString(der)
                                + "\",\"public_key_fingerprint\":\"" + DigestUtil.sha256Hex(der) + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        String deviceId = com.jayway.jsonpath.JsonPath.read(
                deviceResult.getResponse().getContentAsString(), "$.device_id");
        MvcResult tokenResult = mvc.perform(post("/api/v1/gateway-tokens")
                        .header("Authorization", "Bearer " + access)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"device_id\":\"" + deviceId + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        return com.jayway.jsonpath.JsonPath.read(
                tokenResult.getResponse().getContentAsString(), "$.token");
    }

    public static void seedPrice(JdbcTemplate jdbc, double minCharge) {
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok, min_charge_credits,"
                        + " effective_from) VALUES ('prc00000000z', 'deepseek-chat', 'deepseek', 1, 1,"
                        + " 1.7, 5.1, 0.17, 2.0, " + minCharge + ", '2026-01-01 00:00:00')");
        jdbc.update(
                "INSERT INTO business_provider_price (id, provider, model_id, currency,"
                        + " input_per_mtok, output_per_mtok, cache_read_per_mtok, cache_write_per_mtok,"
                        + " effective_from) VALUES ('ppr00000000z', 'deepseek', 'deepseek-chat', 'USD',"
                        + " 0.27, 1.1, 0.027, 0.27, '2026-01-01 00:00:00')"
                        + " ON DUPLICATE KEY UPDATE effective_from = VALUES(effective_from)");
        seedOverlay(jdbc, "deepseek-chat");
    }

    /** 预检就绪夹具：真实元数据模型＋启用目录＋供应商成本；不提供可发送的上游密钥。 */
    public static void seedReadinessFixture(JdbcTemplate jdbc, String modelId) {
        jdbc.update(
                "INSERT INTO business_model_channel (id, name, provider, api_key_cipher,"
                        + " model_catalog, status) VALUES (?, 'readiness-channel', 'deepseek', X'01',"
                        + " ?, 'active') ON DUPLICATE KEY UPDATE model_catalog = VALUES(model_catalog),"
                        + " status = 'active', provider = 'deepseek'",
                String.format("chn%08x", modelId.hashCode()),
                "[{\"model_id\":\"" + modelId + "\",\"upstream_model_id\":\"" + modelId + "\"}]");
        jdbc.update(
                "INSERT INTO business_provider_price (id, provider, model_id, currency,"
                        + " input_per_mtok, output_per_mtok, cache_read_per_mtok, cache_write_per_mtok,"
                        + " effective_from) VALUES (?, 'deepseek', ?, 'USD', 0.27, 1.1, 0.027, 0.27,"
                        + " '2026-01-01 00:00:00') ON DUPLICATE KEY UPDATE"
                        + " effective_from = VALUES(effective_from)",
                ShortId.next(), modelId);
        seedOverlay(jdbc, modelId);
    }

    public static void seedOverlay(JdbcTemplate jdbc, String modelId) {
        jdbc.update(
                "INSERT INTO business_model_overlay (model_id, is_available, default_level)"
                        + " VALUES (?, 1, 'high')"
                        + " ON DUPLICATE KEY UPDATE is_available = 1, default_level = 'high'",
                modelId);
    }

    public static void seedChannel(MockMvc mvc, JdbcTemplate jdbc, String operatorToken,
            String baseUrl) throws Exception {
        seedChannel(mvc, jdbc, operatorToken, baseUrl, "openai");
    }

    public static void seedChannel(
            MockMvc mvc, JdbcTemplate jdbc, String operatorToken, String baseUrl, String protocol)
            throws Exception {
        seedChannel(mvc, jdbc, operatorToken, "deepseek", baseUrl, protocol);
    }

    public static void seedChannel(
            MockMvc mvc, JdbcTemplate jdbc, String operatorToken, String provider, String baseUrl,
            String protocol) throws Exception {
        MvcResult created = mvc.perform(post("/api/v1/admin/channels")
                        .header("Authorization", "Bearer " + operatorToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"it-channel\",\"provider\":\"" + provider
                                + "\",\"api_key\":\"sk-z\",\"custom_base_url\":\"" + baseUrl
                                + "\",\"custom_protocol\":\"" + protocol + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        String channelId = com.jayway.jsonpath.JsonPath.read(
                created.getResponse().getContentAsString(), "$.id");
        jdbc.update(
                "INSERT INTO business_provider_price (id, provider, model_id, currency,"
                        + " input_per_mtok, output_per_mtok, cache_read_per_mtok,"
                        + " cache_write_per_mtok, effective_from) VALUES (?, ?, 'deepseek-chat',"
                        + " 'USD', 0.27, 1.1, 0.027, 0.27, '2026-01-01 00:00:00')"
                        + " ON DUPLICATE KEY UPDATE effective_from = VALUES(effective_from)",
                ShortId.next(), provider);
        mvc.perform(post("/api/v1/admin/channels/" + channelId + "/models")
                        .header("Authorization", "Bearer " + operatorToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"models\":[{\"model_id\":\"deepseek-chat\","
                                + "\"upstream_model_id\":\"deepseek-chat-upstream\"}]}"))
                .andExpect(status().isOk());
    }

    public static void seedLot(JdbcTemplate jdbc, String id, String ownerType, String ownerId, String amount,
            boolean withGrantEntry) {
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount, remaining,"
                        + " rate_snapshot) VALUES (?, ?, ?, 'purchase', ?, ?, '{}')",
                id,
                ownerType,
                ownerId,
                amount,
                amount);
        if (withGrantEntry) {
            jdbc.update(
                    "INSERT INTO business_credit_ledger_entry (lot_id, owner_type, owner_id, entry_type,"
                            + " delta, balance_after, ref_type, ref_id, rate_version, idempotency_key)"
                            + " VALUES (?, ?, ?, 'grant', ?, ?, 'seed', ?, 1, ?)",
                    id,
                    ownerType,
                    ownerId,
                    amount,
                    amount,
                    id,
                    "seed:" + id);
        }
    }

    /** 预检（§5.6 2026-11-29 登记：session_id 必填；model_id 固定 deepseek-chat IT 夹具）。 */
    public static void precheck(
            MockMvc mvc, String access, String replyId, String sessionId, String spaceId)
            throws Exception {
        mvc.perform(post("/api/v1/billing/rounds")
                        .header("Authorization", "Bearer " + access)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reply_id\":\"" + replyId + "\",\"session_id\":\"" + sessionId
                                + "\",\"space_id\":\"" + spaceId
                                + "\",\"model_id\":\"deepseek-chat\"}"))
                .andExpect(status().isOk());
    }
}
