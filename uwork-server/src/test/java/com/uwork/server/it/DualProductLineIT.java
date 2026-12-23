package com.uwork.server.it;

import com.uwork.server.commerce.billing.service.ReconcileJob;
import com.uwork.server.commerce.billing.service.RenewalRetryJob;
import com.uwork.server.commerce.billing.service.SubscriptionExpiryJob;
import com.uwork.server.identity.organization.service.InvitationExpiryJob;
import static org.assertj.core.api.Assertions.assertThat;

import java.lang.reflect.Method;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.ApplicationContext;
import org.springframework.core.env.Environment;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.web.method.HandlerMethod;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping;

/**
 * 双产品线边界不存在性负例（US-PLT-14）：①无自动迁移定时任务（唯一任务面＝ReconcileJob）；
 * ②无旧产品数据源与跨产品数据访问；③无强推/自动迁移端点（实际路由 ⊆ 已登记端点全集——
 * §3.17/§4.9/§5.3/§5.5.3/§5.7/§6.9/§7.2.2/§7.8/§7.13/§7.14/§2.6.1/§5.6/§5.9 反向断言）。
 * 红验规程（架构 §13.7）：临时注入自动迁移 @Scheduled 与第二数据源 bean → 本测试变红 → 移除复绿（证据进验证报告）。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class DualProductLineIT extends ItBase {

    /** 已登记端点全集（登记出处随行注明；新增端点须先登记再实现——铁律）。 */
    private static final Set<String> REGISTERED_ENDPOINTS = Set.of(
            // 框架与基础设施（非业务面：Spring Boot 错误面＋阶段 0 健康检查）
            "GET /error",
            "GET /healthz",
            // 账号域（§7.8/§7.3/§7.5）
            "POST /api/v1/auth/register/email/request-code",
            "POST /api/v1/auth/register/email",
            "POST /api/v1/auth/register/invited",
            "POST /api/v1/auth/login/email",
            "POST /api/v1/auth/login/phone",
            "POST /api/v1/auth/login/wechat",
            "POST /api/v1/auth/password/reset",
            "POST /api/v1/auth/password/reset/confirm",
            "POST /api/v1/auth/password/set",
            "POST /api/v1/auth/password/change",
            "POST /api/v1/auth/refresh",
            "POST /api/v1/auth/logout",  // §7.8 T01 登记（2026-11-20 底座整改）
            "GET /api/v1/public/auth-config",
            // 设备（§7.14）
            "POST /api/v1/devices",
            // 网关（§6.9）
            "POST /api/v1/gateway-tokens",
            "DELETE /api/v1/gateway-tokens/{id}",
            "POST /api/v1/model-gateway/v1/chat/completions",
            "POST /api/v1/model-gateway/anthropic/v1/messages",
            "GET /api/v1/models",
            // 计费轮次（§5.6/§5.5.2；2026-11-29 聊天窗口重设计扩展执行状态转换与轮读）
            "POST /api/v1/billing/rounds",
            "POST /api/v1/billing/rounds/{reply_id}/checkpoint",
            "POST /api/v1/billing/rounds/{reply_id}/close",
            "POST /api/v1/billing/rounds/{reply_id}/execution-state",
            "GET /api/v1/me/billing/rounds/{reply_id}",
            // BYOK 独立出口与模型列表（§6.9 2026-11-28 登记；V7 已实现，登记清单补齐）
            "POST /api/v1/model-gateway/byok/v1/chat/completions",
            "POST /api/v1/model-gateway/byok/anthropic/v1/messages",
            "POST /api/v1/me/byok/models",
            "GET /api/v1/me/byok/providers",
            // 公开价格（§5.7）
            "GET /api/v1/pricing",
            // 管理面：网关与定价（§6.9/§5.7）
            "GET /api/v1/admin/channels",
            "POST /api/v1/admin/channels",
            "GET /api/v1/admin/channel-presets",
            "POST /api/v1/admin/channels/preflight",
            "PATCH /api/v1/admin/channels/{id}",
            "POST /api/v1/admin/channels/{id}/probe",
            "POST /api/v1/admin/model-prices",
            "POST /api/v1/admin/provider-prices",
            "POST /api/v1/admin/billing-items",
            "POST /api/v1/admin/time-bands",
            "GET /api/v1/admin/models",
            "PUT /api/v1/admin/models/defaults",
            "GET /api/v1/admin/pricing-config",
            "PUT /api/v1/admin/pricing-config",
            "GET /api/v1/admin/exchange-ratio",
            "PUT /api/v1/admin/exchange-ratio",
            "GET /api/v1/admin/usage-profile",
            "PUT /api/v1/admin/usage-profile",
            // 制品目录（§3.17）
            "POST /api/v1/admin/capabilities",
            "GET /api/v1/admin/capabilities",
            "POST /api/v1/admin/capabilities/{id}/versions",
            "POST /api/v1/admin/capabilities/{id}/versions/{v}/publish",
            "POST /api/v1/admin/capabilities/{id}/versions/{v}/retire",
            "POST /api/v1/admin/capabilities/{id}/retire",
            "GET /api/v1/capabilities",
            "GET /api/v1/capabilities/{id}",
            "GET /api/v1/capabilities/{id}/versions/{v}/archive",
            // 能力市场运营面（§3.17：外部目录、导入、插件两阶段、技能草稿、分类字典、图标；
            // 本测试只扫不含路径参数的直接路径，带 {id}/{v}/{code} 的端点不在本清单）
            "POST /api/v1/admin/capabilities/plugins/upload",
            "POST /api/v1/admin/capabilities/plugins/confirm",
            "POST /api/v1/admin/capabilities/skills/draft",
            "POST /api/v1/admin/capabilities/skills/import-zip",
            "GET /api/v1/admin/capabilities/external/skills/search",
            "GET /api/v1/admin/capabilities/external/skills/preview",
            "POST /api/v1/admin/capabilities/external/skills/sync",
            "GET /api/v1/admin/capabilities/external/connectors/modelscope/search",
            "GET /api/v1/admin/capabilities/external/connectors/modelscope/preview",
            "POST /api/v1/admin/capabilities/external/connectors/modelscope/import",
            "POST /api/v1/admin/capabilities/import/mcp",
            "GET /api/v1/admin/capability-categories",
            "GET /api/v1/admin/capability-categories/manage",
            "POST /api/v1/admin/capability-categories",
            "POST /api/v1/admin/capability-icons",
            // 专家（§4.9）
            "GET /api/v1/experts",
            "GET /api/v1/experts/{id}/schema",
            "GET /api/v1/experts/{id}/detail",
            "GET /api/v1/experts/{id}/bindings",
            "POST /api/v1/experts/version-check",
            "POST /api/v1/admin/experts",
            "GET /api/v1/admin/experts",
            "PUT /api/v1/admin/experts/{id}/definitions",
            "POST /api/v1/admin/experts/{id}/versions/{v}/publish",
            "POST /api/v1/admin/experts/{id}/retire",
            // 套餐（§5.3/§5.9）
            "POST /api/v1/admin/plans",
            "GET /api/v1/admin/plans",
            "GET /api/v1/admin/trial-metrics",
            "GET /api/v1/public/plans",
            // 登录配置（§7.2.2）
            "GET /api/v1/admin/auth-config",
            "PUT /api/v1/admin/auth-config",
            "POST /api/v1/admin/auth-config/impact-preview",
            // 邮件配置（§7.13）
            "PUT /api/v1/admin/email-config",
            "GET /api/v1/admin/email-presets",
            "POST /api/v1/admin/email-config/connection-test",
            "POST /api/v1/admin/email-config/test",
            "GET /api/v1/admin/mail-config/summary",
            // 运营登录（§7.8/§7.10，2026-11-23 运营端双入口计划 T2 落码）
            "POST /api/v1/admin/auth/login",
            // 运营账号管理与改密（§7.8/§7.10，2026-11-23 运营端双入口计划 T3/T4 落码）
            "GET /api/v1/admin/accounts",
            "POST /api/v1/admin/accounts/{id}/platform-role",
            "DELETE /api/v1/admin/accounts/{id}/platform-role",
            "POST /api/v1/admin/accounts/{id}/disable",
            "POST /api/v1/admin/accounts/{id}/restore",
            "PUT /api/v1/admin/me/password",
            "GET /api/v1/auth/human-verification",
            // 组织迁入（§7.4.6/§7.8）
            "GET /api/v1/admin/org-migrations/{org_id}",
            "POST /api/v1/admin/org-migrations/{org_id}/resend-pending",
            "POST /api/v1/admin/org-migrations/{org_id}/complete",
            // 组织域信息面与运营端点（§7.8/§7.4.6/§7.11 Q-1 登记，2026-11-22 阶段 4 T02 落码）
            "GET /api/v1/me/organization",
            "GET /api/v1/organizations/{id}",
            "PATCH /api/v1/organizations/{id}",
            "POST /api/v1/admin/organizations",
            "POST /api/v1/admin/organizations/{orgId}/subscriptions/grant",
            "POST /api/v1/admin/organizations/{orgId}/suspend",
            "POST /api/v1/admin/organizations/{orgId}/restore",
            // 成员域（§7.8/§7.12，2026-11-22 阶段 4 T03 落码）
            "GET /api/v1/organizations/{id}/members",
            "DELETE /api/v1/organizations/{id}/members/{account_id}",
            "POST /api/v1/organizations/{id}/leave",
            "PATCH /api/v1/organizations/{id}/members/{account_id}/role",
            // 邀请域（§7.4/§7.8，2026-11-22 阶段 4 T04 落码）
            "GET /api/v1/organizations/{id}/invitations",
            "POST /api/v1/organizations/{id}/invitations",
            "POST /api/v1/invitations/{token}/resend",
            "DELETE /api/v1/invitations/{token}",
            "POST /api/v1/invitations/{token}/accept",
            "GET /invite/{token}",
            "POST /api/v1/admin/org-migrations/{orgId}/invitations",
            // 额度配置面（§5.9，2026-11-22 阶段 4 T05 落码）
            "GET /api/v1/organizations/{id}/quota",
            "PUT /api/v1/organizations/{id}/quota",
            "POST /api/v1/organizations/{id}/quota/requests",
            // 策略配置面（§5.3/§3.12.3，2026-11-22 阶段 4 T06 落码）
            "GET /api/v1/organizations/{id}/policy",
            "PUT /api/v1/organizations/{id}/policy",
            // 订单与支付（§5.12，2026-11-22 阶段 4 T07 落码）
            "POST /api/v1/orders",
            "GET /api/v1/orders/{id}",
            "POST /api/v1/payments/callback/{channel}",
            // 订阅读取面（§7.8/§5.3 Q-1 登记，2026-11-22 阶段 4 T08 落码）
            "GET /api/v1/organizations/{id}/subscription",
            "PATCH /api/v1/organizations/{id}/subscription/auto-renew",
            "POST /api/v1/organizations/{id}/subscription/cancel",
            // 组织空间（§8.8，2026-11-22 阶段 4 T10 落码）
            "GET /api/v1/organizations/{id}/spaces",
            "POST /api/v1/organizations/{id}/spaces",
            "PATCH /api/v1/organizations/{id}/spaces/{space_id}",
            // 审计（§2.6.1）
            "GET /api/v1/admin/audit-events",
            "POST /api/v1/audit/events",
            // 对账管理面（§5.5.3，T15 落地）
            "GET /api/v1/admin/reconcile/daily",
            "GET /api/v1/admin/reconcile/hourly",
            "GET /api/v1/admin/reconcile/unpaired",
            "GET /api/v1/admin/reconcile/rounds/{reply_id}",
            "POST /api/v1/admin/billing/subjects/{owner_type}/{owner_id}/reactivate",
            "POST /api/v1/admin/billing/adjustments",
            "GET /api/v1/admin/reconcile/monthly",   // §5.5.3 Q-1/Q-5 登记，T11 落码
            "POST /api/v1/admin/orders/{id}/conflict-resolution", // Q-1b，T11 落码
            // 账号级偏好（§9.10/§3.11.1，2026-11-23 阶段 5 T-c01 落码）
            "GET /api/v1/me/model-preferences",
            "PUT /api/v1/me/model-preferences",
            // 个人计费面（§5.9/§5.3 Q-1 登记，2026-11-23 阶段 5 T-d01/T-d02 落码）
            "GET /api/v1/me/balance",
            "GET /api/v1/me/ledger",
            "GET /api/v1/me/billing/rounds",
            "GET /api/v1/me/orders",
            "POST /api/v1/orders/{id}/payment",
            "GET /api/v1/me/subscription",
            "PATCH /api/v1/me/subscription/auto-renew",
            "POST /api/v1/me/subscription/cancel",
            // 诊断上送与聚合（§9.5 Q-5 裁定登记，2026-11-23 阶段 5 T-c06 落码）
            "POST /api/v1/diagnostics/events",
            "GET /api/v1/admin/model-ineffectiveness");

    @Autowired ApplicationContext context;
    @Autowired Environment environment;
    @Autowired MockMvc mvc;
    @Autowired org.springframework.jdbc.core.JdbcTemplate jdbc;
    @Autowired com.uwork.server.platform.mail.manager.DevLogMailSender mailBox;
    // actuator 引入后上下文出现第二个 RequestMappingHandlerMapping（controllerEndpointHandlerMapping），
    // 端点登记扫描只针对业务 MVC 映射，显式限定
    @Autowired
    @org.springframework.beans.factory.annotation.Qualifier("requestMappingHandlerMapping")
    org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping handlerMapping;

    private static final Set<String> SCHEDULED_JOB_WHITELIST =
            Set.of("ReconcileJob", "RenewalRetryJob", "SubscriptionExpiryJob", "InvitationExpiryJob");

    @Test
    void noAutomaticMigrationScheduledTasks() {
        // 显式任务白名单三任务清单（P-6/计划 T09：ReconcileJob 对账三调度＋RenewalRetryJob 催缴
        // ＋SubscriptionExpiryJob 到期翻转；不放宽为「任意任务」——出现白名单外 @Scheduled 即违规）
        Set<String> offenders = new TreeSet<>();
        for (String name : context.getBeanDefinitionNames()) {
            Class<?> type;
            try {
                type = context.getType(name);
            } catch (Exception e) {
                continue;
            }
            if (type == null) {
                continue;
            }
            for (Method method : type.getDeclaredMethods()) {
                if (method.isAnnotationPresent(Scheduled.class)
                        && !SCHEDULED_JOB_WHITELIST.contains(type.getSimpleName())) {
                    offenders.add(type.getSimpleName() + "." + method.getName());
                }
            }
        }
        assertThat(offenders).as("自动迁移/未登记定时任务").isEmpty();
    }

    @Test
    void noLegacyDataSourceOrCrossProductAccess() {
        Map<String, javax.sql.DataSource> sources =
                context.getBeansOfType(javax.sql.DataSource.class);
        assertThat(sources).as("数据源 bean 数（唯一主数据源，无旧库连接）").hasSize(1);
        for (String key : List.of("legacy", "agentcore", "acgo", "old-product")) {
            for (String property : List.of(
                    "spring.datasource.url", "spring.datasource.hikari.jdbc-url")) {
                String value = environment.getProperty(property, "");
                assertThat(value).as("%s 不含旧产品标识 %s", property, key).doesNotContain(key);
            }
        }
        // 无旧表写入路径：server 源不含旧表前缀 SQL（GUARDRAIL-06 禁用词清单同口径扫描）
        // —— 由 make guardrails 承担；旧定义「转换器」是登记的迁入能力（US-PLT-13），不属旧产品数据访问
        assertThat(context.getBeansOfType(javax.sql.DataSource.class).keySet().toString())
                .doesNotContain("legacy")
                .doesNotContain("agentcore");
    }

    @Test
    void noUnregisteredOrPushEndpoints() throws Exception {
        Set<String> actual = new TreeSet<>();
        handlerMapping.getHandlerMethods().forEach((info, handler) -> {
            HandlerMethod method = (HandlerMethod) handler;
            Set<org.springframework.web.bind.annotation.RequestMethod> methods =
                    info.getMethodsCondition().getMethods();
            String verb = methods.isEmpty() ? "GET" : methods.iterator().next().name();
            info.getDirectPaths().forEach(path -> actual.add(verb + " " + path));
        });
        Set<String> unregistered = new TreeSet<>(actual);
        unregistered.removeAll(REGISTERED_ENDPOINTS);
        assertThat(unregistered)
                .as("未登记端点（含可能的强推/自动迁移入口）——新增须先登记软件设计再实现")
                .isEmpty();
        // 已登记但未实现的端点（对账管理面 T15 前允许缺席）不算违规；此处仅反向断言无超集
    }

    /**
     * 旧智能体定义导入端点不存在性（US-PLT-13/14 退役；2026-12 基础设置轮）。
     *
     * <p>用合法运营会话打真实 HTTP：端点退役后应返回 404，而不是把「未登录拒绝」当成端点退役。
     */
    @Test
    void legacyExpertDefinitionImportEndpointsAbsent() throws Exception {
        String adminToken =
                ItAccounts.registerOperator(mvc, mailBox, jdbc, "legacy-import-negative@example.com");
        for (String path : List.of("/api/v1/admin/experts/import-preview", "/api/v1/admin/experts/import")) {
            int status =
                    mvc.perform(
                                    org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                                            .post(path)
                                            .header("Authorization", ItAccounts.bearer(adminToken))
                                            .contentType(org.springframework.http.MediaType.MULTIPART_FORM_DATA))
                            .andReturn()
                            .getResponse()
                            .getStatus();
            assertThat(status).as("旧定义导入端点已退役：" + path).isEqualTo(404);
        }
    }
}
