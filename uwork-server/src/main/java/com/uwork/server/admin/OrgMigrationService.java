package com.uwork.server.admin;

import com.uwork.server.platform.audit.OperatorAuditWriter;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.ApiError;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

/**
 * 组织迁入编排（US-PLT-12；§7.4.6；Q-7：组织域阶段 4 未就绪——本类只落查询编排与重发/完成，
 * 建组织、组织套餐/席位开通、CSV 批量邀请（US-ENT-03 能力）与端到端联调随组织域收口）。
 * 红线：不迁移旧组织体与用户数据（全程无旧数据写入路径——成员一律新注册）。
 * 重发计数：按 system_audit_event 的 admin.org-migration.resent 行计数（DDL 邀请表无重发列，审计即操作日志）。
 */
@Service
public class OrgMigrationService {

    private static final int MAX_RESEND = 3;

    private final JdbcTemplate jdbc;
    private final OperatorAuditWriter audit;
    private final com.uwork.server.organization.InvitationService invitations;

    public OrgMigrationService(
            JdbcTemplate jdbc,
            OperatorAuditWriter audit,
            com.uwork.server.organization.InvitationService invitations) {
        this.jdbc = jdbc;
        this.audit = audit;
        this.invitations = invitations;
    }

    /** 核验看板：名单 vs 已加入 vs 席位差异＋各邀请重发计数。 */
    public Map<String, Object> dashboard(String orgId) {
        requireOrganization(orgId);
        Map<String, Object> org = jdbc.queryForMap(
                "SELECT id, name, status FROM business_organization WHERE id = ?", orgId);
        List<Map<String, Object>> invitations = jdbc.queryForList(
                "SELECT id, invited_email, status, accepted_by, expires_at FROM"
                        + " business_organization_invitation WHERE organization_id = ?"
                        + " ORDER BY invited_email",
                orgId);
        long pending = invitations.stream().filter(i -> "pending".equals(i.get("status"))).count();
        long accepted = invitations.stream().filter(i -> "accepted".equals(i.get("status"))).count();
        Integer seats = jdbc.queryForObject(
                "SELECT COALESCE(SUM(ps.seat_count), 0) FROM business_subscription s"
                        + " JOIN business_plan_snapshot ps ON ps.id = s.plan_snapshot_id"
                        + " WHERE s.owner_type = 'organization' AND s.owner_id = ?"
                        + " AND s.status IN ('active','past_due')",
                Integer.class, orgId);
        List<Map<String, Object>> board = new ArrayList<>();
        for (Map<String, Object> invitation : invitations) {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("invitation_id", invitation.get("id"));
            row.put("invited_email", invitation.get("invited_email"));
            row.put("status", invitation.get("status"));
            row.put("joined", invitation.get("accepted_by") != null);
            row.put("resend_count", resendCount(String.valueOf(invitation.get("id"))));
            board.add(row);
        }
        Boolean completed = jdbc.queryForObject(
                "SELECT COUNT(*) > 0 FROM system_audit_event WHERE action ="
                        + " 'admin.org-migration.completed' AND subject_type = 'organization' AND subject_id = ?",
                Boolean.class, orgId);
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("organization", org);
        result.put("summary", Map.of(
                "listed", invitations.size(),
                "joined", accepted,
                "pending", pending,
                "seats", seats == null ? 0 : seats));
        result.put("board", board);
        result.put("migration_completed", Boolean.TRUE.equals(completed));
        return result;
    }

    /** 对未响应者重发（单邀请 ≤3 次；超限拒绝并提示回告客户负责人）。 */
    public Map<String, Object> resendPending(String orgId, List<String> invitationIds) {
        requireOrganization(orgId);
        List<Map<String, Object>> resent = new ArrayList<>();
        List<Map<String, Object>> rejected = new ArrayList<>();
        for (String invitationId : invitationIds == null ? List.<String>of() : invitationIds) {
            Map<String, Object> invitation = jdbc.queryForList(
                            "SELECT id, invited_email, status FROM business_organization_invitation"
                                    + " WHERE organization_id = ? AND id = ?", orgId, invitationId)
                    .stream().findFirst().orElse(null);
            if (invitation == null || !"pending".equals(invitation.get("status"))) {
                Map<String, Object> rejection = new LinkedHashMap<>();
                rejection.put("invitation_id", invitationId);
                rejection.put("reason", "邀请不存在或非待响应状态");
                rejected.add(rejection);
                continue;
            }
            int count = resendCount(invitationId);
            if (count >= MAX_RESEND) {
                Map<String, Object> rejection = new LinkedHashMap<>();
                rejection.put("invitation_id", invitationId);
                rejection.put("reason", "重发已达上限（≤3 次），逾期名单请回告客户方负责人");
                rejected.add(rejection);
                continue;
            }
            try {
                // 迁入重发同源（§7.4.6 整改登记）：轮换 token、重置 72h、邮件含 /invite/{token}
                invitations.resendAsOperator(invitationId);
            } catch (ApiException e) {
                Map<String, Object> failure = new LinkedHashMap<>();
                failure.put("invitation_id", invitationId);
                failure.put("reason", "重发失败：" + e.getMessage());
                rejected.add(failure);
                continue;
            }
            audit.write(
                    "admin.org-migration.resent",
                    "organization_invitation",
                    invitationId,
                    Map.of("resend_count", count),
                    Map.of("resend_count", count + 1));
            Map<String, Object> ok = new LinkedHashMap<>();
            ok.put("invitation_id", invitationId);
            ok.put("resend_count", count + 1);
            resent.add(ok);
        }
        return Map.of("resent", resent, "rejected", rejected);
    }

    /** 标记迁入完成（审计留痕；看板终态）。 */
    public Map<String, Object> complete(String orgId) {
        requireOrganization(orgId);
        audit.write(
                "admin.org-migration.completed",
                "organization",
                orgId,
                null,
                Map.of("result", "migration_completed"));
        return dashboard(orgId);
    }

    /**
     * 迁入 CSV 建邀请（§7.4.6 步骤 3~4 的 HTTP 化，2026-11-22 T04 登记）：与组织侧
     * POST /api/v1/organizations/{id}/invitations 同源（同一 InvitationService 校验/发信/
     * 失败清单），运营侧无第二套规则；重发 ≤3 审计计数口径不变。
     */
    public Map<String, Object> importInvitations(String orgId, String operator, byte[] csv) {
        requireOrganization(orgId);
        return invitations.importCsvAsOperator(orgId, operator, csv);
    }

    private void requireOrganization(String orgId) {
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_organization WHERE id = ?", Integer.class, orgId);
        if (count == null || count == 0) {
            throw new ApiException(ApiError.ORG_NOT_FOUND, HttpStatus.NOT_FOUND, "组织不存在：" + orgId);
        }
    }

    private int resendCount(String invitationId) {
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.org-migration.resent'"
                        + " AND subject_type = 'organization_invitation' AND subject_id = ?",
                Integer.class, invitationId);
        return count == null ? 0 : count;
    }
}
