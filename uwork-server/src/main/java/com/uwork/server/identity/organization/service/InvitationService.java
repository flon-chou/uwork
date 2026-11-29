package com.uwork.server.identity.organization.service;

import com.uwork.server.platform.mail.service.MailConfigService;
import com.uwork.server.identity.account.service.RegistrationService;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.AuditPort;
import com.uwork.server.common.AuditPort;
import com.uwork.server.common.SessionPrincipal;
import com.uwork.server.platform.mail.model.MailMessage;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.ShortId;
import java.nio.charset.StandardCharsets;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 邀请链（计划 T04；US-ENT-02/03/04；§7.4）：创建（单个/CSV）、四态管理、重发（组织侧无次数
 * 限制——≤3 仅迁入工具 §7.4.6，两侧不混用）、撤销、接受；72h 到期＝每日任务置 expired＋读取时
 * 惰性兜底（任务面 T09）；席位创建/接受双重校验（P-4，以接受时为准）；token 明文仅入邮件链接
 * （落地页 /invite/{token}，P-7）。
 */
@Service
public class InvitationService {

    static final Duration VALIDITY = Duration.ofHours(72);

    private final JdbcTemplate jdbc;
    private final OrgAccess access;
    private final InvitationTokenService tokens;
    private final AuditPort audit;
    private final com.uwork.server.platform.mail.service.MailConfigService mail;
    private final ClockHolder clock;
    private final TransactionTemplate tx;
    private final AuditPort adminAudit;
    private final String baseUrl;

    public InvitationService(
            JdbcTemplate jdbc,
            OrgAccess access,
            InvitationTokenService tokens,
            AuditPort audit,
            com.uwork.server.platform.mail.service.MailConfigService mail,
            ClockHolder clock,
            TransactionTemplate tx,
            AuditPort adminAudit,
            @Value("${uwork.invite.base-url:https://cloud.uwork.example}") String baseUrl) {
        this.jdbc = jdbc;
        this.access = access;
        this.tokens = tokens;
        this.audit = audit;
        this.mail = mail;
        this.clock = clock;
        this.tx = tx;
        this.adminAudit = adminAudit;
        this.baseUrl = baseUrl;
    }

    /** POST /api/v1/organizations/{id}/invitations（JSON 单个）：pending 幂等复用/已是成员幂等。 */
    public Map<String, Object> create(
            SessionPrincipal actor, String organizationId, String email, String role) {
        access.requireManager(actor, organizationId);
        Outcome outcome = tx.execute(status -> createOne(organizationId, actor.accountId(), email, role, false));
        if (outcome.kind() == Kind.FAILED) {
            // 邀请载荷校验失败（角色/邮箱格式）——无邀请载荷专用登记码，组织域载荷校验统一复用 ORG_POLICY_INVALID（歧义处置留痕；新增码须先登记文档，非本泳道边界）
            throw new ApiException(ApiError.ORG_POLICY_INVALID, HttpStatus.BAD_REQUEST, outcome.reason());
        }
        return outcome.body();
    }

    /** POST /api/v1/organizations/{id}/invitations（multipart CSV）：逐行校验、逐个发信、失败清单。 */
    public Map<String, Object> importCsv(
            SessionPrincipal actor, String organizationId, byte[] csvBytes) {
        access.requireManager(actor, organizationId);
        return importCsvRows(organizationId, actor.accountId(), csvBytes, false);
    }

    /** 迁入 CSV 同源入口（§7.4.6 步骤 3~4；operator 经 OrgMigrationService 调用，无第二套规则）。 */
    public Map<String, Object> importCsvAsOperator(
            String organizationId, String operator, byte[] csvBytes) {
        access.requireOrganizationExists(organizationId);
        return importCsvRows(organizationId, operator, csvBytes, true);
    }

