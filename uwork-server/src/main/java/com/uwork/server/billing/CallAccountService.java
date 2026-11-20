package com.uwork.server.billing;

import com.uwork.server.pricing.BandRules;
import com.uwork.server.pricing.PriceRepository;
import com.uwork.server.pricing.PriceRepository.PriceRow;
import com.uwork.server.pricing.PricingCalculator;
import com.uwork.server.pricing.TimeBandMatcher;
import com.uwork.server.pricing.TimeBandMatcher.TimeBandRule;
import com.uwork.server.pricing.dto.DimensionPrices;
import com.uwork.server.pricing.dto.TokenUsage;
import com.uwork.server.shared.ClockHolder;
import com.uwork.server.shared.ShortId;
import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 每调用结束记账（软件设计 §5.5.2-6：固定锁序主体→成员额度→轮次→调用→lot；锁内查 accounted_at
 * 幂等；归一后按 §5.4.2 累计差额计价；FIFO 扣减＋尾差平台承担；同事务写 usage/consume/成员 used/
 * 批次累计/accounted_at 并清除 observed；失败事务可重放不双扣；封账只封账不二次扣减（Task 6）。
 */
@Service
public class CallAccountService {

    public record SettleResult(BigDecimal raw, BigDecimal increment, BigDecimal userCharge,
            BigDecimal platformCovered, boolean alreadyAccounted, boolean skippedUnknown) {}

    private final SettleBatchRepository batches;
    private final BillingSubjectRepository subjects;
    private final MemberQuotaRepository quotas;
    private final PriceRepository prices;
    private final LedgerService ledger;
    private final TransactionTemplate tx;
    private final JdbcTemplate jdbc;
    private final ClockHolder clock;
    private final ObjectMapper mapper;

    public CallAccountService(
            SettleBatchRepository batches,
            BillingSubjectRepository subjects,
            MemberQuotaRepository quotas,
            PriceRepository prices,
            LedgerService ledger,
            TransactionTemplate tx,
            JdbcTemplate jdbc,
            ClockHolder clock,
            ObjectMapper mapper) {
        this.batches = batches;
        this.subjects = subjects;
        this.quotas = quotas;
        this.prices = prices;
        this.ledger = ledger;
        this.tx = tx;
        this.jdbc = jdbc;
        this.clock = clock;
        this.mapper = mapper;
    }

    public SettleResult settleCall(String requestId, int retrySeq) {
        // 定位不可变关联的读取放在业务事务外（§3.4）；首触初始化亦在事务外（T07 F19）
        Map<String, Object> located = jdbc.queryForMap(
                "SELECT reply_id, owner_type, owner_id FROM business_gateway_call_record"
                        + " WHERE request_id = ? AND retry_seq = ?",
                requestId,
                retrySeq);
        subjects.ensure((String) located.get("owner_type"), (String) located.get("owner_id"));
        return tx.execute(status -> doSettle(requestId, retrySeq));
    }

