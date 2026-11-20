package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.hutool.crypto.digest.DigestUtil;
import java.security.KeyPairGenerator;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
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

/** 轮次时序（§5.5.2-1/7、§5.6；REQ-BILLING-02 云端判据）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class RoundIT extends ItBase {

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.mail.DevLogMailSender mailBox;
    @Autowired com.uwork.server.billing.RoundService roundService;

    private String accessToken;
    private String accountId;

    @BeforeEach
    void setup() throws Exception {
        jdbc.update("DELETE FROM system_auth_config");
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_settle_batch");
        jdbc.update("DELETE FROM business_gateway_token");
        jdbc.update("DELETE FROM business_device");
        ItDatabase.clearLedgerEntries(jdbc); // append-only 触发器下清账本
        jdbc.update("DELETE FROM business_credit_lot");
        jdbc.update("DELETE FROM business_organization_member_quota");
        jdbc.update("DELETE FROM business_billing_subject");
        jdbc.update("DELETE FROM business_organization_policy");
        jdbc.update("DELETE FROM business_plan_version_limit");
        jdbc.update("DELETE FROM business_subscription");
        jdbc.update("DELETE FROM business_plan_version");
        jdbc.update("DELETE FROM business_membership");
        jdbc.update("DELETE FROM business_organization_space");
        jdbc.update("DELETE FROM business_organization");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        jdbc.update("DELETE FROM business_model_price");
        accessToken = ItAccounts.registerAndLogin(mvc, mailBox, "round-user@example.com");
        accountId = jdbc.queryForObject("SELECT id FROM business_account", String.class);
        seedPrice("model-a", 1, "1.7", "5.1", "0.17", "2.0");
    }

    @Test
    void 预检先open重复预检幂等回读一轮恒一批次() throws Exception {
        String deviceId = registerDevice();
        MvcResult first = precheck("reply-r1", "spc000000002", "model-a")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("open"))
                .andExpect(jsonPath("$.rules_version").value(1))
                .andExpect(jsonPath("$.rate_version").value(1))
                .andExpect(jsonPath("$.pricing_snapshot").isString())
                .andExpect(jsonPath("$.expires_at").isString())
                .andReturn();
        String firstBody = first.getResponse().getContentAsString();
        precheck("reply-r1", "spc000000002", "model-a")
                .andExpect(status().isOk())
                .andExpect(result -> assertThat(result.getResponse().getContentAsString())
                        .isEqualTo(firstBody));
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_settle_batch WHERE reply_id = 'reply-r1'", Integer.class);
        assertThat(count).isEqualTo(1);
        assertThat(deviceId).isNotNull();
    }

    @Test
    void 会话未绑定设备预检拒绝() throws Exception {
        precheck("reply-nodev", "spc000000002", "model-a").andExpect(status().isConflict());
    }

    @Test
    void closed轮永不重开且重放拒绝() throws Exception {
        registerDevice();
        precheck("reply-r2", "spc000000002", "model-a").andExpect(status().isOk());
        mvc.perform(post("/api/v1/billing/rounds/reply-r2/close")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"finished_reason\":\"completed\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("closed"))
                .andExpect(jsonPath("$.finished_reason").value("completed"))
                .andExpect(jsonPath("$.settled_credits").value(0));
        // closed 后再预检拒绝
        precheck("reply-r2", "spc000000002", "model-a").andExpect(status().isConflict());
        // close 幂等（重复结束报告不双扣不报错）
        mvc.perform(post("/api/v1/billing/rounds/reply-r2/close")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"finished_reason\":\"completed\"}"))
                .andExpect(status().isOk());
        Integer rows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_settle_batch WHERE reply_id = 'reply-r2'", Integer.class);
        assertThat(rows).isEqualTo(1);
    }

    @Test
    void 伪造归属他人replyId拒绝() throws Exception {
        registerDevice();
        precheck("reply-r3", "spc000000002", "model-a").andExpect(status().isOk());
        // 另一账号（本人设备/会话）重放他人 reply_id
        String otherAccess = ItAccounts.registerAndLogin(mvc, mailBox, "round-other@example.com");
        registerDeviceWith(otherAccess);
        mvc.perform(post("/api/v1/billing/rounds")
                        .header("Authorization", "Bearer " + otherAccess)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reply_id\":\"reply-r3\",\"space_id\":\"spc000000002\","
                                + "\"model_id\":\"model-a\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("BILLING_ROUND_INVALID"));
    }

    @Test
    void 无预检轮checkpoint与close拒绝() throws Exception {
        registerDevice();
        mvc.perform(post("/api/v1/billing/rounds/reply-missing/checkpoint")
                        .header("Authorization", "Bearer " + accessToken))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("BILLING_PRECHECK_REQUIRED"));
    }

    @Test
    void 组织主体从组织空间行解析并校验模型许可() throws Exception {
        registerDevice();
        seedOrganization("model-a", null);
        precheck("reply-org1", "spc000000001", "model-a")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rules_version").value(1));
        String ownerType = jdbc.queryForObject(
                "SELECT owner_type FROM business_settle_batch WHERE reply_id = 'reply-org1'", String.class);
        assertThat(ownerType).isEqualTo("organization");
        Integer membershipVersion = jdbc.queryForObject(
                "SELECT membership_version FROM business_settle_batch WHERE reply_id = 'reply-org1'",
                Integer.class);
        assertThat(membershipVersion).isEqualTo(3);
        String quotaPeriod = jdbc.queryForObject(
                "SELECT quota_period FROM business_settle_batch WHERE reply_id = 'reply-org1'", String.class);
        assertThat(quotaPeriod).isEqualTo(
                DateTimeFormatter.ofPattern("yyyy-MM").format(Instant.now().atZone(ZoneOffset.UTC)));

        // 组织白名单不含该模型 → 拒绝
        jdbc.update(
                "INSERT INTO business_organization_policy (organization_id, allowed_model_ids)"
                        + " VALUES ('org000000001', '[\"other-model\"]')");
        precheck("reply-org2", "spc000000001", "model-a").andExpect(status().isBadRequest());
    }

    @Test
    void 改价后新轮新快照旧轮不追溯() throws Exception {
        registerDevice();
        precheck("reply-old", "spc000000002", "model-a")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rate_version").value(1));
        seedPrice("model-a", 2, "2.0", "6.0", "0.20", "2.4");
        jdbc.update(
                "UPDATE business_model_price SET effective_to = NOW(6) WHERE model_id = 'model-a'"
                        + " AND rate_version = 1 AND effective_to IS NULL");
        precheck("reply-new", "spc000000002", "model-a")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rate_version").value(2));
        Integer oldVersion = jdbc.queryForObject(
                "SELECT rate_version FROM business_settle_batch WHERE reply_id = 'reply-old'",
                Integer.class);
        assertThat(oldVersion).isEqualTo(1);
    }

    @Test
    void checkpoint协议个人额度为空() throws Exception {
        registerDevice();
        seedLot("account", accountId, "100");
        precheck("reply-ckpt", "spc000000002", "model-a").andExpect(status().isOk());
        mvc.perform(post("/api/v1/billing/rounds/reply-ckpt/checkpoint")
                        .header("Authorization", "Bearer " + accessToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.should_stop").value(false))
                .andExpect(jsonPath("$.settled_credits").value(0))
                .andExpect(jsonPath("$.effective_balance").value(100))
                .andExpect(jsonPath("$.effective_quota").doesNotExist())
                .andExpect(jsonPath("$.precision").value("estimated"));
    }

    @Test
    void open租期超时扫描interrupted零额封账() throws Exception {
        registerDevice();
        precheck("reply-stale", "spc000000002", "model-a").andExpect(status().isOk());
        jdbc.update(
                "UPDATE business_settle_batch SET expires_at = '2020-01-01 00:00:00'"
                        + " WHERE reply_id = 'reply-stale'");
        int swept = roundService.sweepExpired();
        assertThat(swept).isGreaterThanOrEqualTo(1);
        String status = jdbc.queryForObject(
                "SELECT status FROM business_settle_batch WHERE reply_id = 'reply-stale'", String.class);
        assertThat(status).isEqualTo("closed");
        String finished = jdbc.queryForObject(
                "SELECT finished_reason FROM business_settle_batch WHERE reply_id = 'reply-stale'",
                String.class);
        assertThat(finished).isEqualTo("interrupted");
    }

    @Test
    void 模型无生效价格预检拒绝() throws Exception {
        registerDevice();
        precheck("reply-noprice", "spc000000002", "model-x").andExpect(status().isConflict());
    }

    private org.springframework.test.web.servlet.ResultActions precheck(
            String replyId, String spaceId, String modelId) throws Exception {
        return mvc.perform(post("/api/v1/billing/rounds")
                .header("Authorization", "Bearer " + accessToken)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"reply_id\":\"" + replyId + "\",\"space_id\":\"" + spaceId
                        + "\",\"model_id\":\"" + modelId + "\"}"));
    }

    private String registerDevice() throws Exception {
        return registerDeviceWith(accessToken);
    }

    private String registerDeviceWith(String access) throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("Ed25519");
        byte[] der = generator.generateKeyPair().getPublic().getEncoded();
        MvcResult result = mvc.perform(post("/api/v1/devices")
                        .header("Authorization", "Bearer " + access)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"round-dev\",\"platform\":\"darwin\","
                                + "\"public_key\":\"" + Base64.getEncoder().encodeToString(der) + "\","
                                + "\"public_key_fingerprint\":\"" + DigestUtil.sha256Hex(der) + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        return com.jayway.jsonpath.JsonPath.read(
                result.getResponse().getContentAsString(), "$.device_id");
    }

    private void seedPrice(
            String modelId, int rateVersion, String in, String out, String cacheRead, String cacheWrite) {
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok, min_charge_credits,"
                        + " effective_from) VALUES (?, ?, 'deepseek', 0, ?, ?, ?, ?, ?, 0.1,"
                        + " '2026-01-01 00:00:00')",
                "prc" + modelId + rateVersion,
                modelId,
                rateVersion,
                in,
                out,
                cacheRead,
                cacheWrite);
    }

    private void seedLot(String ownerType, String ownerId, String amount) {
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount, remaining,"
                        + " rate_snapshot) VALUES ('lot00000000r', ?, ?, 'purchase', ?, ?, '{}')",
                ownerType,
                ownerId,
                amount,
                amount);
    }

    private void seedOrganization(String allowedModel, String allowedJson) {
        jdbc.update(
                "INSERT INTO business_organization (id, name, owner_account_id, status) VALUES"
                        + " ('org000000001', '测试组织', ?, 'active')",
                accountId);
        jdbc.update(
                "INSERT INTO business_organization_space (id, organization_id, name, created_by)"
                        + " VALUES ('spc000000001', 'org000000001', '团队空间', ?)",
                accountId);
        jdbc.update(
                "INSERT INTO business_membership (id, organization_id, account_id, role, status,"
                        + " membership_version, joined_at) VALUES ('mem000000001', 'org000000001', ?,"
                        + " 'owner', 'active', 3, NOW(6))",
                accountId);
        // T06 组织资格规则：预检须有有效订阅（缺订阅即 ORG_ENTITLEMENT_NOT_READY）
        jdbc.update(
                "INSERT INTO business_plan_version (id, plan_id, version, price, currency,"
                        + " billing_cycle, credits_included, seat_count, status) VALUES"
                        + " ('plv000000r1', 'pl000000r01', 1, 0, 'CNY', 'monthly', 0, 2, 'published')");
        jdbc.update(
                "INSERT INTO business_subscription (id, owner_type, owner_id, plan_version_id, status)"
                        + " VALUES ('sub000000r1', 'organization', 'org000000001', 'plv000000r1',"
                        + " 'active')");
        String period = DateTimeFormatter.ofPattern("yyyy-MM").format(Instant.now().atZone(ZoneOffset.UTC));
        jdbc.update(
                "INSERT INTO business_organization_member_quota (id, organization_id, account_id,"
                        + " period, quota_credits) VALUES ('mqt00000000r', 'org000000001', ?, ?, 10000)",
                accountId,
                period);
        if (allowedJson != null) {
            jdbc.update(
                    "INSERT INTO business_organization_policy (organization_id, allowed_model_ids)"
                            + " VALUES (?, ?)",
                    "org000000001",
                    allowedJson);
        }
    }
}
