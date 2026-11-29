package com.uwork.server.identity.account.controller;

import com.uwork.server.platform.audit.OperatorAuditWriter;
import com.uwork.server.platform.audit.OperatorContext;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.identity.account.service.AdminAccountService;
import com.uwork.server.common.SessionResolver;
import com.uwork.server.common.SessionPrincipal;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

/**
 * 运营鉴权拦截器（P-2）：/api/v1/admin/** 统一校验 business_account.platform_role='operator'
 * （软件设计 §7.10 校验顺序①；阶段 2 P-9「无鉴权面（dev）」就此收口）。
 * 无凭证/无效令牌＝401 AUTH_INVALID_CREDENTIALS（沿用登录态语义）；非 operator＝403 ADMIN_FORBIDDEN
 * （§7.8，2026-11-20 阶段 3 Q-2 裁定登记）并写 denied 审计。
 *
 * <p>会话域校验（§7.8/§7.10，运营端双入口计划 T2）：管理端只认运营登录端点签发的 admin 域会话——
 * operator 的公共会话（域 user）一律 401 AUTH_INVALID_CREDENTIALS 并写 denied 审计；
 * 校验序＝角色先、域后（非 operator 的既有 403 口径不变）。
 *
 * <p>装配（包结构整改 T3）：原 config.AdminWebConfig 注册被拆除——config 不得依赖业务上下文
 * （护栏规则三），拦截器自实现 WebMvcConfigurer 注册自身，行为等价（角色查询经
 * AdminAccountService 门面，Web 层不直用仓库）。
 */
@Component
public class AdminAuthInterceptor implements HandlerInterceptor, WebMvcConfigurer {

    /** 运营登录端点（唯一豁免路径；登录前无 admin 域令牌，不豁免则自锁）。 */
    public static final String ADMIN_LOGIN_PATH = "/api/v1/admin/auth/login";

    private final SessionResolver sessionAuth;
    private final AdminAccountService accounts;
    private final OperatorAuditWriter auditWriter;

    public AdminAuthInterceptor(
            SessionResolver sessionAuth, AdminAccountService accounts, OperatorAuditWriter auditWriter) {
        this.sessionAuth = sessionAuth;
        this.accounts = accounts;
        this.auditWriter = auditWriter;
    }

    @Override
    public void addInterceptors(InterceptorRegistry registry) {
        registry.addInterceptor(this)
                .addPathPatterns("/api/v1/admin/**")
                .excludePathPatterns(ADMIN_LOGIN_PATH);
    }

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) {
        SessionPrincipal principal = sessionAuth.resolve(request.getHeader("Authorization"));
        if (!accounts.hasOperatorRole(principal.accountId())) {
            auditWriter.deniedAccess(principal.accountId(), request.getRequestURI());
            throw new ApiException(ApiError.ADMIN_FORBIDDEN, HttpStatus.FORBIDDEN, "仅平台运营可访问管理端");
        }
        if (!SessionPrincipal.CHANNEL_ADMIN.equals(principal.channel())) {
            auditWriter.deniedAccess(principal.accountId(), request.getRequestURI());
            throw new ApiException(
                    ApiError.AUTH_INVALID_CREDENTIALS,
                    HttpStatus.UNAUTHORIZED,
                    "仅接受运营入口的登录会话，请经运营入口重新登录");
        }
        OperatorContext.setOperator(principal.accountId());
        return true;
    }

    @Override
    public void afterCompletion(
            HttpServletRequest request, HttpServletResponse response, Object handler, Exception ex) {
        OperatorContext.clear();
    }
}
