package com.uwork.server.identity.account.service;

import com.uwork.server.platform.audit.OperatorAuditWriter;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.identity.account.dao.AccountRepository;
import com.uwork.server.identity.account.dao.AccountRepository.AdminAccountRow;
import com.uwork.server.identity.account.dao.AuthSessionRepository;
import com.uwork.server.common.ClockHolder;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 运营账号管理（US-PLT-18；软件设计 §7.8/§7.10；运营端双入口计划 T3）：列表检索、授权/回收、停用/恢复。
 *
 * <p>服务端校验顺序（§7.10）：① 操作者为 operator（拦截器）→ ② 目标账号存在且未注销（404
 * ACCOUNT_NOT_FOUND，已注销并入不暴露存在性）→ ③ 自我保护负例（回收自身拒 OPERATOR_SELF_REVOCATION_FORBIDDEN；
 * 停用/回收在任 operator 后在任计数须 ≥ 1，否则 LAST_OPERATOR_PROTECTED）→ ④ 执行＋写审计 before/after。
 * 负例在写库前拒绝，不产生半执行状态；互相回收/停用经 operator 行锁串行化。
 * 账号只能经注册产生（D-04）：授权只对已注册账号置角色，不建号。
 */
@Service
public class AdminAccountService {

    static final String ROLE_OPERATOR = "operator";
    static final String ROLE_NONE = "none";

    static final String AUDIT_ROLE_GRANTED = "operator.role.granted";
    static final String AUDIT_ROLE_REVOKED = "operator.role.revoked";
    static final String AUDIT_DISABLED = "operator.disabled";
    static final String AUDIT_RESTORED = "operator.restored";

    private final AccountRepository accounts;
    private final AuthSessionRepository sessions;
    private final OperatorAuditWriter audit;
    private final ClockHolder clock;

    public AdminAccountService(
            AccountRepository accounts,
            AuthSessionRepository sessions,
            OperatorAuditWriter audit,
            ClockHolder clock) {
        this.accounts = accounts;
        this.sessions = sessions;
        this.audit = audit;
        this.clock = clock;
    }

    /** 列表（邮箱前缀检索，已注销不列，至多 200 行；软件设计 §7.8）。前缀与邮箱同口径归一（去空白、小写）。 */
    public List<Map<String, Object>> list(String query) {
        String prefix = query == null ? "" : query.strip().toLowerCase(Locale.ROOT);
        return accounts.searchByEmailPrefix(prefix).stream().map(AdminAccountService::summary).toList();
    }

    /** 授权＝对已注册账号置 operator（幂等；不建号）。 */
    @Transactional
    public Map<String, Object> grantPlatformRole(String operator, String accountId) {
        accounts.lockOperatorsForUpdate();
        AdminAccountRow target = requireAccount(accountId);
        if (ROLE_OPERATOR.equals(target.platformRole())) {
            return summary(target); // 幂等回读：已是 operator 不写审计
        }
        accounts.updatePlatformRole(accountId, ROLE_OPERATOR);
        audit.write(
                AUDIT_ROLE_GRANTED,
                "account",
                accountId,
                Map.of("platform_role", target.platformRole()),
                Map.of("platform_role", ROLE_OPERATOR));
        return summary(accounts.findAdminAccountByIdForUpdate(accountId).orElse(target));
    }

    /** 回收＝置回 none（幂等）；回收后管理端访问即时拒绝（拦截器逐请求校验角色）。 */
    @Transactional
    public Map<String, Object> revokePlatformRole(String operator, String accountId) {
        List<AdminAccountRow> operators = accounts.lockOperatorsForUpdate();
        AdminAccountRow target = requireAccount(accountId);
        if (!ROLE_OPERATOR.equals(target.platformRole())) {
            return summary(target); // 幂等回读
        }
        if (operator != null && operator.equals(accountId)) {
            throw new ApiException(
                    ApiError.OPERATOR_SELF_REVOCATION_FORBIDDEN,
                    HttpStatus.FORBIDDEN,
                    "不能回收自身的运营角色（须由其他在任运营账号操作）");
        }
        requireOperatorRemains(operators, target);
        accounts.updatePlatformRole(accountId, ROLE_NONE);
        audit.write(
                AUDIT_ROLE_REVOKED,
                "account",
                accountId,
                Map.of("platform_role", ROLE_OPERATOR),
                Map.of("platform_role", ROLE_NONE));
        return summary(accounts.findAdminAccountByIdForUpdate(accountId).orElse(target));
    }

