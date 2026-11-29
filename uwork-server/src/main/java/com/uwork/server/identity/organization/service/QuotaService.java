package com.uwork.server.identity.organization.service;

import com.uwork.server.commerce.billing.model.MemberQuotaDO;
import com.uwork.server.platform.mail.service.MailConfigService;
import com.uwork.server.commerce.billing.service.GuardService;
import com.uwork.server.commerce.billing.service.LedgerService;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.AuditPort;
import com.uwork.server.common.SessionPrincipal;
import com.uwork.server.commerce.billing.dao.MemberQuotaRepository;
import com.uwork.server.platform.mail.model.MailMessage;
import com.uwork.server.common.ClockHolder;
import java.math.BigDecimal;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

/**
 * 成员月度额度配置面（计划 T05；US-ENT-08；§5.9 配置面登记）：按成员设 UTC 月（YYYY-MM）
 * 额度；硬上限、无可放宽开关；设置即时可见、下一轮预检/守卫生效；降低不得低于已用
 * （CHECK used≤quota）；申请额度＝邮件通知全部 owner/admin＋审计，不自动调额（P-8 邮件载体）。
 * 守卫/结算半边复用 GuardService/LedgerService（不在账务锁序外写 used）。
 */
@Service
public class QuotaService {

    private static final DateTimeFormatter PERIOD_FORMAT = DateTimeFormatter.ofPattern("yyyy-MM");

    private final JdbcTemplate jdbc;
    private final OrgAccess access;
    private final MemberQuotaRepository quotas;
    private final AuditPort audit;
    private final com.uwork.server.platform.mail.service.MailConfigService mail;
    private final ClockHolder clock;

    public QuotaService(
            JdbcTemplate jdbc,
            OrgAccess access,
            MemberQuotaRepository quotas,
            AuditPort audit,
            com.uwork.server.platform.mail.service.MailConfigService mail,
            ClockHolder clock) {
        this.jdbc = jdbc;
        this.access = access;
        this.quotas = quotas;
        this.audit = audit;
        this.mail = mail;
        this.clock = clock;
    }

    /** GET /api/v1/organizations/{id}/quota：按成员读当期（或指定 period）额度行（owner/admin）。 */
    public Map<String, Object> list(SessionPrincipal actor, String organizationId, String period) {
        access.requireManager(actor, organizationId);
        String effectivePeriod = normalizePeriod(period, currentPeriod());
        // 整改 F-27：从成员表左连额度行——未配置成员也在列（额度/已用 0），控制台首配入口可达；
        // 仅 active 成员（leaving/left 不可配置），period 统一以查询期返回
        List<Map<String, Object>> rows =
                jdbc.queryForList(
                        "SELECT m.account_id, a.primary_email,"
                                + " COALESCE(q.quota_credits, 0) AS quota_credits,"
                                + " COALESCE(q.used_credits, 0) AS used_credits"
                                + " FROM business_membership m"
                                + " JOIN business_account a ON a.id = m.account_id"
                                + " LEFT JOIN business_organization_member_quota q"
                                + " ON q.organization_id = m.organization_id"
                                + " AND q.account_id = m.account_id AND q.period = ?"
                                + " WHERE m.organization_id = ? AND m.status = 'active'"
                                + " ORDER BY a.primary_email",
                        effectivePeriod,
                        organizationId);
        List<Map<String, Object>> members =
                rows.stream()
                        .map(
                                row -> {
                                    Map<String, Object> item = new LinkedHashMap<>();
                                    item.put("account_id", row.get("account_id"));
                                    item.put("email", row.get("primary_email"));
                                    item.put("period", effectivePeriod);
                                    item.put("quota_credits", row.get("quota_credits"));
                                    item.put("used_credits", row.get("used_credits"));
                                    item.put(
                                            "remaining_credits",
                                            ((BigDecimal) row.get("quota_credits"))
                                                    .subtract((BigDecimal) row.get("used_credits")));
                                    return item;
                                })
                        .toList();
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("period", effectivePeriod);
        result.put("members", members);
        return result;
    }

