package com.uwork.server.it.support;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.hutool.crypto.digest.DigestUtil;
import java.security.KeyPairGenerator;
import java.util.Base64;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

/** 网关链 IT 共享开通设施：账号→设备→网关令牌→价格→渠道→批次→预检。 */
public final class GatewayProvision {

    private GatewayProvision() {}

    public record Provisioned(String accessToken, String gatewayToken) {}

    public static Provisioned registerLoginDeviceToken(MockMvc mvc, JdbcTemplate jdbc,
            com.uwork.server.mail.DevLogMailSender mailBox, String email) throws Exception {
        String access = com.uwork.server.it.ItAccounts.registerAndLogin(mvc, mailBox, email);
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
                        + " effective_from) VALUES ('prc00000000z', 'model-a', 'deepseek', 1, 1,"
                        + " 1.7, 5.1, 0.17, 2.0, " + minCharge + ", '2026-01-01 00:00:00')");
        // T05：供应商成本行（逐尝试冻结成本快照的种子；provider 与 seedChannel 对齐）
        jdbc.update(
                "INSERT INTO business_provider_price (id, provider, model_id, currency,"
                        + " input_per_mtok, output_per_mtok, cache_read_per_mtok, cache_write_per_mtok,"
                        + " effective_from) VALUES ('ppr00000000z', 'deepseek', 'model-a', 'USD',"
                        + " 0.27, 1.1, 0.027, 0.27, '2026-01-01 00:00:00')"
                        + " ON DUPLICATE KEY UPDATE effective_from = VALUES(effective_from)");
    }

    public static void seedChannel(MockMvc mvc, String operatorToken, String baseUrl) throws Exception {
        mvc.perform(post("/api/v1/admin/channels")
                        .header("Authorization", "Bearer " + operatorToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"z-primary\",\"provider\":\"deepseek\",\"base_url\":\""
                                + baseUrl + "\",\"api_key\":\"sk-z\",\"retry_policy\":{\"max_retries\":0},"
                                + "\"param_mapping\":{\"passthrough_fields\":[\"model\",\"messages\","
                                + "\"stream\",\"enable_thinking\",\"thinking_budget\",\"reasoning_effort\"]},"
                                + "\"model_catalog\":[{\"model_id\":\"model-a\","
                                + "\"upstream_model_id\":\"model-a-upstream\"}]}"))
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

    public static void precheck(MockMvc mvc, String access, String replyId, String spaceId) throws Exception {
        mvc.perform(post("/api/v1/billing/rounds")
                        .header("Authorization", "Bearer " + access)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reply_id\":\"" + replyId + "\",\"space_id\":\"" + spaceId
                                + "\",\"model_id\":\"model-a\"}"))
                .andExpect(status().isOk());
    }
}
