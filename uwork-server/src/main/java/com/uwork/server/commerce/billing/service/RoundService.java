package com.uwork.server.commerce.billing.service;

import com.uwork.server.commerce.pricing.model.PriceBandDO;
import com.uwork.server.commerce.billing.dao.BillingSubjectRepository;
import com.uwork.server.commerce.billing.dao.CreditLotRepository;
import com.uwork.server.commerce.billing.dao.MemberQuotaRepository;
import com.uwork.server.commerce.billing.dao.SettleBatchRepository;
import com.uwork.server.commerce.pricing.service.BandRules;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.SessionPrincipal;
import com.uwork.server.commerce.billing.service.RulesResolver.ResolvedRules;
import com.uwork.server.commerce.billing.model.SettleBatchDO;
import com.uwork.server.commerce.billing.dto.GuardVerdict;
import com.uwork.server.commerce.pricing.dao.PriceRepository;
import com.uwork.server.commerce.pricing.model.PriceDO;
import com.uwork.server.common.ClockHolder;
import java.math.BigDecimal;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.List;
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
    private final com.uwork.server.commerce.model.ModelReadiness models;
    private final RulesResolver rules;
    private final GuardService guard;
    private final TransactionTemplate tx;
    private final ClockHolder clock;
    private final org.springframework.jdbc.core.JdbcTemplate jdbc;
    private final CallAccountService accounting;

    public RoundService(
            SettleBatchRepository batches,
            BillingSubjectRepository subjects,
            CreditLotRepository lots,
            MemberQuotaRepository quotas,
            PriceRepository prices,
            com.uwork.server.commerce.model.ModelReadiness models,
            RulesResolver rules,
            GuardService guard,
            TransactionTemplate tx,
            ClockHolder clock,
            org.springframework.jdbc.core.JdbcTemplate jdbc,
            CallAccountService accounting) {
        this.batches = batches;
        this.subjects = subjects;
        this.accounting = accounting;
        this.lots = lots;
        this.quotas = quotas;
        this.prices = prices;
        this.models = models;
        this.rules = rules;
        this.guard = guard;
        this.tx = tx;
        this.clock = clock;
        this.jdbc = jdbc;
    }

    public record Subject(String ownerType, String ownerId, String organizationId, Integer membershipVersion,
            String quotaPeriod) {}

    /** 主体解析：个人＝本人；组织＝business_organization_space 行→组织/成员/模型许可（§5.5.2-1）。 */
    public Subject resolveSubject(SessionPrincipal principal, String spaceId, String modelId) {
        List<Map<String, Object>> spaceRows = jdbc.queryForList(
                "SELECT organization_id FROM business_organization_space WHERE id = ? AND status"
                        + " = 'active'",
                spaceId);
        if (spaceRows.isEmpty()) {
            // T10 空间-3：归档/删除空间或伪造 space_id 的自报归属拒（语义错误码，原先 500）
            throw new ApiException(
                    ApiError.ORG_ACCESS_DENIED,
                    HttpStatus.FORBIDDEN,
                    "空间不存在或已归档（组织空间预检拒绝）");
        }
        String organizationId = (String) spaceRows.get(0).get("organization_id");
        // §7.11 方案 A（计划 T02 红验先行落点）：主体解析步骤即读组织状态——单行读取、零写放大、
        // 恢复自动放行；非 active 拒绝新预检/新调用登记（复用主体暂停语义码 §5.6）
        String organizationStatus = jdbc.queryForObject(
                "SELECT status FROM business_organization WHERE id = ?",
                String.class,
                organizationId);
        if (!"active".equals(organizationStatus)) {
            throw new ApiException(
                    ApiError.BILLING_SUBJECT_SUSPENDED,
                    HttpStatus.FORBIDDEN,
                    "组织当前状态 " + organizationStatus + "，组织空间新预检拒绝（§7.11 方案 A）");
        }
        // T03：成员关系读取语义化——移除/退出（leaving/left）或非成员的旧令牌新预检
        // 即拒 ORG_ACCESS_DENIED（原先空结果为 500，非语义拒绝）
        List<Map<String, Object>> memberships = jdbc.queryForList(
                "SELECT membership_version FROM business_membership WHERE organization_id = ?"
                        + " AND account_id = ? AND status = 'active'",
                organizationId,
                principal.accountId());
        if (memberships.isEmpty()) {
            throw new ApiException(
                    ApiError.ORG_ACCESS_DENIED,
                    HttpStatus.FORBIDDEN,
                    "非本组织有效成员（成员已移除/退出或从未加入），组织空间预检拒绝");
        }
        int membershipVersion =
                ((Number) memberships.get(0).get("membership_version")).intValue();
        rules.requireModelAllowed(organizationId, modelId);
        String period = PERIOD_FORMAT.format(clock.now().atZone(ZoneOffset.UTC));
        return new Subject("organization", organizationId, organizationId, membershipVersion, period);
    }

    /** 预检登记（§5.6 输出：rules_version/rate_version/快照/expires_at）。 */
    public SettleBatchDO precheck(SessionPrincipal principal, String replyId, String spaceId, String modelId) {
        if (principal.deviceId() == null) {
            throw new ApiException(
                    ApiError.BILLING_ROUND_INVALID,
                    HttpStatus.CONFLICT,
                    "登录会话未绑定设备（§2.7.1 桌面会话必填）");
        }
        models.requireReady(modelId);
        Instant now = clock.now();
        Subject subject = resolveSubjectFor(principal, spaceId, modelId);
        PriceDO price = prices
                .findEffective(modelId, now)
                .orElseThrow(() -> new ApiException(
                        ApiError.BILLING_ROUND_INVALID,
                        HttpStatus.CONFLICT,
                        "模型无生效价格：" + modelId));

        subjects.ensure(subject.ownerType(), subject.ownerId()); // 首触初始化在业务锁事务外（T07 F19）
        return tx.execute(status -> {
            // 主体锁下幂等登记（§5.5.2-1）
            var subjectRow = subjects.lock(subject.ownerType(), subject.ownerId());
            if (!"active".equals(subjectRow.status())) {
                throw new ApiException(
                        ApiError.BILLING_SUBJECT_SUSPENDED, HttpStatus.FORBIDDEN, "计费主体消费准入已暂停");
            }
            Optional<SettleBatchDO> existing = batches.lockByReplyId(replyId);
            if (existing.isPresent()) {
                SettleBatchDO row = existing.get();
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
            // 顶层执行准入计数（§5.5.2-0；F17 有写无执行）：仅新轮占用名额——同 reply_id 幂等重放
            // 不重复占用；轮次数为计数单位，不以模型调用数量替换；名额求值在主体行锁内（并发预检串行）
            int occupied = batches.countOccupied(subject.ownerType(), subject.ownerId(), now);
            int limit = "organization".equals(subject.ownerType())
                    ? rules.effectiveMaxConcurrentRunsForOrganization(subject.organizationId())
                    : rules.effectiveMaxConcurrentRunsForAccount(subject.ownerId());
            if (occupied >= limit) {
                throw new ApiException(
                        ApiError.BILLING_CONCURRENCY_LIMIT,
                        HttpStatus.TOO_MANY_REQUESTS,
                        "顶层执行并发已达上限（当前占用 " + occupied + "，上限 " + limit + "）")
                        .withProperty("occupied", occupied)
                        .withProperty("limit", limit);
            }
            SettleBatchDO row = new SettleBatchDO(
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
                    fullPricingSnapshotJson(resolved.snapshotJson(), modelId, price, now),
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
        // 按行存在性路由（非 active 状态行也走组织路径——由 resolveSubject 语义拒绝归档/删除，
        // 不能按 active 过滤把归档组织空间误判为个人空间，T10 空间-3）
        boolean orgSpace = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_organization_space WHERE id = ?",
                Integer.class,
                spaceId) > 0;
        if (orgSpace) {
            return resolveSubject(principal, spaceId, modelId);
        }
        // 个人主体只能本人（§5.5.2-1）；个人空间为本地实体，云端只记录 space_id
        return new Subject("account", principal.accountId(), null, null, null);
    }

    private String pricingSnapshotJson(PriceDO price, String modelId) {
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

    /**
     * 完整价格集（T05；§3.3 整改计划）：本轮获准模型（许可规则 allowed_model_ids 非空取该集，
     * 否则全部有生效价模型）逐一冻结四维价/最低费/缓存口径/价格版本/完整分时规则——
     * 结算不重读可变规则（F14）。主模型行缺失价格时明确失败（预检必须可计价）。
     */
    private String fullPricingSnapshotJson(String resolvedRulesJson, String modelId, PriceDO price, Instant now) {
        java.util.LinkedHashSet<String> granted = new java.util.LinkedHashSet<>();
        granted.add(modelId);
        try {
            var root = new tools.jackson.databind.ObjectMapper().readTree(resolvedRulesJson);
            var allowed = root.path("allowed_model_ids");
            if (allowed.isArray() && !allowed.isEmpty()) {
                java.util.LinkedHashSet<String> fromRules = new java.util.LinkedHashSet<>();
                fromRules.add(modelId); // 预检主模型恒在获准集
                for (var entry : allowed) {
                    fromRules.add(entry.asString());
                }
                granted.clear();
                granted.addAll(fromRules);
            } else {
                // 无许可收窄（§5.3 个人＝全部公开模型）：获准集＝全部有生效价模型
                for (PriceDO row : prices.listEffective(now)) {
                    granted.add(row.modelId());
                }
            }
        } catch (ApiException e) {
            throw e;
        } catch (Exception e) {
            throw new ApiException(
                    ApiError.BILLING_ROUND_INVALID, HttpStatus.CONFLICT, "规则快照不可解析");
        }
        StringBuilder sb = new StringBuilder("{\"models\":{");
        boolean first = true;
        for (String model : granted) {
            java.util.Optional<PriceDO> row = model.equals(modelId)
                    ? java.util.Optional.of(price)
                    : prices.findEffective(model, now);
            if (row.isEmpty()) {
                continue; // 许可集内无生效价模型：不入价格集（admit 时该模型明确拒绝）
            }
            PriceDO p = row.get();
            if (!first) {
                sb.append(',');
            }
            first = false;
            sb.append("\"").append(model).append("\":{");
            sb.append("\"rate_version\":").append(p.rateVersion()).append(",");
            sb.append("\"cache_in_prompt_tokens\":").append(p.cacheInPromptTokens()).append(",");
            sb.append("\"input_credits_per_ktok\":\"").append(p.inputPerKtok()).append("\",");
            sb.append("\"output_credits_per_ktok\":\"").append(p.outputPerKtok()).append("\",");
            sb.append("\"cache_read_credits_per_ktok\":\"").append(p.cacheReadPerKtok()).append("\",");
            sb.append("\"cache_write_credits_per_ktok\":\"").append(p.cacheWritePerKtok()).append("\",");
            sb.append("\"min_charge_credits\":\"").append(p.minChargeCredits()).append("\"");
            // 分时规则随快照固化（F14：结算不重查）
            var bands = prices.listEffectiveBands(model, p.rateVersion(), now);
            sb.append(",\"bands\":[");
            for (int i = 0; i < bands.size(); i++) {
                if (i > 0) {
                    sb.append(',');
                }
                sb.append(bandJson(bands.get(i)));
            }
            sb.append(']');
            sb.append('}');
        }
        return sb.append("}}").toString();
    }

    /** BandRow → 快照 JSON（结算侧经 BandRules 反序列化回 TimeBandRule；不经 DB）。 */
    private String bandJson(PriceBandDO band) {
        StringBuilder sb = new StringBuilder("{");
        sb.append("\"band_start\":\"").append(band.bandStart()).append("\",");
        sb.append("\"band_end\":\"").append(band.bandEnd()).append("\",");
        sb.append("\"weekdays\":").append(band.weekdays()).append(",");
        sb.append("\"pricing_mode\":\"").append(band.pricingMode()).append("\",");
        sb.append("\"multiplier\":").append(band.multiplier()).append(",");
        sb.append("\"input_per_ktok\":").append(band.inputPerKtok() == null ? "null" : "\"" + band.inputPerKtok() + "\"").append(",");
        sb.append("\"output_per_ktok\":").append(band.outputPerKtok() == null ? "null" : "\"" + band.outputPerKtok() + "\"").append(",");
        sb.append("\"cache_read_per_ktok\":").append(band.cacheReadPerKtok() == null ? "null" : "\"" + band.cacheReadPerKtok() + "\"").append(",");
        sb.append("\"cache_write_per_ktok\":").append(band.cacheWritePerKtok() == null ? "null" : "\"" + band.cacheWritePerKtok() + "\"").append(",");
        sb.append("\"rate_version\":").append(band.rateVersion());
        sb.append('}');
        return sb.toString();
    }

    /**
     * 守卫查询（§5.6 checkpoint 协议输出；T06 F16：与模型准入同一裁决，不自拼简化结果）——
     * 轮已停止/封账/过期直接返回既有停止原因；否则走 GuardService 统一裁决
     * （主体状态＋实时余额＋当前成员周期额度），耗尽即标停并返回停止原因。
     */
    public Checkpoint checkpoint(SessionPrincipal principal, String replyId) {
        SettleBatchDO row = requireOwnedOpenOrClosed(principal, replyId);
        if ("closed".equals(row.status())) {
            return checkpointOf(row, true, row.stopReason(), null);
        }
        if (row.stopReason() != null) {
            return checkpointOf(row, true, row.stopReason(), null);
        }
        if (row.expiresAt().isBefore(clock.now())) {
            return checkpointOf(row, true, "expired", null);
        }
        subjects.ensure(row.ownerType(), row.ownerId()); // 首触初始化在业务锁事务外（T07 F19）
        GuardVerdict verdict = tx.execute(status -> guard.verdictInTx(row));
        return checkpointOf(row, verdict.should_stop(), verdict.stop_reason(), verdict);
    }

    private Checkpoint checkpointOf(
            SettleBatchDO row, boolean stopped, String stopReason, GuardVerdict verdict) {
        BigDecimal balance = verdict != null
                ? verdict.effective_balance()
                : sumEffectiveBalance(row.ownerType(), row.ownerId());
        BigDecimal quotaRemaining = verdict != null
                ? verdict.effective_quota()
                : null;
        return new Checkpoint(
                stopped,
                stopReason,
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

    /**
     * 结束请求（§5.5.2-7；T08 恢复-3：open → closing → closed 状态机）——只进入 closing
     * 并拒绝新调用，在途调用各自收尾；全部尝试 accounted 或明确 unknown 处理完后由恢复扫描
     * 写最终 closed、digest、settled_at（不二次扣减）。重复 close 幂等返回当前批次；
     * closing 不提前释放执行名额（countOccupied 含 closing）。
     */
    public SettleBatchDO close(SessionPrincipal principal, String replyId, String finishedReason) {
        if (finishedReason == null
                || !java.util.Set.of("completed", "error", "interrupted", "partial_due_to_credit")
                        .contains(finishedReason)) {
            throw new IllegalArgumentException("finished_reason 非法");
        }
        SettleBatchDO row = requireOwnedOpenOrClosed(principal, replyId);
        if ("open".equals(row.status())) {
            batches.beginClosing(replyId, finishedReason, clock.now());
        }
        return batches.findByReplyId(replyId).orElse(row);
    }

    /**
     * closing 批次收尾终结（恢复扫描驱动）：全部尝试已 accounted（含明确 unknown 处理完）才写
     * 最终 closed、finished_reason、usage_digest、settled_at——批次行锁内复验，两实例竞争只写一次。
     */
    public int finalizeClosingBatches() {
        int finalized = 0;
        for (String replyId : batches.closingReplyIds(100)) {
            finalized += tryFinalizeClosing(replyId);
        }
        return finalized;
    }

    private int tryFinalizeClosing(String replyId) {
        return tx.execute(status -> {
            SettleBatchDO row = batches.lockByReplyId(replyId).orElse(null);
            if (row == null || !"closing".equals(row.status())) {
                return 0;
            }
            // 终态未结算行先汇入同一收尾（failed/interrupted：is_billable=0 或 unknown 明确终结不扣用户；
            // 原实现只等不结——失败尝试永不写 accounted_at，closing 卡死并泄漏顶层并发名额，T15 实测）
            var unresolved = jdbc.queryForList(
                    "SELECT request_id, retry_seq FROM business_gateway_call_record"
                            + " WHERE reply_id = ? AND accounted_at IS NULL AND finished_at IS NOT NULL",
                    replyId);
            for (var record : unresolved) {
                accounting.settleCall(
                        (String) record.get("request_id"),
                        ((Number) record.get("retry_seq")).intValue());
            }
            Integer pending = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM business_gateway_call_record"
                            + " WHERE reply_id = ? AND accounted_at IS NULL",
                    Integer.class,
                    replyId);
            if (pending != null && pending > 0) {
                return 0; // 仍有非终态在途（streaming 未收尾）：等待恢复扫描下一轮
            }
            batches.finalizeClose(replyId, usageDigest(replyId), clock.now());
            return 1;
        });
    }

    /** 轮 usage 摘要（T08：结算内容确定性摘要；usage 行为空时对空串摘要）。 */
    private String usageDigest(String replyId) {
        List<String> lines = jdbc.queryForList(
                "SELECT CONCAT(request_id, '|', retry_seq, '|', seq, '|', `precision`, '|',"
                        + " COALESCE(raw_credits, ''), '|', COALESCE(charged_credits, ''))"
                        + " FROM business_usage_record WHERE reply_id = ? ORDER BY seq, request_id, retry_seq",
                String.class,
                replyId);
        try {
            java.security.MessageDigest digest = java.security.MessageDigest.getInstance("SHA-256");
            for (String line : lines) {
                digest.update(line.getBytes(java.nio.charset.StandardCharsets.UTF_8));
                digest.update((byte) '\n');
            }
            return java.util.HexFormat.of().formatHex(digest.digest());
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 不可用", e);
        }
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

    private SettleBatchDO requireOwnedOpenOrClosed(SessionPrincipal principal, String replyId) {
        SettleBatchDO row = batches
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
