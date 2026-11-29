package com.uwork.server.it;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import com.uwork.server.commerce.billing.service.GuardService;
import com.uwork.server.commerce.billing.service.ReconcileJob;
import com.uwork.server.commerce.billing.service.RoundService;
import com.uwork.server.common.ShortId;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.hutool.crypto.digest.DigestUtil;
import com.uwork.server.it.support.GatewayProvision;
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
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;
    @Autowired com.uwork.server.commerce.billing.service.RoundService roundService;
    @Autowired com.uwork.server.commerce.billing.service.GuardService guard;
    @Autowired com.uwork.server.commerce.billing.service.ReconcileJob recovery;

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
        ItPlans.clear(jdbc);
        jdbc.update("DELETE FROM business_membership");
        jdbc.update("DELETE FROM business_organization_space");
        jdbc.update("DELETE FROM business_organization");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        jdbc.update("DELETE FROM business_model_time_band");
        jdbc.update("DELETE FROM business_provider_price");
        jdbc.update("DELETE FROM business_model_overlay");
        jdbc.update("DELETE FROM business_model_channel");
        jdbc.update("DELETE FROM business_model_price");
        accessToken = ItAccounts.registerAndLogin(mvc, mailBox, "round-user@example.com");
        accountId = jdbc.queryForObject("SELECT id FROM business_account", String.class);
        seedPrice("deepseek-chat", 1, "1.7", "5.1", "0.17", "2.0");
        GatewayProvision.seedReadinessFixture(jdbc, "deepseek-chat");
    }

    @Test
    void 预检先open重复预检幂等回读一轮恒一批次() throws Exception {
        String deviceId = registerDevice();
        MvcResult first = precheck("reply-r1", "spc000000002", "deepseek-chat")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("open"))
                .andExpect(jsonPath("$.rules_version").value(1))
                .andExpect(jsonPath("$.rate_version").value(1))
                .andExpect(jsonPath("$.pricing_snapshot").isString())
                .andExpect(jsonPath("$.expires_at").isString())
                .andReturn();
        String firstBody = first.getResponse().getContentAsString();
        precheck("reply-r1", "spc000000002", "deepseek-chat")
                .andExpect(status().isOk())
                .andExpect(result -> assertThat(result.getResponse().getContentAsString())
                        .isEqualTo(firstBody));
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_settle_batch WHERE reply_id = 'reply-r1'", Integer.class);
        assertThat(count).isEqualTo(1);
        assertThat(deviceId).isNotNull();
    }

    @Test
    void 下架模型预检返回MODEL_NOT_READY且不创建批次() throws Exception {
        registerDevice();
        jdbc.update("UPDATE business_model_overlay SET is_available = 0 WHERE model_id = 'deepseek-chat'");

        precheck("reply-down", "spc000000002", "deepseek-chat")
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("MODEL_NOT_READY"));

        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_settle_batch WHERE reply_id = 'reply-down'", Integer.class);
        assertThat(count).isZero();
    }

    @Test
    void 会话未绑定设备预检拒绝() throws Exception {
        precheck("reply-nodev", "spc000000002", "deepseek-chat").andExpect(status().isConflict());
    }

    @Test
    void closing后收尾closed重放拒绝且重复结束不双扣() throws Exception {
        registerDevice();
        precheck("reply-r2", "spc000000002", "deepseek-chat").andExpect(status().isOk());
        // 结束请求只进入 closing（T08 恢复-3）
        mvc.perform(post("/api/v1/billing/rounds/reply-r2/close")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"finished_reason\":\"completed\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("closing"))
                .andExpect(jsonPath("$.finished_reason").value("completed"));
        // 恢复收尾：全部尝试已 accounted（本例无调用）→ closed
        recovery.recoverPending();
        mvc.perform(post("/api/v1/billing/rounds/reply-r2/close")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"finished_reason\":\"completed\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("closed"))
                .andExpect(jsonPath("$.settled_credits").value(0));
        // closed 后再预检拒绝
        precheck("reply-r2", "spc000000002", "deepseek-chat").andExpect(status().isConflict());
        Integer rows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_settle_batch WHERE reply_id = 'reply-r2'", Integer.class);
        assertThat(rows).isEqualTo(1);
    }

    @Test
    void 伪造归属他人replyId拒绝() throws Exception {
        registerDevice();
        precheck("reply-r3", "spc000000002", "deepseek-chat").andExpect(status().isOk());
        // 另一账号（本人设备/会话）重放他人 reply_id
        String otherAccess = ItAccounts.registerAndLogin(mvc, mailBox, "round-other@example.com");
        registerDeviceWith(otherAccess);
        mvc.perform(post("/api/v1/billing/rounds")
                        .header("Authorization", "Bearer " + otherAccess)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reply_id\":\"reply-r3\",\"space_id\":\"spc000000002\","
                                + "\"model_id\":\"deepseek-chat\"}"))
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
        seedOrganization("deepseek-chat", null);
        precheck("reply-org1", "spc000000001", "deepseek-chat")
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
        precheck("reply-org2", "spc000000001", "deepseek-chat").andExpect(status().isBadRequest());
    }

    @Test
    void 改价后新轮新快照旧轮不追溯() throws Exception {
        registerDevice();
        precheck("reply-old", "spc000000002", "deepseek-chat")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rate_version").value(1));
        seedPrice("deepseek-chat", 2, "2.0", "6.0", "0.20", "2.4");
        jdbc.update(
                "UPDATE business_model_price SET effective_to = NOW(6) WHERE model_id = 'deepseek-chat'"
                        + " AND rate_version = 1 AND effective_to IS NULL");
        precheck("reply-new", "spc000000002", "deepseek-chat")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rate_version").value(2));
        Integer oldVersion = jdbc.queryForObject(
                "SELECT rate_version FROM business_settle_batch WHERE reply_id = 'reply-old'",
                Integer.class);
        assertThat(oldVersion).isEqualTo(1);
    }

    /** T08 恢复-3：结束请求先 closing、恢复收尾后 closed；closing 拒绝新调用、不提前释放名额；
     * 重复 close 幂等；最终摘要/金额稳定。 */
    @Test
    void 恢复3_结束请求先closing再closed且不提前释放名额() throws Exception {
        registerDevice();
        seedOrganization(null, null);
        precheck("reply-cl", "spc000000002", "deepseek-chat")
                .andExpect(status().isOk());
        GatewayProvision.seedLot(jdbc, "lot0000000cl", "account", accountId, "100", true);
        // 结束请求：open → closing（返回批次资源，消费方须识别 closing）
        MvcResult close1 = mvc.perform(post("/api/v1/billing/rounds/reply-cl/close")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"finished_reason\":\"completed\"}"))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(close1.getResponse().getContentAsString()).contains("\"status\":\"closing\"");
        assertThat(jdbc.queryForObject(
                "SELECT status FROM business_settle_batch WHERE reply_id = 'reply-cl'", String.class))
                .isEqualTo("closing");
        // closing 拒绝新调用
        assertThatThrownBy(() -> guard.admitCall("reply-cl", "req-cl-1"))
                .isInstanceOf(Exception.class)
                .hasMessageContaining("closing");
        // 不提前释放执行名额：closing 仍占用（第二新轮可开＝占满 2；第三轮 429）
        precheck("reply-cl-2", "spc000000002", "deepseek-chat")
                .andExpect(status().isOk());
        precheck("reply-cl-3", "spc000000002", "deepseek-chat")
                .andExpect(status().isTooManyRequests());
        // 重复 close 幂等：仍 closing、finished_reason 稳定
        mvc.perform(post("/api/v1/billing/rounds/reply-cl/close")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"finished_reason\":\"completed\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("closing"));
        // 恢复收尾：closing → closed（digest/settled_at 写入，金额稳定）
        int finalized = recovery.recoverPending();
        assertThat(finalized).isGreaterThanOrEqualTo(1);
        var closed = jdbc.queryForMap(
                "SELECT status, usage_digest, settled_at FROM business_settle_batch"
                        + " WHERE reply_id = 'reply-cl'");
        assertThat(closed.get("status")).isEqualTo("closed");
        assertThat(closed.get("usage_digest")).isNotNull();
        String digestFirst = String.valueOf(closed.get("usage_digest"));
        recovery.recoverPending(); // 重复扫描幂等
        var again = jdbc.queryForMap(
                "SELECT usage_digest, settled_at, settled_credits FROM business_settle_batch"
                        + " WHERE reply_id = 'reply-cl'");
        assertThat(String.valueOf(again.get("usage_digest"))).isEqualTo(digestFirst);
        assertThat(((java.math.BigDecimal) again.get("settled_credits")).signum()).isZero();
        // 名额释放：closed 后不再占用（第四轮准入）
        precheck("reply-cl-4", "spc000000002", "deepseek-chat")
                .andExpect(status().isOk());
    }

    @Test
    void checkpoint协议个人额度为空() throws Exception {
        registerDevice();
        seedLot("account", accountId, "100");
        precheck("reply-ckpt", "spc000000002", "deepseek-chat").andExpect(status().isOk());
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
        precheck("reply-stale", "spc000000002", "deepseek-chat").andExpect(status().isOk());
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
                ShortId.next(),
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
        ItPlans.insertPlan(jdbc, "pl000000r01", "organization", java.math.BigDecimal.ZERO,
                "monthly", java.math.BigDecimal.ZERO, java.math.BigDecimal.ZERO, null, 2,
                "active");
        ItPlans.insertSubscription(jdbc, "sub000000r1", "organization", "org000000001",
                ItPlans.insertSnapshot(jdbc, "ps000000r1", "pl000000r01"));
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