    private Map<String, Object> importCsvRows(
            String organizationId, String actor, byte[] csvBytes, boolean operatorChannel) {
        List<String> lines = new String(csvBytes == null ? new byte[0] : csvBytes, StandardCharsets.UTF_8)
                .lines()
                .filter(line -> !line.isBlank())
                .toList();
        List<String> created = new ArrayList<>();
        List<String> reused = new ArrayList<>();
        List<String> alreadyMember = new ArrayList<>();
        List<Map<String, Object>> failed = new ArrayList<>();
        boolean header = true;
        for (String raw : lines) {
            String line = raw.trim();
            if (header && (line.toLowerCase().startsWith("mail") || line.toLowerCase().startsWith("email"))) {
                header = false;
                continue;
            }
            String[] parts = line.split(",", 2);
            String email = parts[0].trim();
            String role = parts.length > 1 && !parts[1].trim().isEmpty() ? parts[1].trim() : "member";
            Outcome outcome;
            try {
                // 行级事务（整改 F-12）：发信失败回滚该行插入并计入失败清单，不中断整批
                outcome = tx.execute(status -> createOne(organizationId, actor, email, role, true));
            } catch (ApiException e) {
                Map<String, Object> failure = new LinkedHashMap<>();
                failure.put("line", line);
                failure.put("email", email);
                failure.put("reason", String.valueOf(e.getMessage()));
                failed.add(failure);
                continue;
            }
            switch (outcome.kind) {
                case CREATED -> created.add(email);
                case REUSED -> reused.add(email);
                case ALREADY_MEMBER -> alreadyMember.add(email);
                case FAILED -> {
                    Map<String, Object> failure = new LinkedHashMap<>();
                    failure.put("line", line);
                    failure.put("email", email);
                    failure.put("reason", outcome.reason);
                    failed.add(failure);
                }
            }
        }
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("created", created);
        result.put("reused", reused);
        result.put("already_member", alreadyMember);
        result.put("failed", failed);
        if (operatorChannel) {
            // 运营迁入 CSV 审计通道统一 AuditPort（actor_type=operator；P-3；整改 F-14）
            adminAudit.write(
                    "invitation.csv_import",
                    "organization",
                    organizationId,
                    null,
                    Map.of(
                            "created", created.size(),
                            "reused", reused.size(),
                            "already_member", alreadyMember.size(),
                            "failed", failed.size()));
        } else {
            audit.append(
                    "invitation.csv_import",
                    actor,
                    null,
                    Map.of(
                            "organization_id", organizationId,
                            "created", created.size(),
                            "reused", reused.size(),
                            "already_member", alreadyMember.size(),
                            "failed", failed.size()));
        }
        return result;
    }

    /** GET /api/v1/organizations/{id}/invitations：四态列表（owner/admin）。 */
    public Map<String, Object> list(SessionPrincipal actor, String organizationId) {
        access.requireManager(actor, organizationId);
        List<Map<String, Object>> invitations =
                jdbc.queryForList(
                        "SELECT id, invited_email, role, status, invited_by, expires_at,"
                                + " accepted_by, accepted_at, created_at FROM"
                                + " business_organization_invitation WHERE organization_id = ?"
                                + " ORDER BY created_at, id",
                        organizationId);
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("invitations", invitations);
        return result;
    }

    /**
     * POST /api/v1/invitations/{token}/resend：重置过期幂等（§7.4.4；组织侧无次数限制）。
     * 定址歧义处置（Q-1 登记路径为 token 形）：管理页经列表拿 invitation ID——本端点双定址，
     * 先按 token 哈希命中（保被邀侧链接语境、复用原 token 重发），未命中再按 invitation ID
     * 命中（明文不在管理面可见，换新 token 重发）；两者皆不匹配才 INVITATION_NOT_FOUND。
     */
    public Map<String, Object> resend(SessionPrincipal actor, String address) {
        Managed managed = requireManagedPending(actor, address);
        Map<String, Object> invitation = managed.invitation();
        String organizationId = String.valueOf(invitation.get("organization_id"));
        String email = String.valueOf(invitation.get("invited_email"));
        if (managed.plaintextToken() != null) {
            // 组织侧复用原 token：仅重置过期（§7.4.4 幂等）
            jdbc.update(
                    "UPDATE business_organization_invitation SET expires_at = ? WHERE id = ?",
                    Timestamp.from(clock.now().plus(VALIDITY)),
                    invitation.get("id"));
            sendInvitationMail(email, managed.plaintextToken(), String.valueOf(invitation.get("role")));
        } else {
            // 管理面明文不可见：轮换 token 重发（与迁入侧同一核心）
            resendCore(invitation);
        }
        audit.append(
                "invitation.resent",
                actor.accountId(),
                null,
                Map.of("organization_id", organizationId, "invitation_id", invitation.get("id")));
        Map<String, Object> result = summaryOf(invitation);
        result.put("expires_at", Timestamp.from(clock.now().plus(VALIDITY)));
        return result;
    }

