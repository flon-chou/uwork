package com.uwork.server.organization;

import com.uwork.server.shared.ClockHolder;
import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import com.uwork.server.auth.dto.SessionPrincipal;
import java.math.BigDecimal;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

/**
 * 组织端点访问控制（计划 T02；软件设计 §7.8 Q-2 登记）：服务层逐请求实时校验
 * membership 当前 status＋role（P-2——不引角色缓存、不做网关旁路，US-ENT-05/17 即时失效判据）。
 */
@Service
public class OrgAccess {

    private final JdbcTemplate jdbc;
    private final ClockHolder clock;

    public OrgAccess(JdbcTemplate jdbc, ClockHolder clock) {
        this.jdbc = jdbc;
        this.clock = clock;
    }

    /** 通过校验的成员身份（role ∈ owner/admin/member；status='active'）。 */
    public record Membership(String organizationId, String accountId, String role) {}

    /** 组织存在性（`ORG_NOT_FOUND`）＋有效成员（非 active/非成员拒 `ORG_ACCESS_DENIED`）。 */
    public Membership requireActiveMember(SessionPrincipal principal, String organizationId) {
        requireOrganizationExists(organizationId);
        java.util.List<String> roles =
                jdbc.queryForList(
                        "SELECT role FROM business_membership WHERE organization_id = ?"
                                + " AND account_id = ? AND status = 'active'",
                        String.class,
                        organizationId,
                        principal.accountId());
        if (roles.isEmpty()) {
            throw new ApiException(
                    ApiError.ORG_ACCESS_DENIED, HttpStatus.FORBIDDEN, "非本组织有效成员");
        }
        return new Membership(organizationId, principal.accountId(), roles.get(0));
    }

    /** 管理角色门槛：owner/admin 通过；member/非成员/非 active 拒（T02 接口契约）。 */
    public Membership requireManager(SessionPrincipal principal, String organizationId) {
        Membership membership = requireActiveMember(principal, organizationId);
        if (!"owner".equals(membership.role()) && !"admin".equals(membership.role())) {
            throw new ApiException(
                    ApiError.ORG_ACCESS_DENIED, HttpStatus.FORBIDDEN, "需要组织 owner/admin 管理角色");
        }
        return membership;
    }

    /** 组织存在性校验（寻址无命中即 `ORG_NOT_FOUND`，§7.8）。 */
    public void requireOrganizationExists(String organizationId) {
        Integer count =
                jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_organization WHERE id = ?",
                        Integer.class,
                        organizationId);
        if (count == null || count == 0) {
            throw new ApiException(ApiError.ORG_NOT_FOUND, HttpStatus.NOT_FOUND, "组织不存在");
        }
    }

    /** 席位总量（P-4 口径：SUM(plan_version.seat_count) WHERE subscription.status IN (active,past_due)）。 */
    public int effectiveSeats(String organizationId) {
        BigDecimal seats =
                jdbc.queryForObject(
                        "SELECT COALESCE(SUM(pv.seat_count), 0) FROM business_subscription s"
                                + " JOIN business_plan_version pv ON pv.id = s.plan_version_id"
                                + " WHERE s.owner_type = 'organization' AND s.owner_id = ?"
                                + " AND s.status IN ('active','past_due')",
                        BigDecimal.class,
                        organizationId);
        return seats == null ? 0 : seats.intValue();
    }

    /** 席位三数之二：active 成员占用（§7.11：pending 邀请不占席位、left/invited 不算占用）。 */
    public int activeMemberCount(String organizationId) {
        Integer count =
                jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_membership WHERE organization_id = ?"
                                + " AND status = 'active'",
                        Integer.class,
                        organizationId);
        return count == null ? 0 : count;
    }

    /** 席位三数之三：有效 pending 邀请数（§7.11；口径＝status='pending' AND expires_at>now——整改 F-08）。 */
    public int pendingInvitationCount(String organizationId) {
        Integer count =
                jdbc.queryForObject(
                        "SELECT COUNT(*) FROM business_organization_invitation WHERE organization_id = ?"
                                + " AND status = 'pending' AND expires_at > NOW(6)",
                        Integer.class,
                        organizationId);
        return count == null ? 0 : count;
    }
}
