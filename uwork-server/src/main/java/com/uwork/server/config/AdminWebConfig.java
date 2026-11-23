package com.uwork.server.config;

import com.uwork.server.admin.AdminAuthInterceptor;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

/**
 * 拦截器注册：运营鉴权挂 /api/v1/admin/**（P-2；公开/消费面端点不受影响）。
 * 运营登录端点豁免（运营端双入口计划 T2；软件设计 §7.8）——登录前无 admin 会话域令牌，
 * 不豁免则自锁；其防护由凭据校验、账号锁定与入口 IP 限流承担。
 */
@Configuration
public class AdminWebConfig implements WebMvcConfigurer {

    /** 运营登录端点（唯一豁免路径）。 */
    public static final String ADMIN_LOGIN_PATH = "/api/v1/admin/auth/login";

    private final AdminAuthInterceptor adminAuth;

    public AdminWebConfig(AdminAuthInterceptor adminAuth) {
        this.adminAuth = adminAuth;
    }

    @Override
    public void addInterceptors(InterceptorRegistry registry) {
        registry.addInterceptor(adminAuth)
                .addPathPatterns("/api/v1/admin/**")
                .excludePathPatterns(ADMIN_LOGIN_PATH);
    }
}
