package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import com.uwork.server.mail.DevLogMailSender;

/**
 * 平台运营权限负例（Q-10 三点清单）：①非 operator（普通登录态/无凭证/无效令牌）对 admin 全端点族
 * 采样 403/401；②组织作用域查询无未过滤跨组织成员数据面；③审计/对账/报表响应字段白名单无正文。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class AdminPermissionIT extends ItBase {

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired DevLogMailSender mailBox;

    String operatorToken;
    String userToken;

    /** admin 全端点族采样（Q-10①：全端点采样断言）。 */
    private static final String[][] ADMIN_SAMPLES = {
            {"GET", "/api/v1/admin/channels"},
            {"POST", "/api/v1/admin/channels"},
            {"POST", "/api/v1/admin/model-prices"},
            {"POST", "/api/v1/admin/time-bands"},
            {"POST", "/api/v1/admin/provider-prices"},
            {"POST", "/api/v1/admin/billing-items"},
            {"GET", "/api/v1/admin/models"},
            {"PUT", "/api/v1/admin/models/x/defaults"},
            {"GET", "/api/v1/admin/pricing-config"},
            {"PUT", "/api/v1/admin/pricing-config"},
            {"GET", "/api/v1/admin/capabilities"},
            {"POST", "/api/v1/admin/capabilities"},
            {"POST", "/api/v1/admin/capabilities/x/versions"},
            {"POST", "/api/v1/admin/capabilities/x/versions/1.0.0/publish"},
            {"POST", "/api/v1/admin/capabilities/x/versions/1.0.0/retire"},
            {"POST", "/api/v1/admin/capabilities/x/retire"},
            {"GET", "/api/v1/admin/experts"},
            {"POST", "/api/v1/admin/experts"},
            {"PUT", "/api/v1/admin/experts/x/definitions"},
            {"POST", "/api/v1/admin/experts/x/versions/1/publish"},
            {"POST", "/api/v1/admin/experts/x/retire"},
            {"POST", "/api/v1/admin/experts/import-preview"},
            {"POST", "/api/v1/admin/experts/import"},
            {"GET", "/api/v1/admin/plans"},
            {"POST", "/api/v1/admin/plans"},
            {"POST", "/api/v1/admin/plans/x/versions"},
            {"POST", "/api/v1/admin/plans/x/versions/1/publish"},
            {"POST", "/api/v1/admin/plans/x/versions/1/retire"},
            {"POST", "/api/v1/admin/plans/x/retire"},
            {"GET", "/api/v1/admin/trial-metrics"},
            {"GET", "/api/v1/admin/auth-config"},
            {"PUT", "/api/v1/admin/auth-config"},
            {"POST", "/api/v1/admin/auth-config/impact-preview"},
            {"PUT", "/api/v1/admin/email-config"},
            {"POST", "/api/v1/admin/email-config/test"},
            {"GET", "/api/v1/admin/org-migrations/org1"},
            {"POST", "/api/v1/admin/org-migrations/org1/resend-pending"},
            {"POST", "/api/v1/admin/org-migrations/org1/complete"},
            {"GET", "/api/v1/admin/audit-events"},
            {"GET", "/api/v1/admin/reconcile/daily"},
            {"GET", "/api/v1/admin/reconcile/hourly"},
            {"GET", "/api/v1/admin/reconcile/unpaired"},
            {"GET", "/api/v1/admin/reconcile/rounds/reply-1"},
            {"POST", "/api/v1/admin/billing/subjects/account/x/reactivate"},
            {"POST", "/api/v1/admin/billing/adjustments"},
            // 运营账号管理与改密（2026-11-23 运营端双入口计划 T3/T4 落码，纳入全端点采样）
            {"GET", "/api/v1/admin/accounts"},
            {"POST", "/api/v1/admin/accounts/x/platform-role"},
            {"DELETE", "/api/v1/admin/accounts/x/platform-role"},
            {"POST", "/api/v1/admin/accounts/x/disable"},
            {"POST", "/api/v1/admin/accounts/x/restore"},
            {"PUT", "/api/v1/admin/me/password"},
    };

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "perm-op@example.com");
        userToken = ItAccounts.registerUser(mvc, mailBox, jdbc, "perm-user@example.com");
    }

    @Test
    void nonOperatorGets403OnEveryAdminEndpointSampled() throws Exception {
        for (String[] sample : ADMIN_SAMPLES) {
            int status = perform(sample[0], sample[1], ItAccounts.bearer(userToken))
                    .andReturn().getResponse().getStatus();
            assertThat(status).as("普通登录态 %s %s → 403", sample[0], sample[1]).isEqualTo(403);
        }
    }

    @Test
    void missingOrInvalidTokenGets401OnEveryAdminEndpointSampled() throws Exception {
        for (String[] sample : ADMIN_SAMPLES) {
            int noToken = perform(sample[0], sample[1], null)
                    .andReturn().getResponse().getStatus();
            assertThat(noToken).as("无凭证 %s %s → 401", sample[0], sample[1]).isEqualTo(401);
            int badToken = perform(sample[0], sample[1], "Bearer garbage")
                    .andReturn().getResponse().getStatus();
            assertThat(badToken).as("无效令牌 %s %s → 401", sample[0], sample[1]).isEqualTo(401);
        }
    }

    /** multipart 专用端点（consumes 限定）：走 multipart 构造器，鉴权拦截先于参数校验。 */
    private static final java.util.Set<String> MULTIPART_ENDPOINTS =
            java.util.Set.of("POST /api/v1/admin/capabilities/x/versions",
                    "POST /api/v1/admin/experts/import-preview");

    private org.springframework.test.web.servlet.ResultActions perform(
            String method, String path, String authorization) throws Exception {
        if (MULTIPART_ENDPOINTS.contains(method + " " + path)) {
            var multipart = org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                    .multipart(path)
                    .file(new org.springframework.mock.web.MockMultipartFile(
                            "file", "a.zip", "application/zip", new byte[] {'z'}));
            if (authorization != null) {
                multipart.header("Authorization", authorization);
            }
            return mvc.perform(multipart);
        }
        org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder builder =
                switch (method) {
                    case "POST" -> org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post(path);
                    case "PUT" -> org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put(path);
                    case "PATCH" -> org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch(path);
                    case "DELETE" -> org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete(path);
                    default -> org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get(path);
                };
        if (authorization != null) {
            builder.header("Authorization", authorization);
        }
        return mvc.perform(builder.contentType("application/json").content("{}"));
    }

    @Test
    void auditAndReconcileResponsesAreMetadataOnly() throws Exception {
        // 审计查询：字段白名单（无提示词/会话正文/文件正文/人设）
        String auditBody = mvc.perform(get("/api/v1/admin/audit-events")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        assertThat(auditBody).doesNotContain("prompt").doesNotContain("session_body")
                .doesNotContain("file_body").doesNotContain("persona");
        // 对账三口径＋明细：同口径
        for (String path : new String[] {
                "/api/v1/admin/reconcile/daily", "/api/v1/admin/reconcile/hourly",
                "/api/v1/admin/reconcile/unpaired", "/api/v1/admin/reconcile/rounds/none"}) {
            String body = mvc.perform(get(path).header("Authorization", ItAccounts.bearer(operatorToken)))
                    .andExpect(status().isOk())
                    .andReturn().getResponse().getContentAsString();
            assertThat(body).as("%s 元数据级", path)
                    .doesNotContain("prompt").doesNotContain("session_body")
                    .doesNotContain("file_body").doesNotContain("persona");
        }
        // 公开面也不含正文类字段（组织迁入看板按 organization_id 作用域）
        jdbc.update("INSERT INTO business_organization (id, name, owner_account_id, status)"
                + " VALUES ('org-perm1', '组织甲', 'acc-perm1', 'active')");
        String board = mvc.perform(get("/api/v1/admin/org-migrations/org-perm1")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        // Q-10②：无未过滤跨组织成员数据面——看板仅含本组织邀请行（board 字段白名单）
        assertThat(board).doesNotContain("members_all").doesNotContain("cross_org")
                .doesNotContain("prompt").doesNotContain("persona");
        assertThat(board).contains("org-perm1");
        mvc.perform(get("/api/v1/admin/audit-events")
                        .header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ADMIN_FORBIDDEN"));
    }
}