    /** 停用＝status 置 disabled 并撤销该账号全部稳定会话（残留 access 即时失效）；幂等。 */
    @Transactional
    public Map<String, Object> disable(String operator, String accountId) {
        List<AdminAccountRow> operators = accounts.lockOperatorsForUpdate();
        AdminAccountRow target = requireAccount(accountId);
        if ("disabled".equals(target.status())) {
            return summary(target); // 幂等回读
        }
        requireOperatorRemains(operators, target);
        accounts.disable(accountId);
        sessions.revokeAllForAccount(accountId, clock.now());
        audit.write(
                AUDIT_DISABLED,
                "account",
                accountId,
                Map.of("status", target.status(), "platform_role", target.platformRole()),
                Map.of("status", "disabled", "platform_role", target.platformRole()));
        return summary(accounts.findAdminAccountByIdForUpdate(accountId).orElse(target));
    }

    /** 恢复＝置回 active（会话不复活，须重新登录）；幂等。 */
    @Transactional
    public Map<String, Object> restore(String operator, String accountId) {
        AdminAccountRow target = requireAccount(accountId);
        if ("active".equals(target.status())) {
            return summary(target); // 幂等回读
        }
        accounts.restore(accountId);
        audit.write(
                AUDIT_RESTORED,
                "account",
                accountId,
                Map.of("status", target.status(), "platform_role", target.platformRole()),
                Map.of("status", "active", "platform_role", target.platformRole()));
        return summary(accounts.findAdminAccountByIdForUpdate(accountId).orElse(target));
    }

    // ===== 内部装配 =====

    /** ② 目标账号存在且未注销：行锁读；寻址无命中或已注销一律 404（不暴露存在性）。 */
    private AdminAccountRow requireAccount(String accountId) {
        AdminAccountRow target =
                accounts.findAdminAccountByIdForUpdate(accountId)
                        .orElseThrow(() -> notFound(accountId));
        if ("merged".equals(target.status())) {
            throw notFound(accountId);
        }
        return target;
    }

    private static ApiException notFound(String accountId) {
        return new ApiException(ApiError.ACCOUNT_NOT_FOUND, HttpStatus.NOT_FOUND, "账号不存在：" + accountId);
    }

    /**
     * ③ 最后一名在任 operator 保护：仅当操作会减少在任集合（目标本身为在任 operator）时触发——
     * 操作后按 platform_role='operator' AND status='active' 统计的在任计数须 ≥ 1。
     * 计数取自行锁读结果集（最新已提交值）。
     */
    private static void requireOperatorRemains(List<AdminAccountRow> operators, AdminAccountRow target) {
        boolean targetOnDuty = isOnDuty(target);
        long onDuty = operators.stream().filter(AdminAccountService::isOnDuty).count();
        long remaining = targetOnDuty ? onDuty - 1 : onDuty;
        if (remaining < 1) {
            throw new ApiException(
                    ApiError.LAST_OPERATOR_PROTECTED,
                    HttpStatus.FORBIDDEN,
                    "平台须至少保留一名在任运营账号，不能停用或回收最后一名在任运营账号");
        }
    }

    private static boolean isOnDuty(AdminAccountRow row) {
        return ROLE_OPERATOR.equals(row.platformRole()) && "active".equals(row.status());
    }

    /**
     * 账号是否持平台运营角色（包结构整改 T3 门面）：
     * 运营鉴权拦截器（Web 层）经此查询，不直接依赖仓库；语义与原 findPlatformRole 比对严格一致（只看角色）。
     */
    public boolean hasOperatorRole(String accountId) {
        return ROLE_OPERATOR.equals(accounts.findPlatformRole(accountId));
    }

    private static Map<String, Object> summary(AdminAccountRow row) {
        return Map.of(
                "id", row.id(),
                "primary_email", row.primaryEmail(),
                "display_name", row.displayName(),
                "status", row.status(),
                "platform_role", row.platformRole(),
                "created_at", String.valueOf(row.createdAt().toInstant().toString()));
    }
}