    /** PUT /api/v1/organizations/{id}/quota：设成员月度额度（幂等 upsert；审计前后值）。 */
    public Map<String, Object> setQuota(
            SessionPrincipal actor,
            String organizationId,
            String accountId,
            String period,
            BigDecimal quotaCredits) {
        access.requireManager(actor, organizationId);
        if (quotaCredits == null || quotaCredits.signum() < 0) {
            throw invalid("quota_credits 须为非负数值");
        }
        String effectivePeriod = normalizePeriod(period, currentPeriod());
        List<String> roles =
                jdbc.queryForList(
                        "SELECT role FROM business_membership WHERE organization_id = ?"
                                + " AND account_id = ? AND status = 'active'",
                        String.class,
                        organizationId,
                        accountId);
        if (roles.isEmpty()) {
            throw new ApiException(
                    ApiError.ORG_MEMBER_NOT_FOUND, HttpStatus.NOT_FOUND, "目标成员不存在或不属本组织");
        }
        MemberQuotaDO existing =
                quotas.find(organizationId, accountId, effectivePeriod).orElse(null);
        BigDecimal before = existing == null ? null : existing.quotaCredits();
        BigDecimal used = existing == null ? BigDecimal.ZERO : existing.usedCredits();
        if (quotaCredits.compareTo(used) < 0) {
            throw invalid("降低额度不得低于本期已用（used=" + used + "，§5.9 CHECK used≤quota）");
        }
        quotas.upsertConfig(organizationId, accountId, effectivePeriod, quotaCredits);
        Map<String, Object> beforeMap = new LinkedHashMap<>();
        beforeMap.put("quota_credits", before);
        beforeMap.put("used_credits", used);
        audit.append(
                "quota.set",
                actor.accountId(),
                null,
                Map.of(
                        "organization_id", organizationId,
                        "account_id", accountId,
                        "period", effectivePeriod,
                        "before", beforeMap,
                        "after", Map.of("quota_credits", quotaCredits)));
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("account_id", accountId);
        result.put("period", effectivePeriod);
        result.put("quota_credits", quotaCredits);
        result.put("used_credits", used);
        return result;
    }

    /**
     * POST /api/v1/organizations/{id}/quota/requests：成员申请额度（邮件通知全部 owner/admin
     * ＋审计；不自动调额，处置由管理员经 PUT 完成——§5.9 登记）。
     */
    public Map<String, Object> requestQuota(
            SessionPrincipal member, String organizationId, String reason) {
        access.requireActiveMember(member, organizationId);
        List<String> managerEmails =
                jdbc.queryForList(
                        "SELECT a.primary_email FROM business_membership m"
                                + " JOIN business_account a ON a.id = m.account_id"
                                + " WHERE m.organization_id = ? AND m.status = 'active'"
                                + " AND m.role IN ('owner','admin') AND m.account_id <> ?",
                        String.class,
                        organizationId,
                        member.accountId());
        String memberEmail =
                jdbc.queryForObject(
                        "SELECT primary_email FROM business_account WHERE id = ?",
                        String.class,
                        member.accountId());
        String requester = memberEmail == null ? String.valueOf(member.accountId()) : memberEmail;
        for (String email : managerEmails) {
            mail.send(new MailMessage(
                    email,
                    "UWork 成员额度申请",
                    "成员 " + requester + " 申请调整组织月度额度"
                            + (reason == null || reason.isBlank() ? "" : "（原因：" + reason + "）")
                            + "，请在企业管理-额度管理页处理。（本通知发送至组织管理员 " + email
                            + "）"));
        }
        audit.append(
                "quota.request",
                member.accountId(),
                null,
                Map.of(
                        "organization_id", organizationId,
                        "reason", reason == null ? "" : reason,
                        "notified_managers", managerEmails.size()));
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("status", "submitted");
        result.put("notified_managers", managerEmails.size());
        return result;
    }

    // ===== 内部装配 =====

    private ApiException invalid(String message) {
        return new ApiException(ApiError.ORG_QUOTA_INVALID, HttpStatus.BAD_REQUEST, message);
    }

    private String currentPeriod() {
        return PERIOD_FORMAT.format(clock.now().atZone(ZoneOffset.UTC));
    }

    private String normalizePeriod(String period, String fallback) {
        if (period == null || period.isBlank()) {
            return fallback;
        }
        if (!period.matches("^\\d{4}-(0[1-9]|1[0-2])$")) {
            throw invalid("period 须为 UTC 月格式 YYYY-MM");
        }
        return period;
    }
}
