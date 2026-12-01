package com.uwork.server.it;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
import com.uwork.server.common.ShortId;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.hutool.crypto.digest.DigestUtil;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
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

/** 成员状态机与角色变更（计划 T03：成员-1~5；US-ENT-05/06/07/17；ADR-022 直调真实接口）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class MemberIT extends ItBase {

    private static final String ORG_ID = "org00000t03";
    private static final String SPACE_ID = "spc00000t03";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;

    private String ownerToken;
    private String adminToken;
    private String memberToken;
    private String outsiderToken;
    private String adminId;
    private String memberId;

    @BeforeEach
    void setup() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_settle_batch");
        jdbc.update("DELETE FROM business_gateway_token");
        jdbc.update("DELETE FROM business_device");
        ItDatabase.clearLedgerEntries(jdbc);
        jdbc.update("DELETE FROM business_credit_lot");
        jdbc.update("DELETE FROM business_billing_subject");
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
        seedPrice("deepseek-chat");
        com.uwork.server.it.support.GatewayProvision.seedReadinessFixture(jdbc, "deepseek-chat");
        ItAccounts.seedOrganization(mvc, mailBox, jdbc, ORG_ID, "p4-m-owner@example.com", 3);
        ownerToken = ItAccounts.loginEmail(mvc, "p4-m-owner@example.com");
        adminToken = ItAccounts.seedOrgMember(mvc, mailBox, jdbc, ORG_ID, "p4-m-admin@example.com", "admin");
        memberToken = ItAccounts.seedOrgMember(mvc, mailBox, jdbc, ORG_ID, "p4-m-member@example.com", "member");
        outsiderToken = ItAccounts.registerUser(mvc, mailBox, jdbc, "p4-m-outsider@example.com");
        adminId = accountId("p4-m-admin@example.com");
        memberId = accountId("p4-m-member@example.com");
        jdbc.update(
                "INSERT INTO business_organization_space (id, organization_id, name, created_by)"
                        + " VALUES (?, ?, '团队空间', (SELECT id FROM business_account"
                        + " WHERE primary_email = 'p4-m-owner@example.com'))",
                SPACE_ID,
                ORG_ID);
        seedOrgBalanceAndQuota();
    }

    // ===== 成员-1：移除/自助退出——状态机＋席位即时释放＋个人资产不受影响＋审计 =====

    @Test
    void 移除成员状态机_席位即时释放_个人资产不受影响_审计() throws Exception {
        mvc.perform(delete("/api/v1/organizations/" + ORG_ID + "/members/" + memberId)
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("left"))
                .andExpect(jsonPath("$.membership_version").value(2));
        Map<String, Object> row = memberRow(memberId);
        assertThat(row.get("status")).isEqualTo("left");
        assertThat(((Number) row.get("membership_version")).intValue()).isEqualTo(2);
        assertThat(row.get("left_at")).isNotNull();
        // 席位即时释放：active_used 3→2（owner/admin/member → 移除 member）
        mvc.perform(get("/api/v1/organizations/" + ORG_ID)
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.seats.total").value(3))
                .andExpect(jsonPath("$.seats.active_used").value(2));
        // 个人资产不受影响：账号在册、个人积分批次保留
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_account WHERE id = ?", Integer.class, memberId))
                .isEqualTo(1);
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount, remaining,"
                        + " rate_snapshot) VALUES ('lot00000m01', 'account', ?, 'purchase', 500, 500, '{}')",
                memberId);
        mvc.perform(delete("/api/v1/organizations/" + ORG_ID + "/members/" + adminId)
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk());
        assertThat(jdbc.queryForObject(
                        "SELECT remaining FROM business_credit_lot WHERE id = 'lot00000m01'",
                        java.math.BigDecimal.class))
                .isEqualByComparingTo("500");
        // 审计：操作人/对象/前后值
        Map<String, Object> audit = jdbc.queryForMap(
                "SELECT actor_id, metadata FROM system_audit_event"
                        + " WHERE action = 'membership.remove' AND outcome = 'success'"
                        + " AND metadata LIKE '%" + memberId + "%'");
        assertThat(audit.get("actor_id")).isEqualTo(accountId("p4-m-owner@example.com"));
        assertThat(String.valueOf(audit.get("metadata"))).contains("\"left\"");
    }

    @Test
    void 成员自助退出状态机与审计() throws Exception {
        mvc.perform(post("/api/v1/organizations/" + ORG_ID + "/leave")
                        .header("Authorization", "Bearer " + memberToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("left"))
                .andExpect(jsonPath("$.membership_version").value(2));
        Map<String, Object> row = memberRow(memberId);
        assertThat(row.get("status")).isEqualTo("left");
        assertThat(((Number) row.get("membership_version")).intValue()).isEqualTo(2);
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM system_audit_event WHERE action = 'membership.leave'"
                                + " AND outcome = 'success'",
                        Integer.class))
                .isEqualTo(1);
        // 个人账号不受影响
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_account WHERE id = ?", Integer.class, memberId))
                .isEqualTo(1);
    }

    // ===== 成员-2：leaving/left 后旧令牌——管理请求/新预检即时拒、同 reply 后续调用停轮 =====

    @Test
    void 移除后旧令牌管理请求与新预检即时拒_同reply后续调用守卫停轮() throws Exception {
        registerDeviceWith(memberToken);
        // 成员开一轮（组织空间；余额与成员额度已播种）
        precheck(memberToken, "reply-m2a", SPACE_ID).andExpect(status().isOk());
        // 移除成员（旧令牌仍在会话有效期内）
        mvc.perform(delete("/api/v1/organizations/" + ORG_ID + "/members/" + memberId)
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk());
        // 旧令牌管理请求（成员列表）→ ORG_ACCESS_DENIED
        mvc.perform(get("/api/v1/organizations/" + ORG_ID + "/members")
                        .header("Authorization", "Bearer " + memberToken))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ORG_ACCESS_DENIED"));
        // 旧令牌新预检 → ORG_ACCESS_DENIED（resolveSubject 读当前成员状态）
        precheck(memberToken, "reply-m2b", SPACE_ID)
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ORG_ACCESS_DENIED"));
        // 同 reply 后续工具/模型调用：checkpoint 守卫即时停轮（不等待下一用户轮）
        MvcResult checkpoint = mvc
                .perform(post("/api/v1/billing/rounds/reply-m2a/checkpoint")
                        .header("Authorization", "Bearer " + memberToken))
                .andExpect(status().isOk())
                .andReturn();
        String body = checkpoint.getResponse().getContentAsString();
        assertThat(body).contains("\"should_stop\":true");
        assertThat(body).contains("permission_revoked");
        // 移除前同轮 checkpoint 未停（红验对照：移除前守卫不因成员关系停轮）
        registerDeviceWith(adminToken);
        precheck(adminToken, "reply-m2c", SPACE_ID).andExpect(status().isOk());
        mvc.perform(post("/api/v1/billing/rounds/reply-m2c/checkpoint")
                        .header("Authorization", "Bearer " + adminToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.should_stop").value(false));
    }

    // ===== 成员-3：owner 保护（移除/退出均拒 ORG_OWNER_TRANSFER_REQUIRED）=====

    @Test
    void 移除或退出owner被拒ORG_OWNER_TRANSFER_REQUIRED() throws Exception {
        String ownerId = accountId("p4-m-owner@example.com");
        mvc.perform(delete("/api/v1/organizations/" + ORG_ID + "/members/" + ownerId)
                        .header("Authorization", "Bearer " + adminToken))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ORG_OWNER_TRANSFER_REQUIRED"));
        mvc.perform(post("/api/v1/organizations/" + ORG_ID + "/leave")
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ORG_OWNER_TRANSFER_REQUIRED"));
        assertThat(memberRow(ownerId).get("status")).isEqualTo("active");
    }

    // ===== 成员-4：角色变更保护负例＋owner 在任降唯一 admin 允许 =====

    @Test
    void 角色变更保护负例_owner在任降唯一admin允许() throws Exception {
        String ownerId = accountId("p4-m-owner@example.com");
        // 目标 owner → 拒（仅可经转让）
        rolePatch(ownerId, "member")
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ORG_OWNER_TRANSFER_REQUIRED"));
        // newRole=owner → 拒（owner 不可由本端点产生）
        rolePatch(memberId, "owner")
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ORG_OWNER_TRANSFER_REQUIRED"));
        // 操作者=目标 → 拒
        mvc.perform(patch("/api/v1/organizations/" + ORG_ID + "/members/" + adminId + "/role")
                        .header("Authorization", "Bearer " + adminToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"role\":\"member\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ORG_ROLE_SELF_CHANGE_FORBIDDEN"));
        // 非法角色值 → 400
        rolePatch(memberId, "superadmin").andExpect(status().isBadRequest());
        // owner 在任降唯一 admin → 允许（§7.12 集合口径，不误按 admin 单一数量拒绝）
        rolePatch(adminId, "member")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.role").value("member"))
                .andExpect(jsonPath("$.membership_version").value(2));
        // 审计前后值
        Map<String, Object> audit = jdbc.queryForMap(
                "SELECT metadata FROM system_audit_event WHERE action = 'membership.role_change'"
                        + " AND outcome = 'success'");
        String metadata = String.valueOf(audit.get("metadata"));
        assertThat(metadata).contains("\"admin\"").contains("\"member\"").contains(adminId);
    }

    // ===== 成员-5：并发交错仅一笔生效＋降级后旧令牌管理端点即时拒 =====

    @Test
    void 并发双移除仅一笔生效() throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(2);
        CountDownLatch start = new CountDownLatch(1);
        AtomicReference<Integer> ok = new AtomicReference<>();
        AtomicReference<Integer> rejected = new AtomicReference<>();
        try {
            Future<?> f1 = pool.submit(() -> {
                deleteMember(ownerToken, memberId, start, ok);
                return null;
            });
            Future<?> f2 = pool.submit(() -> {
                deleteMember(adminToken, memberId, start, rejected);
                return null;
            });
            start.countDown();
            f1.get(30, TimeUnit.SECONDS);
            f2.get(30, TimeUnit.SECONDS);
        } finally {
            pool.shutdownNow();
        }
        // 行锁串行：恰好一笔 200、一笔 404（胜者与发起者无关，按无序对断言）；version 恰 +1
        assertThat(java.util.Set.of(ok.get(), rejected.get())).isEqualTo(java.util.Set.of(200, 404));
        Map<String, Object> row = memberRow(memberId);
        assertThat(row.get("status")).isEqualTo("left");
        assertThat(((Number) row.get("membership_version")).intValue()).isEqualTo(2);
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM system_audit_event WHERE action = 'membership.remove'"
                                + " AND outcome = 'success'",
                        Integer.class))
                .isEqualTo(1);
    }

    @Test
    void 并发互降两个管理员_集合保护仅一笔生效() throws Exception {
        // 第二组织：独立 owner 账号（单归属唯一索引 suspended 仍占位）置 suspended 构造无在任
        // owner 边界，两名 admin 互降
        String org2 = "org00000t05";
        ItAccounts.registerUser(mvc, mailBox, jdbc, "p4-m2-owner@example.com");
        jdbc.update(
                "INSERT INTO business_organization (id, name, owner_account_id, status)"
                        + " VALUES (?, '并发保护组织', ?, 'active')",
                org2,
                accountId("p4-m2-owner@example.com"));
        jdbc.update(
                "INSERT INTO business_membership (id, organization_id, account_id, role, status,"
                        + " membership_version, joined_at) SELECT 'mw00000t05o', ?, id, 'owner',"
                        + " 'suspended', 1, NOW(6) FROM business_account WHERE primary_email ="
                        + " 'p4-m2-owner@example.com'",
                org2);
        String admin2Token = ItAccounts.registerUser(mvc, mailBox, jdbc, "p4-m2-admin@example.com");
        String admin2Id = accountId("p4-m2-admin@example.com");
        String admin1Token = ItAccounts.registerUser(mvc, mailBox, jdbc, "p4-m3-admin@example.com");
        String admin1Id = accountId("p4-m3-admin@example.com");
        jdbc.update(
                "INSERT INTO business_membership (id, organization_id, account_id, role, status,"
                        + " membership_version, joined_at) VALUES ('mw00000t052', ?, ?, 'admin',"
                        + " 'active', 1, NOW(6))",
                org2,
                admin2Id);
        jdbc.update(
                "INSERT INTO business_membership (id, organization_id, account_id, role, status,"
                        + " membership_version, joined_at) VALUES ('mw00000t051', ?, ?, 'admin',"
                        + " 'active', 1, NOW(6))",
                org2,
                admin1Id);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        CountDownLatch start = new CountDownLatch(1);
        java.util.concurrent.ConcurrentLinkedQueue<String> outcomes =
                new java.util.concurrent.ConcurrentLinkedQueue<>();
        try {
            Future<?> f1 = pool.submit(() -> {
                try {
                    start.await();
                    outcomes.add(demote(admin1Token, org2, admin2Id));
                } catch (Exception e) {
                    throw new RuntimeException(e);
                }
            });
            Future<?> f2 = pool.submit(() -> {
                try {
                    start.await();
                    outcomes.add(demote(admin2Token, org2, admin1Id));
                } catch (Exception e) {
                    throw new RuntimeException(e);
                }
            });
            start.countDown();
            f1.get(30, TimeUnit.SECONDS);
            f2.get(30, TimeUnit.SECONDS);
        } finally {
            pool.shutdownNow();
        }
        // 恰一笔降级成功；败者按集合保护（或并发降权）拒绝——不变量：两名 admin 恰剩一名在任
        assertThat(outcomes).hasSize(2);
        assertThat(outcomes.stream().filter(o -> o.startsWith("200")).count()).isEqualTo(1);
        assertThat(outcomes.stream().filter(o -> !o.startsWith("200")))
                .allSatisfy(o -> assertThat(o)
                        .containsAnyOf("403:ORG_LAST_ADMIN_REQUIRED", "403:ORG_ACCESS_DENIED"));
        Integer remainingAdmins = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_membership WHERE organization_id = ? AND role = 'admin'"
                        + " AND status = 'active'",
                Integer.class,
                org2);
        assertThat(remainingAdmins).isEqualTo(1);
    }

    @Test
    void 降级后旧令牌管理端点即时拒() throws Exception {
        // admin 降为 member 后，其旧令牌请求成员列表（管理端点）→ ORG_ACCESS_DENIED
        rolePatch(adminId, "member").andExpect(status().isOk());
        mvc.perform(get("/api/v1/organizations/" + ORG_ID + "/members")
                        .header("Authorization", "Bearer " + adminToken))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ORG_ACCESS_DENIED"));
    }

    @Test
    void 成员列表四组成员与非成员可见性() throws Exception {
        // owner/admin 可见成员列表（含邮箱/角色/状态）；member 与外部账号拒
        MvcResult list = mvc.perform(get("/api/v1/organizations/" + ORG_ID + "/members")
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk())
                .andReturn();
        String body = list.getResponse().getContentAsString();
        assertThat(body).contains("p4-m-member@example.com").contains("\"member\"").contains("\"active\"");
        mvc.perform(get("/api/v1/organizations/" + ORG_ID + "/members")
                        .header("Authorization", "Bearer " + adminToken))
                .andExpect(status().isOk());
        mvc.perform(get("/api/v1/organizations/" + ORG_ID + "/members")
                        .header("Authorization", "Bearer " + memberToken))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ORG_ACCESS_DENIED"));
        mvc.perform(get("/api/v1/organizations/" + ORG_ID + "/members")
                        .header("Authorization", "Bearer " + outsiderToken))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ORG_ACCESS_DENIED"));
        // 目标成员不存在 → ORG_MEMBER_NOT_FOUND
        mvc.perform(delete("/api/v1/organizations/" + ORG_ID + "/members/nonexistent")
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("ORG_MEMBER_NOT_FOUND"));
    }

    // ===== 装配助手（形制沿 OrganizationIT）=====

    private org.springframework.test.web.servlet.ResultActions rolePatch(
            String targetId, String role) throws Exception {
        return mvc.perform(patch("/api/v1/organizations/" + ORG_ID + "/members/" + targetId + "/role")
                .header("Authorization", "Bearer " + ownerToken)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"role\":\"" + role + "\"}"));
    }

    /** 角色降为 member 的并发请求（返回 "status:code" 供无序对断言）。 */
    private String demote(String token, String orgId, String targetId) throws Exception {
        MvcResult r = mvc.perform(patch("/api/v1/organizations/" + orgId + "/members/" + targetId
                        + "/role")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"role\":\"member\"}"))
                .andReturn();
        String code = new tools.jackson.databind.ObjectMapper()
                .readTree(r.getResponse().getContentAsString())
                .path("code")
                .asString("");
        return r.getResponse().getStatus() + ":" + code;
    }

    private void deleteMember(
            String token, String targetId, CountDownLatch start, AtomicReference<Integer> status)
            throws Exception {
        start.await();
        MvcResult result =
                mvc.perform(delete("/api/v1/organizations/" + ORG_ID + "/members/" + targetId)
                                .header("Authorization", "Bearer " + token))
                        .andReturn();
        status.set(result.getResponse().getStatus());
    }

    private org.springframework.test.web.servlet.ResultActions precheck(
            String token, String replyId, String spaceId) throws Exception {
        return mvc.perform(post("/api/v1/billing/rounds")
                .header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"reply_id\":\"" + replyId + "\",\"session_id\":\"sess-" + replyId + "\",\"space_id\":\"" + spaceId
                        + "\",\"model_id\":\"deepseek-chat\"}"));
    }

    private void registerDeviceWith(String access) throws Exception {
        java.security.KeyPairGenerator generator = java.security.KeyPairGenerator.getInstance("Ed25519");
        byte[] der = generator.generateKeyPair().getPublic().getEncoded();
        mvc.perform(post("/api/v1/devices")
                        .header("Authorization", "Bearer " + access)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"p4-m-dev\",\"platform\":\"darwin\","
                                + "\"public_key\":\"" + Base64.getEncoder().encodeToString(der) + "\","
                                + "\"public_key_fingerprint\":\"" + DigestUtil.sha256Hex(der) + "\"}"))
                .andExpect(status().isOk());
    }

    private void seedOrgBalanceAndQuota() {
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount, remaining,"
                        + " rate_snapshot) VALUES ('lot00000m02', 'organization', ?, 'purchase', 10000,"
                        + " 10000, '{}')",
                ORG_ID);
        String period = DateTimeFormatter.ofPattern("yyyy-MM").format(Instant.now().atZone(ZoneOffset.UTC));
        for (String email : List.of("p4-m-owner@example.com", "p4-m-admin@example.com", "p4-m-member@example.com")) {
            jdbc.update(
                    "INSERT INTO business_organization_member_quota (id, organization_id, account_id,"
                            + " period, quota_credits) VALUES (?, ?, ?, ?, 10000)",
                    "mq" + accountId(email).substring(3),
                    ORG_ID,
                    accountId(email),
                    period);
        }
    }

    private Map<String, Object> memberRow(String accountId) {
        return jdbc.queryForMap(
                "SELECT role, status, membership_version, left_at FROM business_membership"
                        + " WHERE organization_id = ? AND account_id = ?",
                ORG_ID,
                accountId);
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

    private void seedPrice(String modelId) {
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok,"
                        + " min_charge_credits, effective_from) VALUES (?, ?, 'deepseek', 0, 1, '1.7',"
                        + " '5.1', '0.17', '2.0', 0.1, '2026-01-01 00:00:00')",
                ShortId.next(),
                modelId);
    }
}
