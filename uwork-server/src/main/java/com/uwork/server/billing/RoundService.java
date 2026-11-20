package com.uwork.server.billing;

import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import com.uwork.server.auth.dto.SessionPrincipal;
import com.uwork.server.billing.RulesResolver.ResolvedRules;
import com.uwork.server.billing.SettleBatchRepository.BatchRow;
import com.uwork.server.pricing.PriceRepository;
import com.uwork.server.pricing.PriceRepository.PriceRow;
import com.uwork.server.shared.ClockHolder;
import java.math.BigDecimal;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.Map;
import java.util.Optional;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 轮次时序（软件设计 §5.5.2-1/7、§5.6）：预检登记（主体锁下插 open 批次＋归属/快照幂等回读）、
 * 守卫查询（checkpoint 协议）、封账（close 只封账不二次扣减；超时扫描 interrupted/error 零额封账）。
 */
@Service
public class RoundService {

    /** open 轮租期（超时以 interrupted 封账；值级验证项，保守取 2h）。 */
    static final Duration ROUND_LEASE = Duration.ofHours(2);

    private static final DateTimeFormatter PERIOD_FORMAT = DateTimeFormatter.ofPattern("yyyy-MM");

    private final SettleBatchRepository batches;
    private final BillingSubjectRepository subjects;
    private final CreditLotRepository lots;
    private final MemberQuotaRepository quotas;
    private final PriceRepository prices;
    private final RulesResolver rules;
    private final TransactionTemplate tx;
    private final ClockHolder clock;
    private final org.springframework.jdbc.core.JdbcTemplate jdbc;

    public RoundService(
            SettleBatchRepository batches,
            BillingSubjectRepository subjects,
            CreditLotRepository lots,
            MemberQuotaRepository quotas,
            PriceRepository prices,
            RulesResolver rules,
            TransactionTemplate tx,
            ClockHolder clock,
            org.springframework.jdbc.core.JdbcTemplate jdbc) {
        this.batches = batches;
        this.subjects = subjects;
        this.lots = lots;
        this.quotas = quotas;
        this.prices = prices;
        this.rules = rules;
        this.tx = tx;
        this.clock = clock;
        this.jdbc = jdbc;
    }

    public record Subject(String ownerType, String ownerId, String organizationId, Integer membershipVersion,
            String quotaPeriod) {}

    /** 主体解析：个人＝本人；组织＝business_organization_space 行→组织/成员/模型许可（§5.5.2-1）。 */
    public Subject resolveSubject(SessionPrincipal principal, String spaceId, String modelId) {
        Map<String, Object> space = jdbc.queryForMap(
                "SELECT organization_id FROM business_organization_space WHERE id = ? AND status = 'active'",
                spaceId);
        String organizationId = (String) space.get("organization_id");
        Map<String, Object> membership = jdbc.queryForMap(
                "SELECT membership_version FROM business_membership WHERE organization_id = ?"
                        + " AND account_id = ? AND status = 'active'",
                organizationId,
                principal.accountId());
        int membershipVersion = ((Number) membership.get("membership_version")).intValue();
        rules.requireModelAllowed(organizationId, modelId);
        String period = PERIOD_FORMAT.format(clock.now().atZone(ZoneOffset.UTC));
        return new Subject("organization", organizationId, organizationId, membershipVersion, period);
    }

    /** 预检登记（§5.6 输出：rules_version/rate_version/快照/expires_at）。 */
    public BatchRow precheck(SessionPrincipal principal, String replyId, String spaceId, String modelId) {
        if (principal.deviceId() == null) {
            throw new ApiException(
                    ApiError.BILLING_ROUND_INVALID,
                    HttpStatus.CONFLICT,
                    "登录会话未绑定设备（§2.7.1 桌面会话必填）");
        }
        Instant now = clock.now();
        Subject subject = resolveSubjectFor(principal, spaceId, modelId);
        if ("account".equals(subject.ownerType())) {
            // 套餐模型集收窄（§5.3：无集合行＝全部公开模型；体验套餐限额同链——T8）
            rules.requirePlanModelAllowed(subject.ownerId(), modelId);
        }
        PriceRow price = prices
                .findEffective(modelId, now)
                .orElseThrow(() -> new ApiException(
                        ApiError.BILLING_ROUND_INVALID,
                        HttpStatus.CONFLICT,
                        "模型无生效价格：" + modelId));

        return tx.execute(status -> {
            // 主体锁下幂等登记（§5.5.2-1）
            var subjectRow = subjects.lock(subject.ownerType(), subject.ownerId());
            if (!"active".equals(subjectRow.status())) {
                throw new ApiException(
                        ApiError.BILLING_SUBJECT_SUSPENDED, HttpStatus.FORBIDDEN, "计费主体消费准入已暂停");
            }
            Optional<BatchRow> existing = batches.lockByReplyId(replyId);
            if (existing.isPresent()) {
                BatchRow row = existing.get();
                if (!row.accountId().equals(principal.accountId())
                        || !row.deviceId().equals(principal.deviceId())
                        || !row.authSessionId().equals(principal.authSessionId())
                        || !row.spaceId().equals(spaceId)) {
                    throw new ApiException(
                            ApiError.BILLING_ROUND_INVALID, HttpStatus.CONFLICT, "轮次归属不符，拒绝重放");
                }
                if ("closed".equals(row.status())) {
                    throw new ApiException(
                            ApiError.BILLING_ROUND_INVALID, HttpStatus.CONFLICT, "closed 轮永不重开");
                }
                if (row.stopReason() != null) {
                    throw new ApiException(
                            ApiError.BILLING_ROUND_INVALID, HttpStatus.CONFLICT, "轮次已停止：" + row.stopReason());
                }
                batches.touchActivity(replyId, now);
                return row;
            }
            ResolvedRules resolved = "organization".equals(subject.ownerType())
                    ? rules.resolveForOrganization(subject.organizationId(), modelId)
                    : rules.resolveForAccount(subject.ownerId());
            BatchRow row = new BatchRow(
                    replyId,
                    principal.accountId(),
                    principal.deviceId(),
                    principal.authSessionId(),
                    spaceId,
                    subject.ownerType(),
                    subject.ownerId(),
                    subject.membershipVersion(),
                    subject.quotaPeriod(),
                    "open",
                    null,
                    price.rateVersion(),
                    resolved.version(),
                    resolved.snapshotJson(),
                    pricingSnapshotJson(price, modelId),
                    BigDecimal.ZERO,
                    BigDecimal.ZERO,
                    BigDecimal.ZERO,
                    null,
                    now,
                    now.plus(ROUND_LEASE),
                    null);
            batches.insert(row);
            return batches.findByReplyId(replyId).orElse(row);
        });
    }

