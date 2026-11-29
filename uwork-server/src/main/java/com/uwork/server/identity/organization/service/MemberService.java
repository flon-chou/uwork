package com.uwork.server.identity.organization.service;

import com.uwork.server.commerce.billing.service.GuardService;
import com.uwork.server.commerce.billing.service.RoundService;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.audit.AuditService;
import com.uwork.server.common.SessionPrincipal;
import com.uwork.server.commerce.billing.dao.BillingSubjectRepository;
import com.uwork.server.common.ClockHolder;
import java.sql.Timestamp;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 成员状态机与角色变更（计划 T03；US-ENT-05/06/07/17；§7.12）：
 * 移除/退出走 active→leaving→left＋membership_version+1（同事务两跳，席位即时释放——
 * 占用只计 active）；owner 拒移除/退出（ORG_OWNER_TRANSFER_REQUIRED）；角色变更仅 admin↔member。
 * 锁序＝组织计费主体→组织行→目标成员行（§7.12）；active owner/admin 集合统计在锁内
 * （并发互降仅一笔生效，ORG_LAST_ADMIN_REQUIRED）；已发出单次模型调用沿快照收尾
 * （守卫停轮由 GuardService verdictInTx 成员状态检查承载，不在本服务另建校验）。
 */
@Service
public class MemberService {

    private final JdbcTemplate jdbc;
    private final OrgAccess access;
    private final AuditService audit;
    private final BillingSubjectRepository subjects;
    private final ClockHolder clock;
    private final TransactionTemplate tx;

    public MemberService(
            JdbcTemplate jdbc,
            OrgAccess access,
            AuditService audit,
            BillingSubjectRepository subjects,
            ClockHolder clock,
            TransactionTemplate tx) {
        this.jdbc = jdbc;
        this.access = access;
        this.audit = audit;
        this.subjects = subjects;
        this.clock = clock;
        this.tx = tx;
    }

    /** GET /api/v1/organizations/{id}/members：成员列表（owner/admin；§7.8 Q-1 登记）。 */
    public Map<String, Object> list(SessionPrincipal actor, String organizationId) {
        access.requireManager(actor, organizationId);
        List<Map<String, Object>> rows =
                jdbc.queryForList(
                        "SELECT m.account_id, a.primary_email, m.role, m.status,"
                                + " m.membership_version, m.joined_at, m.left_at"
                                + " FROM business_membership m"
                                + " JOIN business_account a ON a.id = m.account_id"
                                + " WHERE m.organization_id = ?"
                                + " ORDER BY m.joined_at, m.account_id",
                        organizationId);
        List<Map<String, Object>> members =
                rows.stream()
                        .map(
                                row -> {
                                    Map<String, Object> item = new LinkedHashMap<>();
                                    item.put("account_id", row.get("account_id"));
                                    item.put("email", row.get("primary_email"));
                                    item.put("role", row.get("role"));
                                    item.put("status", row.get("status"));
                                    item.put("membership_version", row.get("membership_version"));
                                    item.put("joined_at", row.get("joined_at"));
                                    item.put("left_at", row.get("left_at"));
                                    return item;
                                })
                        .toList();
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("members", members);
        return result;
    }

    /**
     * DELETE /api/v1/organizations/{id}/members/{account_id}：移除成员（US-ENT-05；
     * owner/admin 操作；目标 owner 拒；锁序 §7.12；审计）。
     */
    public Map<String, Object> remove(
            SessionPrincipal actor, String organizationId, String accountId) {
        access.requireManager(actor, organizationId);
        return tx.execute(status -> {
            lockOrg(organizationId);
            Map<String, Object> target = lockMember(organizationId, accountId);
            requireActiveTarget(target, accountId);
            guardOwnerNotTarget(target);
            requireManagersRemain(organizationId, accountId, target);
            int version = walkToLeavingAndLeft(organizationId, accountId);
            audit.append(
                    "membership.remove",
                    actor.accountId(),
                    null,
                    Map.of(
                            "organization_id", organizationId,
                            "account_id", accountId,
                            "before", Map.of("role", target.get("role"), "status", "active",
                                    "membership_version", target.get("membership_version")),
                            "after", Map.of("status", "left", "membership_version", version)));
            return memberSummary(organizationId, accountId, String.valueOf(target.get("role")), version);
        });
    }

