package com.uwork.server.identity.account.service;

import com.uwork.server.identity.account.dao.AuthConfigRepository;
import com.uwork.server.platform.audit.OperatorAuditWriter;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * 登录配置管理面（US-PLT-11；§7.2.2 Q-1 裁定登记）：九项全量版本化写入（version+1、updated_by=操作人）；
 * 常量项（§7.2.3 邮箱密码登录与邮箱注册）配置为关被拒 AUTH_CONSTANT_REQUIRED；
 * 影响预览（按待发布配置统计受影响存量账号）；可选强制下线（policy_version+1，P-10）。
 */
@Service
public class AuthConfigAdminService {

    private final AuthConfigRepository repository;
    private final AuthConfigService composer;
    private final JdbcTemplate jdbc;
    private final OperatorAuditWriter audit;

    public AuthConfigAdminService(
            AuthConfigRepository repository,
            AuthConfigService composer,
            JdbcTemplate jdbc,
            OperatorAuditWriter audit) {
        this.repository = repository;
        this.composer = composer;
        this.jdbc = jdbc;
        this.audit = audit;
    }

    /** 九项全量读（管理面：含版本与最近变更操作人）。 */
    public Map<String, Object> load() {
        var view = composer.load();
        Map<String, Object> body = new LinkedHashMap<>(view.body());
        AuthConfigRepository.AuthConfigRow row = repository.loadLatest().orElse(null);
        body.put("updated_by", row == null ? "system" : row.updatedBy());
        return body;
    }

    /** PUT：全量写入（版本化）。常量项置关即拒；可选 force_logout_affected（P-10）。 */
    @Transactional
    public Map<String, Object> update(
            String operatorId, JsonNode body, boolean forceLogoutAffected) {
        JsonNode loginMethods = body.path("login_methods");
        JsonNode registration = body.path("registration");
        JsonNode loginPage = body.path("login_page");
        // 常量项（§7.2.3）：服务端强制，不能只靠界面隐藏
        if (isExplicitlyFalse(loginMethods, "email_password") || isExplicitlyFalse(registration, "email")) {
            audit.denied(
                    "admin.auth-config.denied",
                    "auth_config",
                    "constant",
                    Map.of("reason", "AUTH_CONSTANT_REQUIRED"));
            throw new ApiException(
                    ApiError.AUTH_CONSTANT_REQUIRED,
                    HttpStatus.BAD_REQUEST,
                    "邮箱/密码登录与邮箱注册为常量项，不可关闭（§7.2.3：人人可用的登录与找回兜底）");
        }
        AuthConfigService.AuthConfigView before = composer.load();
        AuthConfigRepository.AuthConfigRow latest = repository.loadLatest().orElse(null);
        int nextVersion = (latest == null ? 0 : latest.version()) + 1;
        repository.insert(
                nextVersion,
                loginMethods.toString(),
                registration.toString(),
                loginPage.toString(),
                operatorId == null ? "unknown" : operatorId);
        if (forceLogoutAffected) {
            forceLogoutAffectedAccounts(loginMethods, registration, operatorId);
        }
        audit.write(
                "admin.auth-config.updated",
                "auth_config",
                String.valueOf(nextVersion),
                before.body(),
                load());
        return load();
    }

    /** 影响预览：按待发布配置计算受影响存量账号数（如「仅用微信登录且未设密码的账号 N 个」）。 */
    public Map<String, Object> impactPreview(JsonNode body) {
        JsonNode loginMethods = body.path("login_methods");
        JsonNode registration = body.path("registration");
        Map<String, Object> preview = new LinkedHashMap<>();
        if (isExplicitlyFalse(loginMethods, "wechat")) {
            Long wechatOnlyNoPassword = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM business_account a WHERE a.password_hash IS NULL"
                            + " AND EXISTS (SELECT 1 FROM business_account_identity i"
                            + " WHERE i.account_id = a.id AND i.provider = 'wechat')"
                            + " AND NOT EXISTS (SELECT 1 FROM business_account_identity i2"
                            + " WHERE i2.account_id = a.id AND i2.provider = 'phone')",
                    Long.class);
            preview.put("wechat_login_disabled", Map.of(
                    "description", "仅用微信登录且未设密码的账号（登录页引导「通过已验证邮箱设置密码」）",
                    "accounts", wechatOnlyNoPassword == null ? 0 : wechatOnlyNoPassword));
        }
        if (isExplicitlyFalse(loginMethods, "phone_password")) {
            Long phoneUsers = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM business_account a WHERE EXISTS"
                            + " (SELECT 1 FROM business_account_identity i WHERE i.account_id = a.id"
                            + " AND i.provider = 'phone')",
                    Long.class);
            preview.put("phone_login_disabled", Map.of(
                    "description", "绑定手机号身份的账号（已验证邮箱者不受影响）",
                    "accounts", phoneUsers == null ? 0 : phoneUsers));
        }
        if (isExplicitlyFalse(registration, "open_registration")) {
            Long totalAccounts = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM business_account", Long.class);
            preview.put("open_registration_closed", Map.of(
                    "description", "关闭开放注册：自助注册被拒（邀请注册仍有效）；存量账号不受影响",
                    "accounts", totalAccounts == null ? 0 : totalAccounts));
        }
        if (preview.isEmpty()) {
            preview.put("summary", Map.of("description", "无受影响存量账号", "accounts", 0));
        }
        return preview;
    }

    /** 强制下线（P-10）：受影响账号 policy_version+1（旧 access 下次请求 401）；默认不强制。 */
    private void forceLogoutAffectedAccounts(
            JsonNode loginMethods, JsonNode registration, String operatorId) {
        int updated = 0;
        if (isExplicitlyFalse(loginMethods, "wechat")) {
            updated += jdbc.update(
                    "UPDATE business_account a SET a.policy_version = a.policy_version + 1"
                            + " WHERE EXISTS (SELECT 1 FROM business_account_identity i"
                            + " WHERE i.account_id = a.id AND i.provider = 'wechat')"
                            + " AND NOT EXISTS (SELECT 1 FROM business_account_identity i2"
                            + " WHERE i2.account_id = a.id AND i2.provider = 'phone')");
        }
        if (isExplicitlyFalse(loginMethods, "phone_password")) {
            updated += jdbc.update(
                    "UPDATE business_account a SET a.policy_version = a.policy_version + 1"
                            + " WHERE EXISTS (SELECT 1 FROM business_account_identity i"
                            + " WHERE i.account_id = a.id AND i.provider = 'phone')");
        }
        audit.write(
                "admin.auth-config.force-logout",
                "auth_config",
                "sessions",
                null,
                Map.of("affected_accounts", updated, "operator", operatorId == null ? "" : operatorId));
    }

    private static boolean isExplicitlyFalse(JsonNode node, String field) {
        return node.path(field).isBoolean() && !node.path(field).asBoolean();
    }
}
