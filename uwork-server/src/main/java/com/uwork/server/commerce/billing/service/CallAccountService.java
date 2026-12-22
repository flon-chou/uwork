package com.uwork.server.commerce.billing.service;

import com.uwork.server.commerce.billing.model.SettleBatchDO;
import com.uwork.server.commerce.billing.dao.BillingSubjectRepository;
import com.uwork.server.commerce.billing.dao.MemberQuotaRepository;
import com.uwork.server.commerce.billing.dao.SettleBatchRepository;
import com.uwork.server.commerce.pricing.service.PricingCalculator;
import com.uwork.server.commerce.pricing.dto.DimensionPrices;
import com.uwork.server.commerce.pricing.dto.TokenUsage;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.ShortId;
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
    private final LedgerService ledger;
    private final TransactionTemplate tx;
    private final JdbcTemplate jdbc;
    private final ClockHolder clock;
    private final ObjectMapper mapper;

    public CallAccountService(
            SettleBatchRepository batches,
            BillingSubjectRepository subjects,
            MemberQuotaRepository quotas,
            LedgerService ledger,
            TransactionTemplate tx,
            JdbcTemplate jdbc,
            ClockHolder clock,
            ObjectMapper mapper) {
        this.batches = batches;
        this.subjects = subjects;
        this.quotas = quotas;
        this.ledger = ledger;
        this.tx = tx;
        this.jdbc = jdbc;
        this.clock = clock;
        this.mapper = mapper;
    }

    public SettleResult settleCall(String requestId, int retrySeq) {
        return settleCall(requestId, retrySeq, "model_call");
    }

    /** 用量明细来源由调用方显式给出（嵌入出口＝embedding；其余沿用 model_call）。 */
    public SettleResult settleCall(String requestId, int retrySeq, String source) {
        // 定位不可变关联的读取放在业务事务外（§3.4）；首触初始化亦在事务外（T07 F19）
        Map<String, Object> located = jdbc.queryForMap(
                "SELECT reply_id, owner_type, owner_id FROM business_gateway_call_record"
                        + " WHERE request_id = ? AND retry_seq = ?",
                requestId,
                retrySeq);
        subjects.ensure((String) located.get("owner_type"), (String) located.get("owner_id"));
        return tx.execute(status -> doSettle(requestId, retrySeq, source));
    }

    private SettleResult doSettle(String requestId, int retrySeq, String source) {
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
        SettleBatchDO row = batch.get();
        Map<String, Object> record = jdbc.queryForMap(
                "SELECT reply_id, account_id, owner_type, owner_id, quota_period, model_id, retry_seq,"
                        + " status, usage_precision, is_billable, input_tokens, output_tokens,"
                        + " cache_read_tokens, cache_write_tokens, reasoning_tokens, final_usage_json,"
                        + " request_digest, pricing_snapshot, created_at, accounted_at"
                        + " FROM business_gateway_call_record"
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
            raw = rawCreditsOf(record);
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
                        + " VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?, ?, ?)",
                ShortId.next(),
                row.replyId(),
                requestId,
                retrySeq,
                record.get("model_id"),
                source,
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

        // accounted_at＋清除 observed（同事务防双减）＋每尝试上游成本（T08：按 T05 冻结的
        // 供应商成本快照计算实际成本/币种，与用户售价积分尾差分列；未知成本保持 NULL 不写零）
        Object[] cost = upstreamCostOf(record);
        jdbc.update(
                "UPDATE business_gateway_call_record SET accounted_at = NOW(6), observed_credits = 0,"
                        + " finished_at = NOW(6), status = CASE WHEN status = 'failed' THEN status"
                        + " ELSE 'ended' END, upstream_cost = ?, upstream_currency = ?"
                        + " WHERE request_id = ? AND retry_seq = ? AND accounted_at IS NULL",
                cost[0],
                cost[1],
                requestId,
                retrySeq);
        return new SettleResult(raw, increment, userCharge, platformCovered, false, unknown);
    }

    /** 逐尝试上游成本（按调用冻结的 provider_cost 原价版本×四维用量，原币；未知保持 NULL）。 */
    private Object[] upstreamCostOf(Map<String, Object> record) {
        try {
            Long input = longOf(record.get("input_tokens"));
            Long output = longOf(record.get("output_tokens"));
            if (input == null || output == null) {
                return new Object[] {null, null}; // 未知成本保持 NULL，不写零冒充实测
            }
            PricingSnapshot.ModelPriceSet set = frozenSet(record);
            Instant occurredAt = ((Timestamp) record.get("created_at")).toInstant();
            BigDecimal amount = set.providerCostAmount(
                    input, output, longOrZero(record.get("cache_read_tokens")),
                    longOrZero(record.get("cache_write_tokens")), cacheInPromptOf(record),
                    occurredAt, reasoningOutputOf(record));
            return new Object[] {amount, amount == null ? null : set.providerCurrency()};
        } catch (Exception e) {
            return new Object[] {null, null};
        }
    }

    private static long longOrZero(Object value) {
        Long v = longOf(value);
        return v == null ? 0 : v;
    }

    /** 调用时刻命中的四维单价：只读调用记录冻结的模型子集快照（阶梯/时段/思考模式价）。 */
    private BigDecimal rawCreditsOf(Map<String, Object> record) {
        PricingSnapshot.ModelPriceSet set = frozenSet(record);
        Instant occurredAt = ((Timestamp) record.get("created_at")).toInstant();
        TokenUsage usage = new TokenUsage(
                longOf(record.get("input_tokens")),
                longOf(record.get("output_tokens")),
                longOf(record.get("cache_read_tokens")),
                longOf(record.get("cache_write_tokens")));
        boolean cacheInPrompt = cacheInPromptOf(record);
        long requestInputLength = PricingCalculator.requestInputLength(usage, cacheInPrompt);
        DimensionPrices effective = set.resolvePrices(
                occurredAt, requestInputLength, reasoningOutputOf(record));
        return PricingCalculator.rawCredits(usage, effective, List.of(), cacheInPrompt);
    }

    private PricingSnapshot.ModelPriceSet frozenSet(Map<String, Object> record) {
        PricingSnapshot frozen = PricingSnapshot.fromJson((String) record.get("pricing_snapshot"));
        String recordModel = (String) record.get("model_id");
        return recordModel != null && frozen.has(recordModel)
                ? frozen.model(recordModel)
                : frozen.only();
    }

    /** 缓存口径按用量字段形态归一：Anthropic 形态（input_tokens 不含缓存）不扣减，其余 prompt_tokens 含缓存。 */
    private boolean cacheInPromptOf(Map<String, Object> record) {
        JsonNode usage = usageNode(record.get("final_usage_json"));
        if (usage == null) {
            return true;
        }
        return !usage.path("input_tokens").isNumber();
    }

    /** 是否输出思考过程：reasoning_tokens 落列优先，缺失时回落原始 usage 的 reasoning_tokens。 */
    private boolean reasoningOutputOf(Map<String, Object> record) {
        Long reasoning = longOf(record.get("reasoning_tokens"));
        if (reasoning != null && reasoning > 0) {
            return true;
        }
        JsonNode usage = usageNode(record.get("final_usage_json"));
        if (usage == null) {
            return false;
        }
        JsonNode marker = usage.path("reasoning_tokens");
        if (marker.isNumber() && marker.asLong() > 0) {
            return true;
        }
        JsonNode tokens = usage.path("completion_tokens_details").path("reasoning_tokens");
        return tokens.isNumber() && tokens.asLong() > 0;
    }

    private JsonNode usageNode(Object raw) {
        if (raw == null) {
            return null;
        }
        try {
            JsonNode root = mapper.readTree(String.valueOf(raw));
            JsonNode usage = root.path("usage");
            return usage.isObject() ? usage : root;
        } catch (Exception e) {
            return null;
        }
    }

    /**
     * §5.4.2 累计差额（T07 账务-2/账务-5）：due_k＝ceil4(max(Σ已确认 raw, 轮最低费))，
     * 增量＝max(0, due_k − 已确认应计)。已确认应计（批次 accrued，轮锁内当前读）即 due_{k−1}
     * ——多模型最高最低费经累计应计继承，不按当前调用自身最低费重算；
     * 历史 raw 查询 FOR UPDATE 当前读，去除锁前 RR 快照对已确认累计的污染（F20）。
     */
    private BigDecimal incrementalDue(
            SettleBatchDO row, BigDecimal raw, Map<String, Object> record) {
        BigDecimal previous = BigDecimal.ZERO;
        List<BigDecimal> priorRaws = jdbc.queryForList(
                "SELECT raw_credits FROM business_usage_record WHERE reply_id = ? AND is_billable = 1"
                        + " AND `precision` = 'measured' AND raw_credits IS NOT NULL FOR UPDATE",
                BigDecimal.class,
                row.replyId());
        for (BigDecimal prior : priorRaws) {
            previous = previous.add(prior);
        }
        BigDecimal minCharge = frozenMinCharge(record);
        BigDecimal dueAfter = com.uwork.server.commerce.pricing.service.CreditMath.ceil4(previous.add(raw).max(minCharge));
        BigDecimal increment = dueAfter.subtract(row.accruedCredits()).max(BigDecimal.ZERO);
        return increment;
    }

    /** 流断恢复扫描（§5.5.2-7；T08：覆盖全部 accounted_at IS NULL 的待处理状态含 ended；
     * 全部汇入 settleCall 同一持久化收尾——measured 按实记账，unknown 明确终结不扣用户；
     * 幂等由 accounted_at 保证，不重发上游）。 */
    public int sweepInterrupted(Instant staleBefore) {
        List<Map<String, Object>> stale = jdbc.queryForList(
                "SELECT request_id, retry_seq, status FROM business_gateway_call_record"
                        + " WHERE accounted_at IS NULL AND status IN ('admitted', 'streaming', 'ended')"
                        + " AND created_at < ? LIMIT 100",
                Timestamp.from(staleBefore));
        int swept = 0;
        for (Map<String, Object> record : stale) {
            settleCall((String) record.get("request_id"), ((Number) record.get("retry_seq")).intValue());
            swept++;
        }
        return swept;
    }

    /** 最低费：调用记录冻结子集快照（逐尝试冻结）。 */
    private BigDecimal frozenMinCharge(Map<String, Object> record) {
        return frozenSet(record).minChargeCredits();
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