    /** DELETE /api/v1/invitations/{token}：撤销立即 revoked；记录保留不物理删除；幂等（双定址同上）。 */
    public Map<String, Object> revoke(SessionPrincipal actor, String address) {
        Map<String, Object> invitation = requireManaged(actor, address).invitation();
        String status = String.valueOf(invitation.get("status"));
        if (!"pending".equals(status) && !"revoked".equals(status)) {
            throw new ApiException(
                    ApiError.ORDER_INVALID_STATE, HttpStatus.CONFLICT, "仅待响应或已撤销邀请可执行撤销（当前 " + status + "）"); // 邀请状态机冲突复用登记状态码（无邀请状态专用码，歧义处置留痕）
        }
        if ("pending".equals(status)) {
            jdbc.update(
                    "UPDATE business_organization_invitation SET status = 'revoked' WHERE id = ?",
                    invitation.get("id"));
            audit.append(
                    "invitation.revoked",
                    actor.accountId(),
                    null,
                    Map.of(
                            "organization_id", invitation.get("organization_id"),
                            "invitation_id", invitation.get("id")));
        }
        Map<String, Object> result = summaryOf(invitation);
        result.put("status", "revoked");
        return result;
    }

    /**
     * POST /api/v1/invitations/{token}/accept：已注册账号接受（§7.4.3）。
     * 校验序：寻址→到期（惰性兜底）→状态→邮箱一致→已是成员幂等→单归属→席位（组织行锁内）。
     */
    public Map<String, Object> accept(SessionPrincipal principal, String token) {
        Map<String, Object> invitation = findByToken(token);
        requireNotExpired(invitation);
        requirePending(invitation);
        String organizationId = String.valueOf(invitation.get("organization_id"));
        String invitedEmail = String.valueOf(invitation.get("invited_email"));
        String principalEmail = String.valueOf(jdbc.queryForObject(
                "SELECT primary_email FROM business_account WHERE id = ?",
                String.class,
                principal.accountId()));
        if (!invitedEmail.equals(principalEmail)) {
            throw new ApiException(
                    ApiError.INVITATION_EMAIL_MISMATCH,
                    HttpStatus.FORBIDDEN,
                    "邀请邮箱与当前账号邮箱不一致，请用被邀邮箱登录后接受");
        }
        List<String> currentRole = jdbc.queryForList(
                "SELECT role FROM business_membership WHERE organization_id = ? AND account_id = ?"
                        + " AND status IN ('active','suspended','leaving')",
                String.class,
                organizationId,
                principal.accountId());
        if (!currentRole.isEmpty()) {
            // 已是本组织成员：幂等（邀请置 accepted，不重复建关系）
            jdbc.update(
                    "UPDATE business_organization_invitation SET status = 'accepted', accepted_by = ?,"
                            + " accepted_at = ? WHERE id = ?",
                    principal.accountId(),
                    Timestamp.from(clock.now()),
                    invitation.get("id"));
            Map<String, Object> result = new LinkedHashMap<>();
            result.put("status", "accepted");
            result.put("already_member", true);
            return result;
        }
        Boolean occupied = jdbc.queryForObject(
                "SELECT COUNT(*) > 0 FROM business_membership WHERE account_id = ?"
                        + " AND status IN ('active','suspended','leaving')",
                Boolean.class,
                principal.accountId());
        if (Boolean.TRUE.equals(occupied)) {
            throw new ApiException(
                    ApiError.ACCOUNT_ALREADY_IN_ORGANIZATION,
                    HttpStatus.CONFLICT,
                    "该账号已归属其他组织（MVP 单归属，P-3）");
        }
        return tx.execute(status -> {
            jdbc.queryForMap(
                    "SELECT id FROM business_organization WHERE id = ? FOR UPDATE", organizationId);
            Integer activeMembers = access.activeMemberCount(organizationId);
            if (activeMembers + 1 > access.effectiveSeats(organizationId)) {
                throw new ApiException(
                        ApiError.ORG_SEAT_FULL,
                        HttpStatus.CONFLICT,
                        "组织席位已满，邀请保留待扩容后接受（引导管理员升级套餐）");
            }
            jdbc.update(
                    "INSERT INTO business_membership (id, organization_id, account_id, role, status,"
                            + " membership_version, joined_at) VALUES (?, ?, ?, ?, 'active', 1, ?)",
                    ShortId.next(),
                    organizationId,
                    principal.accountId(),
                    invitation.get("role"),
                    Timestamp.from(clock.now()));
            jdbc.update(
                    "UPDATE business_organization_invitation SET status = 'accepted', accepted_by = ?,"
                            + " accepted_at = ? WHERE id = ?",
                    principal.accountId(),
                    Timestamp.from(clock.now()),
                    invitation.get("id"));
            audit.append(
                    "invitation.accepted",
                    principal.accountId(),
                    null,
                    Map.of(
                            "organization_id", organizationId,
                            "invitation_id", invitation.get("id"),
                            "channel", "registered_accept"));
            Map<String, Object> result = new LinkedHashMap<>();
            result.put("status", "accepted");
            result.put("already_member", false);
            result.put("role", invitation.get("role"));
            return result;
        });
    }

