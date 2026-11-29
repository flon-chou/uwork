package com.uwork.server.identity.organization.service;

import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/** 组织固定席位下限：组织行锁内按 active 成员与有效 pending 邀请复核。 */
@Component
public class OrganizationSeatGuard implements com.uwork.server.commerce.model.OrganizationSeatGuardPort {

    private final JdbcTemplate jdbc;

    public OrganizationSeatGuard(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void requireTargetSeats(String organizationId, int targetSeats) {
        String conflict = validateLocked(organizationId, targetSeats);
        if (conflict != null) {
            throw new ApiException(
                    ApiError.ORG_SEAT_REDUCE_BLOCKED, HttpStatus.CONFLICT, conflict);
        }
    }

    public String validateLocked(String organizationId, int targetSeats) {
        jdbc.queryForMap(
                "SELECT id FROM business_organization WHERE id = ? FOR UPDATE", organizationId);
        Map<String, Object> counts = jdbc.queryForMap(
                "SELECT (SELECT COUNT(*) FROM business_membership WHERE organization_id = ?"
                        + " AND status = 'active') AS active_members,"
                        + " (SELECT COUNT(*) FROM business_organization_invitation"
                        + " WHERE organization_id = ? AND status = 'pending'"
                        + " AND expires_at > NOW(6)) AS pending_invitations",
                organizationId,
                organizationId);
        int active = ((Number) counts.get("active_members")).intValue();
        int pending = ((Number) counts.get("pending_invitations")).intValue();
        if (targetSeats < active + pending) {
            return "ORG_SEAT_REDUCE_BLOCKED: 目标席位 " + targetSeats + " < active " + active
                    + " + pending " + pending;
        }
        return null;
    }
}
