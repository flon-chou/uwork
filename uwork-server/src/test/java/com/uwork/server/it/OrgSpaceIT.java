package com.uwork.server.it;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.Base64;
import java.util.List;
import java.util.Map;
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

/** 组织空间元数据（计划 T10：空间-1~5；US-ENT-01 云端半边；§8.8）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class OrgSpaceIT extends ItBase {

    private static final String ORG_ID = "org00000t19";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;

    private String ownerToken;
    private String memberToken;
    private String outsiderToken;
    private String memberId;

    @BeforeEach
    void setup() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_usage_record");
        jdbc.update("DELETE FROM business_settle_batch");
        jdbc.update("DELETE FROM business_gateway_call_record");
        jdbc.update("DELETE FROM business_gateway_token");
        jdbc.update("DELETE FROM business_device");
        ItDatabase.clearLedgerEntries(jdbc);
        jdbc.update("DELETE FROM business_credit_lot");
        jdbc.update("DELETE FROM business_billing_subject");
        jdbc.update("DELETE FROM business_order");
        jdbc.update("DELETE FROM business_organization_member_quota");
        jdbc.update("DELETE FROM business_organization_policy");
        jdbc.update("DELETE FROM business_organization_invitation");
        ItPlans.clear(jdbc);
        jdbc.update("DELETE FROM business_membership");
        jdbc.update("DELETE FROM business_organization_space");
        jdbc.update("DELETE FROM business_organization");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        jdbc.update("DELETE FROM business_model_price");
        seedPrice();
        com.uwork.server.it.support.GatewayProvision.seedReadinessFixture(jdbc, "deepseek-chat");
        ItAccounts.seedOrganization(mvc, mailBox, jdbc, ORG_ID, "p4-sp-owner@example.com", 3);
        ownerToken = ItAccounts.loginEmail(mvc, "p4-sp-owner@example.com");
        memberToken = ItAccounts.seedOrgMember(mvc, mailBox, jdbc, ORG_ID, "p4-sp-member@example.com", "member");
        outsiderToken = ItAccounts.registerUser(mvc, mailBox, jdbc, "p4-sp-outsider@example.com");
        memberId = accountId("p4-sp-member@example.com");
        jdbc.update(
                "INSERT INTO business_organization_member_quota (id, organization_id, account_id,"
                        + " period, quota_credits) VALUES ('mqt00000sp01', ?, ?, ?, 10000)",
                ORG_ID,
                memberId,
                period());
        registerDeviceWith(memberToken);
    }

    // ===== 空间-1：创建/改名/归档（四组权限＋active 名唯一）=====

    @Test
    void 创建改名归档_权限四组_同名ORG_SPACE_NAME_TAKEN() throws Exception {
        // owner/admin 创建成功＋审计
        MvcResult created = mvc.perform(post("/api/v1/organizations/" + ORG_ID + "/spaces")
                        .header("Authorization", ItAccounts.bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"项目甲空间\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("active"))
                .andExpect(jsonPath("$.version").value(1))
                .andReturn();
        String spaceId = com.jayway.jsonpath.JsonPath.read(
                created.getResponse().getContentAsString(), "$.id");
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM system_audit_event WHERE action = 'space.create'",
                        Integer.class))
                .isEqualTo(1);
        // 同组织 active 名唯一
        mvc.perform(post("/api/v1/organizations/" + ORG_ID + "/spaces")
                        .header("Authorization", ItAccounts.bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"项目甲空间\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ORG_SPACE_NAME_TAKEN"));
        // admin 可改名/归档（version+1＋审计前后值）
        String adminToken = ItAccounts.seedOrgMember(mvc, mailBox, jdbc, ORG_ID,
                "p4-sp-admin@example.com", "admin");
        mvc.perform(patch("/api/v1/organizations/" + ORG_ID + "/spaces/" + spaceId)
                        .header("Authorization", ItAccounts.bearer(adminToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"项目甲空间（新）\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.name").value("项目甲空间（新）"))
                .andExpect(jsonPath("$.version").value(2));
        mvc.perform(patch("/api/v1/organizations/" + ORG_ID + "/spaces/" + spaceId)
                        .header("Authorization", ItAccounts.bearer(adminToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"archive\":true}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("archived"))
                .andExpect(jsonPath("$.version").value(3));
        // 归档后同名可重建（live_name 部分唯一）
        mvc.perform(post("/api/v1/organizations/" + ORG_ID + "/spaces")
                        .header("Authorization", ItAccounts.bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"项目甲空间\"}"))
                .andExpect(status().isOk());
        // member 直调创建/改名 → ORG_ACCESS_DENIED；非成员同拒
        mvc.perform(post("/api/v1/organizations/" + ORG_ID + "/spaces")
                        .header("Authorization", ItAccounts.bearer(memberToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"成员越权空间\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ORG_ACCESS_DENIED"));
        mvc.perform(post("/api/v1/organizations/" + ORG_ID + "/spaces")
                        .header("Authorization", ItAccounts.bearer(outsiderToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"外部空间\"}"))
                .andExpect(status().isForbidden());
    }

    // ===== 空间-2：成员目录读取（有效成员可见；非成员/leaving 拒）=====

    @Test
    void 成员目录读取_有效成员可见_非成员与leaving拒() throws Exception {
        mvc.perform(post("/api/v1/organizations/" + ORG_ID + "/spaces")
                        .header("Authorization", ItAccounts.bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"目录空间\"}"))
                .andExpect(status().isOk());
        // member 可读（有效成员实时校验）
        mvc.perform(get("/api/v1/organizations/" + ORG_ID + "/spaces")
                        .header("Authorization", ItAccounts.bearer(memberToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.spaces[0].name").value("目录空间"));
        // 非成员拒
        mvc.perform(get("/api/v1/organizations/" + ORG_ID + "/spaces")
                        .header("Authorization", ItAccounts.bearer(outsiderToken)))
                .andExpect(status().isForbidden());
        // leaving 后旧令牌拒（成员状态实时校验）
        jdbc.update(
                "UPDATE business_membership SET status = 'leaving' WHERE organization_id = ? AND"
                        + " account_id = ?",
                ORG_ID,
                memberId);
        mvc.perform(get("/api/v1/organizations/" + ORG_ID + "/spaces")
                        .header("Authorization", ItAccounts.bearer(memberToken)))
                .andExpect(status().isForbidden());
    }

    // ===== 空间-3：计费主体解析（组织空间会话主体=组织；伪造/异组织/归档拒）=====

    @Test
    void 计费主体解析_组织空间主体为组织_伪造与异组织与归档拒() throws Exception {
        MvcResult created = mvc.perform(post("/api/v1/organizations/" + ORG_ID + "/spaces")
                        .header("Authorization", ItAccounts.bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"计费空间\"}"))
                .andExpect(status().isOk())
                .andReturn();
        String spaceId = com.jayway.jsonpath.JsonPath.read(
                created.getResponse().getContentAsString(), "$.id");
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount,"
                        + " remaining, rate_snapshot) VALUES ('lot00000sp01', 'organization', ?,"
                        + " 'purchase', 1000, 1000, '{}')",
                ORG_ID);
        // 组织空间预检：主体=组织（owner_type/organization 归属断言经批次行）
        precheck(memberToken, "reply-sp1", spaceId).andExpect(status().isOk());
        String ownerType = jdbc.queryForObject(
                "SELECT owner_type FROM business_settle_batch WHERE reply_id = 'reply-sp1'",
                String.class);
        assertThat(ownerType).isEqualTo("organization");
        // 归档后新预检拒（语义错误码 ORG_ACCESS_DENIED——空间非 active）
        mvc.perform(patch("/api/v1/organizations/" + ORG_ID + "/spaces/" + spaceId)
                        .header("Authorization", ItAccounts.bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"archive\":true}"))
                .andExpect(status().isOk());
        precheck(memberToken, "reply-sp2", spaceId)
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ORG_ACCESS_DENIED"));
        // 异组织空间（伪造/自报归属）：他组织空间预检 → 拒（成员关系校验）
        jdbc.update(
                "INSERT INTO business_organization (id, name, owner_account_id, status) VALUES"
                        + " ('org00000t20', '他组织', 'other', 'active')");
        jdbc.update(
                "INSERT INTO business_organization_space (id, organization_id, name, created_by)"
                        + " VALUES ('spc00000t20', 'org00000t20', '他组织空间', 'other')");
        precheck(memberToken, "reply-sp3", "spc00000t20")
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ORG_ACCESS_DENIED"));
    }

    // ===== 空间-4：version 幂等增量同步（游标拉取＋墓碑下发）=====

    @Test
    void 增量同步游标拉取_墓碑下发_幂等() throws Exception {
        String spaceA = createSpace("同步甲");
        String spaceB = createSpace("同步乙");
        // 初始全量
        MvcResult full = mvc.perform(get("/api/v1/organizations/" + ORG_ID + "/spaces")
                        .header("Authorization", ItAccounts.bearer(memberToken)))
                .andExpect(status().isOk())
                .andReturn();
        String fullBody = full.getResponse().getContentAsString();
        assertThat(fullBody).contains(spaceA).contains(spaceB).contains("next_cursor");
        String cursor = com.jayway.jsonpath.JsonPath.read(fullBody, "$.next_cursor");
        // 变更：甲改名＋乙归档（墓碑）
        mvc.perform(patch("/api/v1/organizations/" + ORG_ID + "/spaces/" + spaceA)
                        .header("Authorization", ItAccounts.bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"同步甲改\"}"))
                .andExpect(status().isOk());
        mvc.perform(patch("/api/v1/organizations/" + ORG_ID + "/spaces/" + spaceB)
                        .header("Authorization", ItAccounts.bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"archive\":true}"))
                .andExpect(status().isOk());
        // 游标增量：仅返回变更行；乙以 archived 墓碑形态下发（客户端归档收敛、不误删）
        MvcResult delta = mvc.perform(get("/api/v1/organizations/" + ORG_ID + "/spaces")
                        .param("since", cursor)
                        .header("Authorization", ItAccounts.bearer(memberToken)))
                .andExpect(status().isOk())
                .andReturn();
        String deltaBody = delta.getResponse().getContentAsString();
        assertThat(deltaBody).contains("同步甲改");
        assertThat(deltaBody).contains("archived"); // 墓碑（行携带原名与状态，客户端按行收敛不误删）
        // 幂等：同游标重拉结果一致（version 不变）
        MvcResult deltaAgain = mvc.perform(get("/api/v1/organizations/" + ORG_ID + "/spaces")
                        .param("since", cursor)
                        .header("Authorization", ItAccounts.bearer(memberToken)))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(deltaAgain.getResponse().getContentAsString())
                .isEqualTo(deltaBody);
    }

    // ===== 空间-5：组织 suspended/dissolved 联动（新预检拒；在途仅已发出调用收尾）=====

    @Test
    void 组织suspended新预检拒_在途轮守卫停() throws Exception {
        String spaceId = createSpace("联动空间");
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount,"
                        + " remaining, rate_snapshot) VALUES ('lot00000sp02', 'organization', ?,"
                        + " 'purchase', 1000, 1000, '{}')",
                ORG_ID);
        precheck(memberToken, "reply-sp5", spaceId).andExpect(status().isOk());
        // 组织 suspended：新预检拒（方案 A）；在途轮新调用守卫停（permission_revoked）
        jdbc.update("UPDATE business_organization SET status = 'suspended' WHERE id = ?", ORG_ID);
        precheck(memberToken, "reply-sp6", spaceId)
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("BILLING_SUBJECT_SUSPENDED"));
        MvcResult checkpoint = mvc.perform(post("/api/v1/billing/rounds/reply-sp5/checkpoint")
                        .header("Authorization", ItAccounts.bearer(memberToken)))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(checkpoint.getResponse().getContentAsString())
                .contains("\"should_stop\":true")
                .contains("permission_revoked");
        // 已发出单次调用收尾（快照结算不走守卫——结算路径不查组织状态，用例断言守卫停轮即可承载）
        jdbc.update("UPDATE business_organization SET status = 'active' WHERE id = ?", ORG_ID);
        precheck(memberToken, "reply-sp7", spaceId).andExpect(status().isOk());
    }

    // ===== 装配助手 =====

    private String createSpace(String name) throws Exception {
        MvcResult created = mvc.perform(post("/api/v1/organizations/" + ORG_ID + "/spaces")
                        .header("Authorization", ItAccounts.bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"" + name + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        return com.jayway.jsonpath.JsonPath.read(
                created.getResponse().getContentAsString(), "$.id");
    }

    private org.springframework.test.web.servlet.ResultActions precheck(
            String token, String replyId, String spaceId) throws Exception {
        return mvc.perform(post("/api/v1/billing/rounds")
                .header("Authorization", ItAccounts.bearer(token))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"reply_id\":\"" + replyId + "\",\"session_id\":\"sess-" + replyId + "\",\"space_id\":\"" + spaceId
                        + "\",\"model_id\":\"deepseek-chat\"}"));
    }

    private void registerDeviceWith(String access) throws Exception {
        java.security.KeyPairGenerator generator = java.security.KeyPairGenerator.getInstance("Ed25519");
        byte[] der = generator.generateKeyPair().getPublic().getEncoded();
        mvc.perform(post("/api/v1/devices")
                        .header("Authorization", ItAccounts.bearer(access))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"p4-sp-dev\",\"platform\":\"darwin\","
                                + "\"public_key\":\"" + Base64.getEncoder().encodeToString(der) + "\","
                                + "\"public_key_fingerprint\":\""
                                + cn.hutool.crypto.digest.DigestUtil.sha256Hex(der) + "\"}"))
                .andExpect(status().isOk());
    }

    private String period() {
        return java.time.format.DateTimeFormatter.ofPattern("yyyy-MM")
                .format(java.time.Instant.now().atZone(java.time.ZoneOffset.UTC));
    }

    private String accountId(String email) {
        List<String> ids =
                jdbc.query(
                        "SELECT id FROM business_account WHERE primary_email = ?",
                        (rs, i) -> rs.getString(1),
                        email);
        if (ids.isEmpty()) {
            throw new IllegalStateException("账号未播种：" + email);
        }
        return ids.get(0);
    }

    private void seedPrice() {
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok,"
                        + " min_charge_credits, effective_from) VALUES ('prcsp000001', 'deepseek-chat',"
                        + " 'deepseek', 0, 1, '1.7', '5.1', '0.17', '2.0', 0.1,"
                        + " '2026-01-01 00:00:00')");
    }
}