    // ===== 一步建号消费入口（auth RegistrationService.registerInvited 分支调用；§7.4.2）=====

    /** 解析待接受邀请（寻址→到期惰性兜底→状态；不写库，建号事务内再绑定）。 */
    public Map<String, Object> resolveForRegistration(String token) {
        Map<String, Object> invitation = findByToken(token);
        requireNotExpired(invitation);
        requirePending(invitation);
        return invitation;
    }

    /**
     * 建号事务内绑定成员关系（组织行锁内席位校验；席位满抛 ORG_SEAT_FULL——外层事务整体回滚
     * 不留半账号）；邀请置 accepted；审计 invitation.accepted（channel=invited_register）。
     */
    public void bindRegisteredMember(
            String invitationId, String organizationId, String accountId, String role) {
        jdbc.queryForMap(
                "SELECT id FROM business_organization WHERE id = ? FOR UPDATE", organizationId);
        if (access.activeMemberCount(organizationId) + 1 > access.effectiveSeats(organizationId)) {
            throw new ApiException(
                    ApiError.ORG_SEAT_FULL,
                    HttpStatus.CONFLICT,
                    "组织席位已满，无法完成建号加入（请管理员扩容后重试）");
        }
        jdbc.update(
                "INSERT INTO business_membership (id, organization_id, account_id, role, status,"
                        + " membership_version, joined_at) VALUES (?, ?, ?, ?, 'active', 1, ?)",
                ShortId.next(),
                organizationId,
                accountId,
                role,
                Timestamp.from(clock.now()));
        jdbc.update(
                "UPDATE business_organization_invitation SET status = 'accepted', accepted_by = ?,"
                        + " accepted_at = ? WHERE id = ?",
                accountId,
                Timestamp.from(clock.now()),
                invitationId);
        audit.append(
                "invitation.accepted",
                accountId,
                null,
                Map.of(
                        "organization_id", organizationId,
                        "invitation_id", invitationId,
                        "channel", "invited_register"));
    }

    // ===== 内部装配 =====

    private enum Kind {
        CREATED, REUSED, ALREADY_MEMBER, FAILED
    }

    private record Outcome(Kind kind, Map<String, Object> body, String reason) {}