    private SettleResult doSettle(String requestId, int retrySeq) {
        // 固定锁序：主体→成员额度→轮次→调用→lot（§5.5.2-6）。先无锁读定位锁键（调用行归属
        // 字段自准入起不可变），按序加锁后以调用行锁内重读为准（定位读与加锁间可能已被并发结算）。
        Map<String, Object> locate = jdbc.queryForMap(
                "SELECT reply_id, owner_type, owner_id, account_id, quota_period, accounted_at"
                        + " FROM business_gateway_call_record WHERE request_id = ? AND retry_seq = ?",
                requestId,
                retrySeq);
        if (locate.get("accounted_at") != null) {
            return new SettleResult(null, null, null, null, true, false); // 重复结束不双扣
        }
        String ownerType = (String) locate.get("owner_type");
        String ownerId = (String) locate.get("owner_id");
        subjects.lock(ownerType, ownerId);
        if ("organization".equals(ownerType)) {
            quotas.lock(ownerId, (String) locate.get("account_id"), (String) locate.get("quota_period"));
        }
        String replyId = (String) locate.get("reply_id");
        var batch = batches.lockByReplyId(replyId);
        if (batch.isEmpty()) {
            throw new IllegalStateException("调用关联轮次缺失：" + replyId);
        }
        SettleBatchRepository.BatchRow row = batch.get();
        Map<String, Object> record = jdbc.queryForMap(
                "SELECT reply_id, account_id, owner_type, owner_id, quota_period, model_id, retry_seq,"
                        + " status, usage_precision, is_billable, input_tokens, output_tokens,"
                        + " cache_read_tokens, cache_write_tokens, request_digest, pricing_snapshot,"
                        + " created_at, accounted_at FROM business_gateway_call_record"
                        + " WHERE request_id = ? AND retry_seq = ? FOR UPDATE",
                requestId,
                retrySeq);
        if (record.get("accounted_at") != null) {
            return new SettleResult(null, null, null, null, true, false);
        }
        boolean billable = truthy(record.get("is_billable"));
        String precision = (String) record.get("usage_precision");

        BigDecimal raw = null;
        BigDecimal increment = BigDecimal.ZERO;
        BigDecimal userCharge = BigDecimal.ZERO;
        boolean unknown = false;
        if (billable && "measured".equals(precision)) {
            raw = rawCreditsOf(record, row);
            increment = incrementalDue(row, raw, record);
            // F18：成员额度按调用记录的准入月份扣减（不沿用轮次月份；跨月旧轮新调用结算进当期）
            String callPeriod = (String) record.get("quota_period");
            userCharge = ledger
                    .consume(new LedgerService.ConsumeOrder(
                            row.replyId(),
                            requestId,
                            retrySeq,
                            1,
                            row.ownerType(),
                            row.ownerId(),
                            increment,
                            row.rateVersion(),
                            "organization".equals(row.ownerType()) ? row.ownerId() : null,
                            "organization".equals(row.ownerType()) ? row.accountId() : null,
                            callPeriod))
                    .userCharge();
        } else if (billable && !"measured".equals(precision)) {
            // 最终 usage 未知：标 unknown 不扣用户，成本照实（§5.5.3）
            unknown = true;
        }
        BigDecimal platformCovered = increment.subtract(userCharge).max(BigDecimal.ZERO);

        // usage_record（seq=1，幂等由 (request_id, retry_seq, seq) 唯一键＋accounted_at 双保险）
        jdbc.update(
                "INSERT INTO business_usage_record (id, reply_id, request_id, retry_seq, model_id, seq,"
                        + " source, `precision`, is_billable, input_tokens, output_tokens,"
                        + " cache_read_tokens, cache_write_tokens, non_token_items, pricing_snapshot,"
                        + " raw_credits, charged_credits, platform_covered_credits)"
                        + " VALUES (?, ?, ?, ?, ?, 1, 'model_call', ?, ?, ?, ?, ?, ?, '{}', ?, ?, ?, ?)",
                ShortId.next(),
                row.replyId(),
                requestId,
                retrySeq,
                record.get("model_id"),
                billable ? precision : "unknown",
                billable ? 1 : 0,
                record.get("input_tokens"),
                record.get("output_tokens"),
                record.get("cache_read_tokens"),
                record.get("cache_write_tokens"),
                row.pricingSnapshot(),
                raw,
                userCharge,
                platformCovered);

        // 批次三额推进（accrued＝settled＋platform_covered 恒等，§5.5.1）
        jdbc.update(
                "UPDATE business_settle_batch SET accrued_credits = accrued_credits + ?,"
                        + " settled_credits = settled_credits + ?,"
                        + " platform_covered_credits = platform_covered_credits + ?,"
                        + " last_activity_at = ? WHERE reply_id = ?",
                increment,
                userCharge,
                platformCovered,
                Timestamp.from(clock.now()),
                row.replyId());

        // accounted_at＋清除 observed（同事务防双减）
        jdbc.update(
                "UPDATE business_gateway_call_record SET accounted_at = NOW(6), observed_credits = 0,"
                        + " finished_at = NOW(6), status = CASE WHEN status = 'failed' THEN status"
                        + " ELSE 'ended' END WHERE request_id = ? AND retry_seq = ?",
                requestId,
                retrySeq);
        return new SettleResult(raw, increment, userCharge, platformCovered, false, unknown);
    }

    /** 调用时刻命中的四维单价（批次快照基价＋分时带，rate_version 对齐）。 */
    private BigDecimal rawCreditsOf(Map<String, Object> record, SettleBatchRepository.BatchRow row) {
        // T05/F14：结算只读调用记录冻结的模型子集快照（基价＋分时规则）——
        // 不重查可变规则，旧轮不被追溯变价（§3.3；§5.5.2-1 价格集段）
        String attemptSnapshot = (String) record.get("pricing_snapshot");
        PricingSnapshot frozen = PricingSnapshot.fromJson(attemptSnapshot);
        String recordModel = (String) record.get("model_id");
        PricingSnapshot.ModelPriceSet set =
                recordModel != null && frozen.has(recordModel)
                        ? frozen.model(recordModel)
                        : frozen.only();
        DimensionPrices base = set.prices();
        Instant occurredAt = ((Timestamp) record.get("created_at")).toInstant();
        java.util.List<TimeBandRule> rules =
                frozen.frozenBands(recordModel != null ? recordModel : set.modelId());
        DimensionPrices effective = TimeBandMatcher.resolve(
                occurredAt, recordModel != null ? recordModel : set.modelId(), set.rateVersion(), rules, base);
        boolean cacheInPrompt = set.cacheInPromptTokens();
        TokenUsage usage = new TokenUsage(
                longOf(record.get("input_tokens")),
                longOf(record.get("output_tokens")),
                longOf(record.get("cache_read_tokens")),
                longOf(record.get("cache_write_tokens")));
        return PricingCalculator.rawCredits(usage, effective, List.of(), cacheInPrompt);
    }