    /** POST /api/v1/organizations/{id}/leave：自助退出（US-ENT-06；owner 拒；状态机同移除）。 */
    public Map<String, Object> leave(SessionPrincipal actor, String organizationId) {
        access.requireActiveMember(actor, organizationId);
        return tx.execute(status -> {
            lockOrg(organizationId);
            Map<String, Object> target = lockMember(organizationId, actor.accountId());
            requireActiveTarget(target, actor.accountId());
            guardOwnerNotTarget(target);
            requireManagersRemain(organizationId, actor.accountId(), target);
            int version = walkToLeavingAndLeft(organizationId, actor.accountId());
            audit.append(
                    "membership.leave",
                    actor.accountId(),
                    null,
                    Map.of(
                            "organization_id", organizationId,
                            "account_id", actor.accountId(),
                            "before", Map.of("role", target.get("role"), "status", "active",
                                    "membership_version", target.get("membership_version")),
                            "after", Map.of("status", "left", "membership_version", version)));
            return memberSummary(organizationId, actor.accountId(), String.valueOf(target.get("role")), version);
        });
    }

    /**
     * PATCH /api/v1/organizations/{id}/members/{account_id}/role：角色变更（US-ENT-17；§7.12）。
     * 角色仅 admin↔member；owner 不可经本端点产生或变更（ORG_OWNER_TRANSFER_REQUIRED）；
     * 操作者=目标拒；降级将致 active owner/admin 集合为空拒（锁内统计）。
     */
    public Map<String, Object> changeRole(
            SessionPrincipal actor, String organizationId, String accountId, String newRole) {
        access.requireManager(actor, organizationId);
        if ("owner".equals(newRole)) {
            // owner 不可由本端点产生（§7.12，复用转让码）
            throw new ApiException(
                    ApiError.ORG_OWNER_TRANSFER_REQUIRED,
                    HttpStatus.FORBIDDEN,
                    "owner 仅可经转让流程产生，不可直接变更");
        }
        if (!"admin".equals(newRole) && !"member".equals(newRole)) {
            throw new IllegalArgumentException("角色仅可在 admin/member 间变更");
        }
        return tx.execute(status -> {
            lockOrg(organizationId);
            Map<String, Object> target = lockMember(organizationId, accountId);
            requireActiveTarget(target, accountId);
            // 校验序＝§7.8 登记序：目标为 owner → 自身 → 集合保护（owner 变更自身按目标 owner 拒）
            guardOwnerNotTarget(target);
            if (actor.accountId().equals(accountId)) {
                throw new ApiException(
                        ApiError.ORG_ROLE_SELF_CHANGE_FORBIDDEN,
                        HttpStatus.FORBIDDEN,
                        "不能变更自身角色（须由 owner 或其他 admin 操作）");
            }
            String currentRole = String.valueOf(target.get("role"));
            if (currentRole.equals(newRole)) {
                // 幂等回读：同角色提交不 bump 版本、不写审计（无实际变更）
                return memberSummary(organizationId, accountId, currentRole,
                        ((Number) target.get("membership_version")).intValue());
            }
            requireManagersRemain(organizationId, accountId, target);
            jdbc.update(
                    "UPDATE business_membership SET role = ?, membership_version ="
                            + " membership_version + 1 WHERE organization_id = ? AND account_id = ?"
                            + " AND status = 'active'",
                    newRole,
                    organizationId,
                    accountId);
            int version = ((Number) target.get("membership_version")).intValue() + 1;
            audit.append(
                    "membership.role_change",
                    actor.accountId(),
                    null,
                    Map.of(
                            "organization_id", organizationId,
                            "account_id", accountId,
                            "before", Map.of("role", currentRole),
                            "after", Map.of("role", newRole, "membership_version", version)));
            return memberSummary(organizationId, accountId, newRole, version);
        });
    }

