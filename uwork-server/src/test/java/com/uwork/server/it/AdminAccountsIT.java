package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import com.uwork.server.platform.mail.manager.DevLogMailSender;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 运营账号管理（US-PLT-18 后端半边；软件设计 §7.8/§7.10；运营端双入口计划 T3）：列表检索、授权/回收、
 * 停用/恢复全正负例（自我回收、最后一名在任保护、目标不存在/已注销）＋审计 before/after 断言。
 * 操作者＝首个运营账号种子（V3，经运营入口登录）。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class AdminAccountsIT extends ItBase {

    private static final String SEED_ACCOUNT_ID = "ops000000001";
    private static final String SEED_EMAIL = "super@uwork.io";
    private static final String SEED_PASSWORD = "UWork@2026";
    private static final String BASE = "/api/v1/admin/accounts";
    private static final String ADMIN_PROBE_PATH = "/api/v1/admin/audit-events";
    private static final ObjectMapper JSON = new ObjectMapper();

    @Autowired MockMvc mvc;

    @Autowired JdbcTemplate jdbc;

    @Autowired DevLogMailSender mailBox;

    /** 首个运营账号的 admin 域令牌（本类全部操作者）。 */
    String operatorToken;

    @BeforeEach
    void resetState() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_account WHERE id <> ?", SEED_ACCOUNT_ID);
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update(
                "UPDATE business_account SET status = 'active', locked_until = NULL,"
                        + " platform_role = 'operator' WHERE id = ?",
                SEED_ACCOUNT_ID);
        mailBox.clear();
        operatorToken = tokenOf(adminLogin(SEED_EMAIL, SEED_PASSWORD).andExpect(status().isOk()));
    }

    @Test
    void listReturnsAccountsAndFiltersByEmailPrefix() throws Exception {
        String alice = registerUser("acct-alice@example.com");
        String bob = registerUser("acct-bob@example.com");
        String under = registerUser("acct_under@example.com");
        JsonNode all = body(list(null));
        assertThat(ids(all.path("items")))
                .containsExactlyInAnyOrder(SEED_ACCOUNT_ID, alice, bob, under);
        // 字段白名单（§7.8）：不含凭据
        JsonNode seed = item(all, SEED_ACCOUNT_ID);
        assertThat(seed.path("primary_email").asString()).isEqualTo(SEED_EMAIL);
        assertThat(seed.path("display_name").asString()).isEqualTo("平台运营");
        assertThat(seed.path("status").asString()).isEqualTo("active");
        assertThat(seed.path("platform_role").asString()).isEqualTo("operator");
        assertThat(seed.path("created_at").isString()).isTrue();
        assertThat(seed.has("password_hash")).isFalse();
        assertThat(item(all, alice).path("platform_role").asString()).isEqualTo("none");
        // 邮箱前缀检索（与邮箱同口径归一：大小写不敏感）
        assertThat(ids(body(list("ACCT-AL")).path("items"))).containsExactly(alice);
        assertThat(ids(body(list("acct-")).path("items"))).containsExactlyInAnyOrder(alice, bob);
        // LIKE 元字符按字面量：% 不匹配全部，_ 只匹配字面下划线
        assertThat(ids(body(list("%")).path("items"))).isEmpty();
        assertThat(ids(body(list("acct_")).path("items"))).containsExactly(under);
        assertThat(ids(body(list("nobody-")).path("items"))).isEmpty();
    }

    @Test
    void grantMakesRegisteredAccountOperatorWithAuditAndIsIdempotent() throws Exception {
        String alice = registerUser("acct-alice@example.com");
        grant(alice)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(alice))
                .andExpect(jsonPath("$.platform_role").value("operator"));
        assertThat(role(alice)).isEqualTo("operator");
        List<Map<String, Object>> audits = audits("operator.role.granted");
        assertThat(audits).hasSize(1);
        assertAudit(audits.get(0), SEED_ACCOUNT_ID, alice, "success");
        JsonNode metadata = metadata(audits.get(0));
        assertThat(metadata.path("before").path("platform_role").asString()).isEqualTo("none");
        assertThat(metadata.path("after").path("platform_role").asString()).isEqualTo("operator");
        // 幂等：已是 operator 不重复写审计
        grant(alice).andExpect(status().isOk());
        assertThat(audits("operator.role.granted")).hasSize(1);
        // 被授权者经运营入口登录即可进入管理端（后续运营账号由管理端授权产生，不直接建号）
        String aliceToken = ItAccounts.adminLogin(mvc, "acct-alice@example.com");
        mvc.perform(get(ADMIN_PROBE_PATH).header("Authorization", ItAccounts.bearer(aliceToken)))
                .andExpect(status().isOk());
    }

    /** V-终验收口：回收后管理端访问即时拒绝（已登录会话下次请求 403，运营入口登录亦拒）。 */
    @Test
    void revokeIsImmediateAuditedAndIdempotent() throws Exception {
        String bob = registerUser("acct-bob@example.com");
        grant(bob).andExpect(status().isOk());
        String bobToken = ItAccounts.adminLogin(mvc, "acct-bob@example.com");
        mvc.perform(get(ADMIN_PROBE_PATH).header("Authorization", ItAccounts.bearer(bobToken)))
                .andExpect(status().isOk());
        revoke(bob)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.platform_role").value("none"));
        assertThat(role(bob)).isEqualTo("none");
        mvc.perform(get(ADMIN_PROBE_PATH).header("Authorization", ItAccounts.bearer(bobToken)))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ADMIN_FORBIDDEN"));
        rawAdminLogin("acct-bob@example.com")
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ADMIN_FORBIDDEN"));
        List<Map<String, Object>> audits = audits("operator.role.revoked");
        assertThat(audits).hasSize(1);
        assertAudit(audits.get(0), SEED_ACCOUNT_ID, bob, "success");
        JsonNode metadata = metadata(audits.get(0));
        assertThat(metadata.path("before").path("platform_role").asString()).isEqualTo("operator");
        assertThat(metadata.path("after").path("platform_role").asString()).isEqualTo("none");
        // 幂等：已非 operator 再回收不写审计
        revoke(bob).andExpect(status().isOk());
        assertThat(audits("operator.role.revoked")).hasSize(1);
    }

    @Test
    void selfRevocationIsForbidden() throws Exception {
        revoke(SEED_ACCOUNT_ID)
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("OPERATOR_SELF_REVOCATION_FORBIDDEN"));
        assertThat(role(SEED_ACCOUNT_ID)).isEqualTo("operator");
        assertThat(audits("operator.role.revoked")).isEmpty();
        // 种子的管理端访问不受影响
        mvc.perform(get(ADMIN_PROBE_PATH).header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk());
    }

    /** 最后一名在任保护只针对「在任 operator」：非 operator 或非 active 的 operator 不触发。 */
    @Test
    void lastOperatorOnDutyIsProtected() throws Exception {
        // 仅种子一名在任：停用自己被拒（角色未变、状态未变）
        disable(SEED_ACCOUNT_ID)
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("LAST_OPERATOR_PROTECTED"));
        assertThat(statusOf(SEED_ACCOUNT_ID)).isEqualTo("active");
        assertThat(audits("operator.disabled")).isEmpty();
        // 两名在任时可回收对方；回收后种子成最后一名，停用自己被拒
        String bob = registerUser("acct-bob@example.com");
        grant(bob).andExpect(status().isOk());
        revoke(bob).andExpect(status().isOk());
        disable(SEED_ACCOUNT_ID)
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("LAST_OPERATOR_PROTECTED"));
        // 非在任账号（已非 operator）不减少在任集合：停用放行
        disable(bob)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("disabled"));
        // operator 但非 active（已停用）同样不在在任集合内：授权与回收均放行
        grant(bob).andExpect(status().isOk()).andExpect(jsonPath("$.platform_role").value("operator"));
        revoke(bob).andExpect(status().isOk()).andExpect(jsonPath("$.platform_role").value("none"));
        assertThat(role(SEED_ACCOUNT_ID)).isEqualTo("operator");
        // 恢复并授权为第二名在任后：回收自身仍拒（自我保护先于最后一名判定）
        restore(bob).andExpect(status().isOk());
        grant(bob).andExpect(status().isOk());
        revoke(SEED_ACCOUNT_ID)
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("OPERATOR_SELF_REVOCATION_FORBIDDEN"));
    }

    /** 并发互相回收：经 operator 行锁串行化，恰一方成功，平台始终留有在任 operator。 */
    @Test
    void concurrentMutualRevocationLeavesOneOperatorOnDuty() throws Exception {
        String bob = registerUser("acct-bob@example.com");
        grant(bob).andExpect(status().isOk());
        String bobToken = ItAccounts.adminLogin(mvc, "acct-bob@example.com");
        ExecutorService pool = Executors.newFixedThreadPool(2);
        CountDownLatch start = new CountDownLatch(1);
        try {
            Future<Integer> seedRevokesBob =
                    pool.submit(
                            () -> {
                                start.await();
                                return revokeAs(operatorToken, bob)
                                        .andReturn()
                                        .getResponse()
                                        .getStatus();
                            });
            Future<Integer> bobRevokesSeed =
                    pool.submit(
                            () -> {
                                start.await();
                                return revokeAs(bobToken, SEED_ACCOUNT_ID)
                                        .andReturn()
                                        .getResponse()
                                        .getStatus();
                            });
            start.countDown();
            Set<Integer> statuses = new TreeSet<>();
            statuses.add(seedRevokesBob.get(30, TimeUnit.SECONDS));
            statuses.add(bobRevokesSeed.get(30, TimeUnit.SECONDS));
            assertThat(statuses).as("恰一方成功、另一方被最后一名保护拒绝").isEqualTo(Set.of(200, 403));
        } finally {
            pool.shutdownNow();
        }
        List<String> onDuty =
                jdbc.queryForList(
                        "SELECT id FROM business_account WHERE platform_role = 'operator'"
                                + " AND status = 'active'",
                        String.class);
        assertThat(onDuty).as("平台始终留有一名在任运营账号").hasSize(1);
        assertThat(audits("operator.role.revoked")).hasSize(1);
    }

    /** 停用影响全端并撤销会话；恢复不复活旧会话，须重新登录。 */
    @Test
    void disableRevokesSessionsAndRestoreRequiresRelogin() throws Exception {
        String email = "acct-carol@example.com";
        String carol = registerUser(email);
        var session = publicLoginWithRefresh(email); // 取 access 与 refresh
        mvc.perform(get("/api/v1/me/organization")
                        .header("Authorization", ItAccounts.bearer(session[0])))
                .andExpect(status().isOk());
        disable(carol)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("disabled"));
        // 会话已撤销：access 即时失效、refresh 被拒
        mvc.perform(get("/api/v1/me/organization")
                        .header("Authorization", ItAccounts.bearer(session[0])))
                .andExpect(status().isUnauthorized());
        mvc.perform(post("/api/v1/auth/refresh")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"refresh_token\":\"" + session[1] + "\"}"))
                .andExpect(status().isUnauthorized());
        // 全端登录与刷新被拒：公共入口与运营入口同口径
        rawPublicLogin(email, ItAccounts.IT_PASSWORD)
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("AUTH_INVALID_CREDENTIALS"));
        rawAdminLogin(email).andExpect(status().isUnauthorized());
        List<Map<String, Object>> audits = audits("operator.disabled");
        assertThat(audits).hasSize(1);
        assertAudit(audits.get(0), SEED_ACCOUNT_ID, carol, "success");
        assertThat(metadata(audits.get(0)).path("before").path("status").asString()).isEqualTo("active");
        assertThat(metadata(audits.get(0)).path("after").path("status").asString()).isEqualTo("disabled");
        // 幂等
        disable(carol).andExpect(status().isOk());
        assertThat(audits("operator.disabled")).hasSize(1);
        // 恢复：置回 active 并写审计；旧 refresh 不复活，须重新登录
        restore(carol)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("active"));
        List<Map<String, Object>> restored = audits("operator.restored");
        assertThat(restored).hasSize(1);
        assertAudit(restored.get(0), SEED_ACCOUNT_ID, carol, "success");
        assertThat(metadata(restored.get(0)).path("before").path("status").asString()).isEqualTo("disabled");
        assertThat(metadata(restored.get(0)).path("after").path("status").asString()).isEqualTo("active");
        mvc.perform(post("/api/v1/auth/refresh")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"refresh_token\":\"" + session[1] + "\"}"))
                .andExpect(status().isUnauthorized());
        rawPublicLogin(email, ItAccounts.IT_PASSWORD).andExpect(status().isOk());
        // 已 active 再恢复：幂等不写审计
        restore(carol).andExpect(status().isOk());
        assertThat(audits("operator.restored")).hasSize(1);
    }

    /** 寻址无命中或已注销一律 404（不暴露已注销账号的存在性）；列表不列已注销账号。 */
    @Test
    void missingOrMergedAccountIsNotFound() throws Exception {
        String missing = "acctnosuch001";
        grant(missing).andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("ACCOUNT_NOT_FOUND"));
        revoke(missing).andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("ACCOUNT_NOT_FOUND"));
        disable(missing).andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("ACCOUNT_NOT_FOUND"));
        restore(missing).andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("ACCOUNT_NOT_FOUND"));
        String alice = registerUser("acct-alice@example.com");
        assertThat(ids(body(list(null)).path("items"))).contains(alice);
        jdbc.update(
                "UPDATE business_account SET status = 'merged', merged_into = ? WHERE id = ?",
                SEED_ACCOUNT_ID,
                alice);
        grant(alice).andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("ACCOUNT_NOT_FOUND"));
        disable(alice).andExpect(status().isNotFound());
        restore(alice).andExpect(status().isNotFound());
        assertThat(ids(body(list(null)).path("items"))).doesNotContain(alice);
        assertThat(audits("operator.role.granted")).isEmpty();
    }

    // ===== 内部装配 =====

    private String registerUser(String email) throws Exception {
        ItAccounts.registerAndLogin(mvc, mailBox, email);
        return jdbc.queryForObject(
                "SELECT id FROM business_account WHERE primary_email = ?", String.class, email);
    }

    private ResultActions list(String query) throws Exception {
        var request = get(BASE).header("Authorization", ItAccounts.bearer(operatorToken));
        if (query != null) {
            request = request.queryParam("query", query);
        }
        return mvc.perform(request).andExpect(status().isOk());
    }

    private ResultActions grant(String accountId) throws Exception {
        return mvc.perform(post(BASE + "/" + accountId + "/platform-role")
                .header("Authorization", ItAccounts.bearer(operatorToken)));
    }

    private ResultActions revoke(String accountId) throws Exception {
        return revokeAs(operatorToken, accountId);
    }

    private ResultActions revokeAs(String token, String accountId) throws Exception {
        return mvc.perform(delete(BASE + "/" + accountId + "/platform-role")
                .header("Authorization", ItAccounts.bearer(token)));
    }

    private ResultActions disable(String accountId) throws Exception {
        return mvc.perform(post(BASE + "/" + accountId + "/disable")
                .header("Authorization", ItAccounts.bearer(operatorToken)));
    }

    private ResultActions restore(String accountId) throws Exception {
        return mvc.perform(post(BASE + "/" + accountId + "/restore")
                .header("Authorization", ItAccounts.bearer(operatorToken)));
    }

    private ResultActions rawAdminLogin(String email) throws Exception {
        return adminLogin(email, ItAccounts.IT_PASSWORD);
    }

    private ResultActions adminLogin(String email, String password) throws Exception {
        return mvc.perform(post("/api/v1/admin/auth/login")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"email\":\"" + email + "\",\"password\":\"" + password + "\"}"));
    }

    private static String tokenOf(ResultActions actions) throws Exception {
        return JSON.readTree(actions.andReturn().getResponse().getContentAsString())
                .path("access_token")
                .asString();
    }

    private ResultActions rawPublicLogin(String email, String password) throws Exception {
        return mvc.perform(post("/api/v1/auth/login/email")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"email\":\"" + email + "\",\"password\":\"" + password + "\"}"));
    }

    /** 公共登录并取回 [access_token, refresh_token]。 */
    private String[] publicLoginWithRefresh(String email) throws Exception {
        JsonNode body =
                JSON.readTree(
                        rawPublicLogin(email, ItAccounts.IT_PASSWORD)
                                .andExpect(status().isOk())
                                .andReturn()
                                .getResponse()
                                .getContentAsString());
        return new String[] {body.path("access_token").asString(), body.path("refresh_token").asString()};
    }

    private JsonNode body(ResultActions actions) throws Exception {
        return JSON.readTree(actions.andReturn().getResponse().getContentAsString());
    }

    private static List<String> ids(JsonNode items) {
        List<String> ids = new ArrayList<>();
        items.forEach(node -> ids.add(node.path("id").asString()));
        return ids;
    }

    private static JsonNode item(JsonNode body, String id) {
        for (JsonNode node : body.path("items")) {
            if (id.equals(node.path("id").asString())) {
                return node;
            }
        }
        throw new AssertionError("列表未含账号：" + id);
    }

    private String role(String accountId) {
        return jdbc.queryForObject(
                "SELECT platform_role FROM business_account WHERE id = ?", String.class, accountId);
    }

    private String statusOf(String accountId) {
        return jdbc.queryForObject(
                "SELECT status FROM business_account WHERE id = ?", String.class, accountId);
    }

    private List<Map<String, Object>> audits(String action) {
        return jdbc.queryForList(
                "SELECT actor_type, actor_id, subject_type, subject_id, outcome, metadata"
                        + " FROM system_audit_event WHERE action = ? ORDER BY occurred_at, id",
                action);
    }

    private static void assertAudit(
            Map<String, Object> audit, String operatorId, String accountId, String outcome) {
        assertThat(audit.get("actor_type")).isEqualTo("operator");
        assertThat(audit.get("actor_id")).isEqualTo(operatorId);
        assertThat(audit.get("subject_type")).isEqualTo("account");
        assertThat(audit.get("subject_id")).isEqualTo(accountId);
        assertThat(audit.get("outcome")).isEqualTo(outcome);
    }

    private static JsonNode metadata(Map<String, Object> audit) {
        return JSON.readTree(String.valueOf(audit.get("metadata")));
    }
}