    private Subject resolveSubjectFor(SessionPrincipal principal, String spaceId, String modelId) {
        boolean orgSpace = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_organization_space WHERE id = ? AND status = 'active'",
                Integer.class,
                spaceId) > 0;
        if (orgSpace) {
            return resolveSubject(principal, spaceId, modelId);
        }
        // 个人主体只能本人（§5.5.2-1）；个人空间为本地实体，云端只记录 space_id
        return new Subject("account", principal.accountId(), null, null, null);
    }

    private String pricingSnapshotJson(PriceRow price, String modelId) {
        StringBuilder sb = new StringBuilder("{");
        sb.append("\"model_id\":\"").append(modelId).append("\",");
        sb.append("\"rate_version\":").append(price.rateVersion()).append(",");
        sb.append("\"cache_in_prompt_tokens\":").append(price.cacheInPromptTokens()).append(",");
        sb.append("\"input_credits_per_ktok\":\"").append(price.inputPerKtok()).append("\",");
        sb.append("\"output_credits_per_ktok\":\"").append(price.outputPerKtok()).append("\",");
        sb.append("\"cache_read_credits_per_ktok\":\"").append(price.cacheReadPerKtok()).append("\",");
        sb.append("\"cache_write_credits_per_ktok\":\"").append(price.cacheWritePerKtok()).append("\",");
        sb.append("\"min_charge_credits\":\"").append(price.minChargeCredits()).append("\"");
        return sb.append('}').toString();
    }

    /** 守卫查询（§5.6 checkpoint 协议输出）。 */
    public Checkpoint checkpoint(SessionPrincipal principal, String replyId) {
        BatchRow row = requireOwnedOpenOrClosed(principal, replyId);
        BigDecimal balance = sumEffectiveBalance(row.ownerType(), row.ownerId());
        BigDecimal quotaRemaining = null;
        if ("organization".equals(row.ownerType())) {
            quotaRemaining = quotas
                    .find(row.ownerId(), row.accountId(), row.quotaPeriod())
                    .map(q -> q.quotaCredits().subtract(q.usedCredits()))
                    .orElse(BigDecimal.ZERO);
        }
        boolean stopped = row.stopReason() != null || "closed".equals(row.status())
                || row.expiresAt().isBefore(clock.now());
        return new Checkpoint(
                stopped,
                row.stopReason(),
                row.settledCredits(),
                row.platformCoveredCredits(),
                balance,
                quotaRemaining,
                "estimated");
    }

    public record Checkpoint(
            boolean should_stop,
            String stop_reason,
            BigDecimal settled_credits,
            BigDecimal platform_covered_credits,
            BigDecimal effective_balance,
            BigDecimal effective_quota,
            String precision) {}

    /** 封账（§5.5.2-7：不二次扣减；幂等；无用量零额）。 */
    public BatchRow close(SessionPrincipal principal, String replyId, String finishedReason) {
        if (finishedReason == null
                || !java.util.Set.of("completed", "error", "interrupted", "partial_due_to_credit")
                        .contains(finishedReason)) {
            throw new IllegalArgumentException("finished_reason 非法");
        }
        BatchRow row = requireOwnedOpenOrClosed(principal, replyId);
        if ("open".equals(row.status())) {
            batches.close(replyId, finishedReason, clock.now());
        }
        return batches.findByReplyId(replyId).orElse(row);
    }

    /** open 租期超时扫描（§5.5.2-7：interrupted 封账、无用量零额；调用方=云端任务/测试）。 */
    public int sweepExpired() {
        Instant now = clock.now();
        int swept = 0;
        for (String replyId : batches.expiredOpenReplyIds(now, 100)) {
            swept += batches.close(replyId, "interrupted", now);
        }
        return swept;
    }

    private BatchRow requireOwnedOpenOrClosed(SessionPrincipal principal, String replyId) {
        BatchRow row = batches
                .findByReplyId(replyId)
                .orElseThrow(() -> new ApiException(
                        ApiError.BILLING_PRECHECK_REQUIRED, HttpStatus.CONFLICT, "轮不存在（未预检）"));
        if (!row.accountId().equals(principal.accountId())) {
            throw new ApiException(
                    ApiError.BILLING_ROUND_INVALID, HttpStatus.CONFLICT, "轮次归属不符");
        }
        return row;
    }

    private BigDecimal sumEffectiveBalance(String ownerType, String ownerId) {
        BigDecimal sum = BigDecimal.ZERO;
        for (var lot : lots.listAll(ownerType, ownerId)) {
            if ("active".equals(lot.status())
                    && lot.remaining().signum() > 0
                    && (lot.expiresAt() == null || lot.expiresAt().isAfter(clock.now()))) {
                sum = sum.add(lot.remaining());
            }
        }
        return sum;
    }
}
