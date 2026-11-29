package com.uwork.server.identity.account.service;

import com.uwork.server.platform.audit.OperatorAuditWriter;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.identity.account.dao.AccountRepository;
import com.uwork.server.identity.account.dao.AccountRepository.AccountRow;
import com.uwork.server.common.PasswordHasher;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 运营改密（US-PLT-18；软件设计 §7.8/§7.10；运营端双入口计划 T4）：旧密码校验 → 重哈希 → 审计。
 * 强度规则同注册（违规 400 WEAK_PASSWORD）；**最小闭环**——不递增 policy_version、当前会话不强制失效
 * （区别于找回密码的全会话失效）。审计不记新旧密码。
 */
@Service
public class AdminPasswordService {

    static final String AUDIT_PASSWORD_CHANGE = "operator.password_change";

    private final AccountRepository accounts;
    private final OperatorAuditWriter audit;

    public AdminPasswordService(AccountRepository accounts, OperatorAuditWriter audit) {
        this.accounts = accounts;
        this.audit = audit;
    }

    @Transactional
    public Map<String, Object> changePassword(String operator, String oldPassword, String newPassword) {
        if (operator == null) {
            throw new IllegalStateException("非管理端请求上下文，无 operator 身份可记");
        }
        AccountRow account =
                accounts.findByIdForUpdate(operator)
                        .orElseThrow(
                                () ->
                                        new ApiException(
                                                ApiError.ACCOUNT_NOT_FOUND,
                                                HttpStatus.NOT_FOUND,
                                                "账号不存在：" + operator));
        if (account.passwordHash() == null
                || !PasswordHasher.verify(oldPassword, account.passwordHash())) {
            // 旧密码错：401（§7.8）；留痕只记原因，不记密码
            audit.denied(
                    AUDIT_PASSWORD_CHANGE, "account", operator, Map.of("reason", "bad_old_password"));
            throw new ApiException(
                    ApiError.AUTH_INVALID_CREDENTIALS, HttpStatus.UNAUTHORIZED, "旧密码错误");
        }
        String passwordHash = PasswordHasher.encode(newPassword);
        accounts.updatePassword(operator, passwordHash);
        audit.write(AUDIT_PASSWORD_CHANGE, "account", operator, null, Map.of("password_changed", true));
        return Map.of("password_changed", true);
    }
}