    /**
     * §5.4.2 累计差额（T07 账务-2/账务-5）：due_k＝ceil4(max(Σ已确认 raw, 轮最低费))，
     * 增量＝max(0, due_k − 已确认应计)。已确认应计（批次 accrued，轮锁内当前读）即 due_{k−1}
     * ——多模型最高最低费经累计应计继承，不按当前调用自身最低费重算；
     * 历史 raw 查询 FOR UPDATE 当前读，去除锁前 RR 快照对已确认累计的污染（F20）。
     */
    private BigDecimal incrementalDue(
            SettleBatchRepository.BatchRow row, BigDecimal raw, Map<String, Object> record) {
        BigDecimal previous = BigDecimal.ZERO;
        List<BigDecimal> priorRaws = jdbc.queryForList(
                "SELECT raw_credits FROM business_usage_record WHERE reply_id = ? AND is_billable = 1"
                        + " AND `precision` = 'measured' AND raw_credits IS NOT NULL FOR UPDATE",
                BigDecimal.class,
                row.replyId());
        for (BigDecimal prior : priorRaws) {
            previous = previous.add(prior);
        }
        BigDecimal minCharge = frozenMinCharge(record, row);
        BigDecimal dueAfter = com.uwork.server.pricing.CreditMath.ceil4(previous.add(raw).max(minCharge));
        BigDecimal increment = dueAfter.subtract(row.accruedCredits()).max(BigDecimal.ZERO);
        return increment;
    }

    /** 流断恢复扫描（§5.5.2-7：按 upstream_request_id 留查；漏报终态标 unknown 不扣用户）。 */
    public int sweepInterrupted(Instant staleBefore) {
        List<Map<String, Object>> stale = jdbc.queryForList(
                "SELECT request_id, retry_seq, status FROM business_gateway_call_record"
                        + " WHERE accounted_at IS NULL AND status IN ('admitted', 'streaming')"
                        + " AND created_at < ? LIMIT 100",
                Timestamp.from(staleBefore));
        int swept = 0;
        for (Map<String, Object> record : stale) {
            // 有 final_usage（恢复查询取得）按 measured 记账；否则标 unknown（不扣用户，§5.5.3）
            if (finalUsagePresent(record)) {
                settleCall((String) record.get("request_id"), ((Number) record.get("retry_seq")).intValue());
            } else {
                jdbc.update(
                        "UPDATE business_gateway_call_record SET status = 'interrupted',"
                                + " usage_precision = 'unknown', finished_at = NOW(6) WHERE request_id = ?"
                                + " AND retry_seq = ? AND accounted_at IS NULL",
                        record.get("request_id"),
                        record.get("retry_seq"));
            }
            swept++;
        }
        return swept;
    }

    private boolean finalUsagePresent(Map<String, Object> record) {
        Map<String, Object> fresh = jdbc.queryForMap(
                "SELECT usage_precision, input_tokens FROM business_gateway_call_record"
                        + " WHERE request_id = ? AND retry_seq = ?",
                record.get("request_id"),
                record.get("retry_seq"));
        return "measured".equals(fresh.get("usage_precision"));
    }

    private DimensionPrices snapshotPrices(String pricingSnapshot) {
        try {
            JsonNode node = mapper.readTree(pricingSnapshot);
            return new DimensionPrices(
                    new BigDecimal(node.path("input_credits_per_ktok").asText("0")),
                    new BigDecimal(node.path("output_credits_per_ktok").asText("0")),
                    new BigDecimal(node.path("cache_read_credits_per_ktok").asText("0")),
                    new BigDecimal(node.path("cache_write_credits_per_ktok").asText("0")));
        } catch (Exception e) {
            return new DimensionPrices(BigDecimal.ZERO, BigDecimal.ZERO, BigDecimal.ZERO, BigDecimal.ZERO);
        }
    }

    private boolean snapshotCacheInPrompt(String pricingSnapshot) {
        try {
            return mapper.readTree(pricingSnapshot).path("cache_in_prompt_tokens").asBoolean(false);
        } catch (Exception e) {
            return false;
        }
    }

    private BigDecimal minChargeOf(String pricingSnapshot) {
        try {
            return new BigDecimal(mapper.readTree(pricingSnapshot).path("min_charge_credits").asText("0"));
        } catch (Exception e) {
            return BigDecimal.ZERO;
        }
    }

    /** 最低费：优先调用子集快照（逐尝试冻结）；旧批次回退批快照平铺键（兼容读）。 */
    private BigDecimal frozenMinCharge(Map<String, Object> record, SettleBatchRepository.BatchRow row) {
        String attemptSnapshot = (String) record.get("pricing_snapshot");
        if (attemptSnapshot != null && attemptSnapshot.contains("\"models\"")) {
            PricingSnapshot frozen = PricingSnapshot.fromJson(attemptSnapshot);
            return frozen.only().minChargeCredits();
        }
        return minChargeOf(row.pricingSnapshot());
    }

    private static Long longOf(Object value) {
        return value == null ? null : ((Number) value).longValue();
    }

    /** MySQL TINYINT(1) 经 JDBC 返回 Boolean，统一转布尔。 */
    private static boolean truthy(Object value) {
        if (value instanceof Boolean b) {
            return b;
        }
        return value instanceof Number number && number.intValue() == 1;
    }
}