    // ===== 内部装配（锁序：计费主体→组织行→成员行）=====

    private void lockOrg(String organizationId) {
        subjects.ensure("organization", organizationId); // 首触初始化在业务锁事务外（先例 RoundService）
        subjects.lock("organization", organizationId);
        jdbc.queryForMap(
                "SELECT id FROM business_organization WHERE id = ? FOR UPDATE", organizationId);
    }

    private Map<String, Object> lockMember(String organizationId, String accountId) {
        List<Map<String, Object>> rows =
                jdbc.queryForList(
                        "SELECT id, role, status, membership_version FROM business_membership"
                                + " WHERE organization_id = ? AND account_id = ? FOR UPDATE",
                        organizationId,
                        accountId);
        return rows.isEmpty() ? null : rows.get(0);
    }

    private void requireActiveTarget(Map<String, Object> target, String accountId) {
        if (target == null || !"active".equals(target.get("status"))) {
            throw new ApiException(
                    ApiError.ORG_MEMBER_NOT_FOUND,
                    HttpStatus.NOT_FOUND,
                    "目标成员不存在或不属本组织（或已移除）：" + accountId);
        }
    }

    private void guardOwnerNotTarget(Map<String, Object> target) {
        if ("owner".equals(target.get("role"))) {
            throw new ApiException(
                    ApiError.ORG_OWNER_TRANSFER_REQUIRED,
                    HttpStatus.FORBIDDEN,
                    "owner 不可移除/退出/直接变更（须先经转让流程，US-ENT-13）");
        }
    }

    /**
     * 最后管理者集合保护（§7.12 锁内统计）：目标为 admin 时，剔除目标后的 active owner/admin
     * 集合不得为空；owner 在任时恒非空（不误拒 owner 降唯一 admin）。并发互降经组织行锁串行，
     * 后到者在锁内重算集合即拒。
     */
    private void requireManagersRemain(
            String organizationId, String targetAccountId, Map<String, Object> target) {
        if (!"owner".equals(target.get("role")) && !"admin".equals(target.get("role"))) {
            return; // member 移除/退出不影响管理集合
        }
        Integer remaining = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_membership WHERE organization_id = ?"
                        + " AND status = 'active' AND role IN ('owner','admin') AND account_id <> ?",
                Integer.class,
                organizationId,
                targetAccountId);
        if (remaining == null || remaining == 0) {
            throw new ApiException(
                    ApiError.ORG_LAST_ADMIN_REQUIRED,
                    HttpStatus.FORBIDDEN,
                    "变更将致组织无在任 owner/admin，拒绝（须保留至少一名管理者）");
        }
    }

    /** active→leaving→left 同事务两跳（§7.12 状态机；membership_version 恰 +1、left_at 落值）。 */
    private int walkToLeavingAndLeft(String organizationId, String accountId) {
        jdbc.update(
                "UPDATE business_membership SET status = 'leaving', membership_version ="
                        + " membership_version + 1 WHERE organization_id = ? AND account_id = ?"
                        + " AND status = 'active'",
                organizationId,
                accountId);
        jdbc.update(
                "UPDATE business_membership SET status = 'left', left_at = ?"
                        + " WHERE organization_id = ? AND account_id = ? AND status = 'leaving'",
                Timestamp.from(clock.now()),
                organizationId,
                accountId);
        return jdbc.queryForObject(
                "SELECT membership_version FROM business_membership WHERE organization_id = ?"
                        + " AND account_id = ?",
                Integer.class,
                organizationId,
                accountId);
    }

    private Map<String, Object> memberSummary(
            String organizationId, String accountId, String role, int version) {
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("organization_id", organizationId);
        result.put("account_id", accountId);
        result.put("role", role);
        result.put("status", lookupStatus(organizationId, accountId));
        result.put("membership_version", version);
        return result;
    }

    private String lookupStatus(String organizationId, String accountId) {
        return jdbc.queryForObject(
                "SELECT status FROM business_membership WHERE organization_id = ? AND account_id = ?",
                String.class,
                organizationId,
                accountId);
    }
}