    /** 单条邀请创建（CSV 行/JSON 共用）：席位校验含 pending（§7.11 缩减同口径）。 */
    private Outcome createOne(
            String organizationId, String actor, String email, String role, boolean fromCsv) {
        String normalized = email == null ? "" : email.strip().toLowerCase();
        if (!"admin".equals(role) && !"member".equals(role)) {
            return new Outcome(
                    Kind.FAILED, null, "角色非法（仅 admin/member，owner 只能转让不能邀请产生）");
        }
        if (!normalized.matches("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$")) {
            return new Outcome(Kind.FAILED, null, "邮箱格式非法");
        }
        // 已是成员 → 幂等返回
        Integer memberHits = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_membership m JOIN business_account a ON a.id ="
                        + " m.account_id WHERE m.organization_id = ? AND a.primary_email = ?"
                        + " AND m.status IN ('active','suspended','leaving')",
                Integer.class,
                organizationId,
                normalized);
        if (memberHits != null && memberHits > 0) {
            Map<String, Object> body = new LinkedHashMap<>();
            body.put("email", normalized);
            body.put("status", "already_member");
            return new Outcome(Kind.ALREADY_MEMBER, body, null);
        }
        // pending 幂等复用（uq_invitation_pending 兜底并发）
        List<Map<String, Object>> pending = jdbc.queryForList(
                "SELECT id, role, token_hash FROM business_organization_invitation"
                        + " WHERE organization_id = ? AND invited_email = ? AND status = 'pending'",
                organizationId,
                normalized);
        if (!pending.isEmpty()) {
            resendPendingMail(pending.get(0), normalized);
            Map<String, Object> body = new LinkedHashMap<>();
            body.put("email", normalized);
            body.put("status", "pending");
            body.put("replayed", true);
            return new Outcome(Kind.REUSED, body, null);
        }
        // 席位校验：仅按 active 成员计（pending 不占席——§7.11 原文；整改 F-07 回登记口径）
        int active = access.activeMemberCount(organizationId);
        if (active + 1 > access.effectiveSeats(organizationId)) {
            if (fromCsv) {
                return new Outcome(Kind.FAILED, null, "席位不足（ORG_SEAT_FULL，请先扩容）");
            }
            throw new ApiException(
                    ApiError.ORG_SEAT_FULL,
                    HttpStatus.CONFLICT,
                    "组织席位已满（active " + active + " + 1 > 席位 "
                            + access.effectiveSeats(organizationId)
                            + "），请升级套餐扩容");
        }
        InvitationTokenService.Issued issued = tokens.issue();
        String invitationId = ShortId.next();
        Instant now = clock.now();
        try {
            jdbc.update(
                    "INSERT INTO business_organization_invitation (id, organization_id,"
                            + " invited_email, role, token_hash, invited_by, expires_at, status)"
                            + " VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')",
                    invitationId,
                    organizationId,
                    normalized,
                    role,
                    issued.hash(),
                    actor,
                    Timestamp.from(now.plus(VALIDITY)));
        } catch (org.springframework.dao.DuplicateKeyException e) {
            // 并发同邮箱：回读 pending 幂等复用
            resendPendingMail(
                    jdbc.queryForMap(
                            "SELECT id, role, token_hash FROM business_organization_invitation"
                                    + " WHERE organization_id = ? AND invited_email = ? AND status ="
                                    + " 'pending'",
                            organizationId,
                            normalized),
                    normalized);
            Map<String, Object> body = new LinkedHashMap<>();
            body.put("email", normalized);
            body.put("status", "pending");
            body.put("replayed", true);
            return new Outcome(Kind.REUSED, body, null);
        }
        sendInvitationMail(normalized, issued.plaintext(), role);
        audit.append(
                fromCsv ? "invitation.csv_created" : "invitation.created",
                actor,
                null,
                Map.of("organization_id", organizationId, "invitation_id", invitationId,
                        "email", normalized, "role", role));
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("id", invitationId);
        body.put("email", normalized);
        body.put("role", role);
        body.put("status", "pending");
        body.put("replayed", false);
        body.put("expires_at", Timestamp.from(now.plus(VALIDITY)));
        return new Outcome(Kind.CREATED, body, null);
    }

    /** pending 复用重发：与迁入重发同一核心（轮换 token＋重置 72h＋链接邮件；§7.4.4/§7.4.6 同源）。 */
    private void resendPendingMail(Map<String, Object> pendingRow, String email) {
        resendCore(pendingRow);
    }

    /**
     * 同源重发核心（整改 F-09）：轮换 token＋重置 72h＋邮件正文含 /invite/{token}；
     * 组织侧重发（明文不可见分支）与迁入工具重发共用本机制，不设第二套发送规则。
     */
    private void resendCore(Map<String, Object> invitation) {
        InvitationTokenService.Issued issued = tokens.issue();
        jdbc.update(
                "UPDATE business_organization_invitation SET token_hash = ?, expires_at = ?"
                        + " WHERE id = ?",
                issued.hash(),
                Timestamp.from(clock.now().plus(VALIDITY)),
                invitation.get("id"));
        sendInvitationMail(
                String.valueOf(invitation.get("invited_email")),
                issued.plaintext(),
                String.valueOf(invitation.get("role")));
    }

    /**
     * 迁入工具重发入口（§7.4.6 整改登记：复用 InvitationService.resend 同源语义）；
     * ≤3 次审计计数口径保留在迁入侧（OrgMigrationService），本方法不写迁入审计。
     */
    public Map<String, Object> resendAsOperator(String invitationId) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT id, organization_id, invited_email, role, status FROM"
                        + " business_organization_invitation WHERE id = ?",
                invitationId);
        if (rows.isEmpty()) {
            throw notFound();
        }
        Map<String, Object> invitation = rows.get(0);
        requirePending(invitation);
        resendCore(invitation);
        return summaryOf(invitation);
    }

    /** 邀请邮件：链接＝受控落地页（/invite/{token}，P-7），正文不含其他凭证。 */
    private void sendInvitationMail(String email, String token, String role) {
        String link = baseUrl + "/invite/" + token;
        mail.send(new MailMessage(
                email,
                "UWork 组织邀请",
                "您（" + email + "）被邀请加入 UWork 组织（角色：" + role
                        + "）。请在 72 小时内点击链接完成加入：\n"
                        + link + "\n若未安装 UWork 客户端，链接将引导下载。"));
    }

    /** 欢迎邮件（注册后补发，不阻塞流程；§7.4.2）。 */
    public void sendWelcomeMail(String email) {
        mail.send(new MailMessage(
                email, "欢迎加入 UWork", "欢迎加入 UWork！您（" + email + "）的账号已创建并加入组织。"));
    }

    private Map<String, Object> findByToken(String token) {
        if (token == null || token.isBlank()) {
            throw notFound();
        }
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT id, organization_id, invited_email, role, token_hash, status, expires_at"
                        + " FROM business_organization_invitation WHERE token_hash = ?",
                tokens.hashOf(token));
        if (rows.isEmpty()) {
            throw notFound();
        }
        return rows.get(0);
    }

    /** 到期惰性兜底：过期即置 expired 再拒（P-6；每日任务 T09 补全量扫描）。 */
    private void requireNotExpired(Map<String, Object> invitation) {
        Timestamp expiresAt = (Timestamp) invitation.get("expires_at");
        if (expiresAt != null && expiresAt.toInstant().isBefore(clock.now())) {
            jdbc.update(
                    "UPDATE business_organization_invitation SET status = 'expired' WHERE id = ?"
                            + " AND status = 'pending'",
                    invitation.get("id"));
            throw new ApiException(
                    ApiError.INVITATION_EXPIRED,
                    HttpStatus.CONFLICT,
                    "邀请已过期（72 小时有效期），请联系管理员重发");
        }
    }

    private void requirePending(Map<String, Object> invitation) {
        String status = String.valueOf(invitation.get("status"));
        if (!"pending".equals(status)) {
            throw new ApiException(
                    ApiError.ORDER_INVALID_STATE, HttpStatus.CONFLICT, "邀请不可用（当前状态 " + status + "）"); // 非 pending 状态机冲突同上，复用登记状态码（留痕）
        }
    }

    private record Managed(Map<String, Object> invitation, String plaintextToken) {}

    /** 管理面双定址：token 哈希命中（复用原 token）→ invitation ID 命中（明文不可见）。 */
    private Managed requireManaged(SessionPrincipal actor, String address) {
        if (address == null || address.isBlank()) {
            throw notFound();
        }
        List<Map<String, Object>> byHash = jdbc.queryForList(
                "SELECT id, organization_id, invited_email, role, token_hash, status, expires_at"
                        + " FROM business_organization_invitation WHERE token_hash = ?",
                tokens.hashOf(address));
        Map<String, Object> invitation;
        String plaintext;
        if (!byHash.isEmpty()) {
            invitation = byHash.get(0);
            plaintext = address;
        } else {
            List<Map<String, Object>> byId = jdbc.queryForList(
                    "SELECT id, organization_id, invited_email, role, token_hash, status, expires_at"
                            + " FROM business_organization_invitation WHERE id = ?",
                    address);
            if (byId.isEmpty()) {
                throw notFound();
            }
            invitation = byId.get(0);
            plaintext = null;
        }
        access.requireManager(actor, String.valueOf(invitation.get("organization_id")));
        return new Managed(invitation, plaintext);
    }

    private Managed requireManagedPending(SessionPrincipal actor, String address) {
        // 重发语义＝重置过期时间（§7.4.4）：已过期 pending 恰是重发对象，不做到期拒绝
        Managed managed = requireManaged(actor, address);
        requirePending(managed.invitation());
        return managed;
    }

    private Map<String, Object> summaryOf(Map<String, Object> invitation) {
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("id", invitation.get("id"));
        result.put("organization_id", invitation.get("organization_id"));
        result.put("email", invitation.get("invited_email"));
        result.put("role", invitation.get("role"));
        result.put("status", invitation.get("status"));
        return result;
    }

    private ApiException notFound() {
        return new ApiException(
                ApiError.INVITATION_NOT_FOUND, HttpStatus.NOT_FOUND, "邀请不存在或已失效");
    }

    /** 落地页可用性（P-7）：pending 且未过期才渲染唤起，其余 404。 */
    public boolean landingAvailable(String token) {
        try {
            Map<String, Object> invitation = findByToken(token);
            Timestamp expiresAt = (Timestamp) invitation.get("expires_at");
            return "pending".equals(String.valueOf(invitation.get("status")))
                    && (expiresAt == null || expiresAt.toInstant().isAfter(clock.now()));
        } catch (ApiException e) {
            return false;
        }
    }
}
