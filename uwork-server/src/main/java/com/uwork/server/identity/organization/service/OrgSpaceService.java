package com.uwork.server.identity.organization.service;

import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.audit.AuditService;
import com.uwork.server.common.SessionPrincipal;
import com.uwork.server.common.ShortId;
import java.sql.Timestamp;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 组织空间元数据（计划 T10；US-ENT-01 云端半边；§8.8）：目录读取=有效成员（组织＋成员状态
 * 实时校验）；创建/改名/归档=owner/admin；同组织 active 名唯一（uq_org_space_name，
 * ORG_SPACE_NAME_TAKEN）；version 递增＋审计；增量同步按 ix_org_space_sync 游标拉取
 * （archived/deleted 墓碑下发，客户端归档收敛不误删）。本阶段不做内容共享
 * （business_space_member 预留位不启用）。
 */
@Service
public class OrgSpaceService {

    private final JdbcTemplate jdbc;
    private final OrgAccess access;
    private final AuditService audit;
    private final TransactionTemplate tx;

    public OrgSpaceService(
            JdbcTemplate jdbc, OrgAccess access, AuditService audit, TransactionTemplate tx) {
        this.jdbc = jdbc;
        this.access = access;
        this.audit = audit;
        this.tx = tx;
    }

    /** GET /api/v1/organizations/{id}/spaces：目录（?since= 增量游标拉取；墓碑随行下发）。 */
    public Map<String, Object> list(
            SessionPrincipal actor, String organizationId, String since) {
        access.requireActiveMember(actor, organizationId);
        List<Map<String, Object>> rows = since == null || since.isBlank()
                ? jdbc.queryForList(
                        "SELECT id, name, status, version, updated_at FROM"
                                + " business_organization_space WHERE organization_id = ?"
                                + " ORDER BY updated_at, id",
                        organizationId)
                : jdbc.queryForList(
                        "SELECT id, name, status, version, updated_at FROM"
                                + " business_organization_space WHERE organization_id = ? AND"
                                + " updated_at > ? ORDER BY updated_at, id",
                        organizationId,
                        Timestamp.valueOf(since));
        String nextCursor = rows.isEmpty()
                ? (since == null || since.isBlank() ? nowIso() : since)
                : String.valueOf(rows.get(rows.size() - 1).get("updated_at"));
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("spaces", rows);
        result.put("next_cursor", nextCursor);
        return result;
    }

    /** POST /api/v1/organizations/{id}/spaces：创建（owner/admin；active 名唯一）。 */
    public Map<String, Object> create(SessionPrincipal actor, String organizationId, String name) {
        access.requireManager(actor, organizationId);
        String validated = validateName(name);
        return tx.execute(status -> {
            try {
                String spaceId = ShortId.next();
                jdbc.update(
                        "INSERT INTO business_organization_space (id, organization_id, name,"
                                + " created_by) VALUES (?, ?, ?, ?)",
                        spaceId,
                        organizationId,
                        validated,
                        actor.accountId());
                audit.append(
                        "space.create",
                        actor.accountId(),
                        null,
                        Map.of("organization_id", organizationId, "space_id", spaceId,
                                "name", validated));
                return rowOf(spaceId);
            } catch (org.springframework.dao.DuplicateKeyException e) {
                throw new ApiException(
                        ApiError.ORG_SPACE_NAME_TAKEN,
                        HttpStatus.CONFLICT,
                        "同组织活跃空间名已存在：" + validated);
            }
        });
    }

    /** PATCH /api/v1/organizations/{id}/spaces/{space_id}：改名/归档（owner/admin；version+1）。 */
    public Map<String, Object> update(
            SessionPrincipal actor,
            String organizationId,
            String spaceId,
            String name,
            Boolean archive) {
        access.requireManager(actor, organizationId);
        if (name == null && archive == null) {
            throw new ApiException(ApiError.ORG_POLICY_INVALID, HttpStatus.BAD_REQUEST, "name/archive 至少一个必填"); // 空间载荷校验失败复用组织域载荷码（无专用登记码，歧义处置留痕）
        }
        String validated = validateName(name);
        return tx.execute(status -> {
            List<Map<String, Object>> rows = jdbc.queryForList(
                    "SELECT id, name, status, version FROM business_organization_space WHERE id = ?"
                            + " AND organization_id = ? FOR UPDATE",
                    spaceId,
                    organizationId);
            if (rows.isEmpty()) {
                throw new ApiException(ApiError.ORG_NOT_FOUND, HttpStatus.NOT_FOUND, "空间不存在或不属本组织"); // 空间寻址无命中复用 ORG_NOT_FOUND（adminCreate owner 账号/套餐版本先例同源）
            }
            Map<String, Object> current = rows.get(0);
            Map<String, Object> before = new LinkedHashMap<>();
            before.put("name", current.get("name"));
            before.put("status", current.get("status"));
            Map<String, Object> after = new LinkedHashMap<>(before);
            if (validated != null) {
                after.put("name", validated);
            }
            if (Boolean.TRUE.equals(archive)) {
                after.put("status", "archived");
            }
            try {
                jdbc.update(
                        "UPDATE business_organization_space SET name = ?, status = ?, version ="
                                + " version + 1 WHERE id = ?",
                        after.get("name"),
                        after.get("status"),
                        spaceId);
            } catch (org.springframework.dao.DuplicateKeyException e) {
                throw new ApiException(
                        ApiError.ORG_SPACE_NAME_TAKEN,
                        HttpStatus.CONFLICT,
                        "同组织活跃空间名已存在：" + validated);
            }
            audit.append(
                    "space.update",
                    actor.accountId(),
                    null,
                    Map.of("organization_id", organizationId, "space_id", spaceId,
                            "before", before, "after", after));
            return rowOf(spaceId);
        });
    }

    // ===== 内部装配 =====

    private Map<String, Object> rowOf(String spaceId) {
        return jdbc.queryForMap(
                "SELECT id, name, status, version, created_at, updated_at FROM"
                        + " business_organization_space WHERE id = ?",
                spaceId);
    }

    private String validateName(String name) {
        if (name == null) {
            return null;
        }
        String trimmed = name.trim();
        if (trimmed.isEmpty() || trimmed.length() > 128) {
            throw new ApiException(
                    ApiError.ORG_NAME_INVALID, HttpStatus.BAD_REQUEST, "空间名称须为 1~128 字符");
        }
        return trimmed;
    }

    private String nowIso() {
        return String.valueOf(jdbc.queryForObject(
                "SELECT NOW(6)", Timestamp.class));
    }
}
