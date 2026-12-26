package com.uwork.server.modelgateway.relay.service;

import com.uwork.server.modelgateway.relay.model.GatewayCallKind;
import com.uwork.server.modelgateway.relay.model.NormalizedUsage;
import com.uwork.server.common.RecoveryProbeAccessor;
import com.uwork.server.commerce.billing.service.CallAccountService;
import java.math.BigDecimal;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 计量端点接入（Task 10）：上游接受→记录 upstream_request_id 与 streaming 态；
 * 调用结束→最终原生 usage 落 call_record（measured/unknown）→每调用记账 settleCall。
 * usage 缺失＝unknown 不当 0（§5.5.2-3；客户端事件绝非收费真源）。
 * T08：终态计量更新带状态条件（accounted_at IS NULL）——禁止先覆盖事实再检查 accounted_at；
 * 已记账后的迟到用量只追加修订（usage_revision＋核实成本补齐），不改原结算事实与用户金额；
 * 恢复探针在「usage 已写、结算未提交」「结算已提交」两处提供测试独占进程注入点。
 */
@Service
public class MeteringEndpoint {

    private final CallAccountService accounting;
    private final JdbcTemplate jdbc;
    private final ObjectMapper mapper;
    private final UsageNormalizer normalizer;
    private final RecoveryProbeAccessor probe;

    public MeteringEndpoint(
            CallAccountService accounting,
            JdbcTemplate jdbc,
            ObjectMapper mapper,
            UsageNormalizer normalizer,
            @Autowired(required = false) RecoveryProbeAccessor probe) {
        this.accounting = accounting;
        this.jdbc = jdbc;
        this.mapper = mapper;
        this.normalizer = normalizer;
        this.probe = probe;
    }

    /** 上游受理：留痕 upstream_request_id（流断恢复按其查询，§5.5.3）与 streaming 态。 */
    public void onUpstreamAccepted(String requestId, int retrySeq, String upstreamRequestId, boolean stream) {
        jdbc.update(
                "UPDATE business_gateway_call_record SET status = 'streaming', upstream_request_id = ?"
                        + " WHERE request_id = ? AND retry_seq = ? AND accounted_at IS NULL",
                upstreamRequestId,
                requestId,
                retrySeq);
    }

    /** 调用结束：写最终 usage（无则 unknown）并触发每调用记账（HAZARD-22 防线主链）。
     * final_usage_json 只存原生 usage 对象——响应外壳/choices/工具参数不落计量域（T04 F09）。
     * T08：终态更新带状态条件（accounted_at IS NULL），重复结束/已记账行不被覆盖。 */
    public void onCallFinished(String requestId, int retrySeq, String usageJson) {
        onCallFinished(requestId, retrySeq, usageJson, false);
    }

    /** 按调用类型归一（§6.5.7）：对话四维；嵌入/重排仅输入（其余三维明确记 0），来源分别记 embedding/rerank。 */
    public void onCallFinished(String requestId, int retrySeq, String usageJson, GatewayCallKind kind) {
        GatewayCallKind callKind = kind == null ? GatewayCallKind.CHAT : kind;
        NormalizedUsage usage = switch (callKind) {
            case EMBEDDING -> normalizer.normalizeEmbedding(usageJson);
            case RERANK -> normalizer.normalizeRerank(usageJson);
            case DECISION -> normalizer.normalizeDecision(usageJson);
            case CHAT -> normalizer.normalize(usageJson);
        };
        Long input = usage.measured() ? usage.input() : null;
        // 实测行的输出维度沿旧口径：上游未给出时记 0（旧解析缺省 0）——成本核算要求输入输出俱在，
        // 落 NULL 会被当作未知成本放弃；嵌入/重排归一自身已给出明确 0
        Long output = usage.measured() ? (usage.output() == null ? 0L : usage.output()) : null;
        Long cacheRead = usage.measured() ? usage.cacheRead() : null;
        Long cacheWrite = usage.measured() ? usage.cacheWrite() : null;
        String precision = usage.measured() ? "measured" : "unknown";
        String usageOnlyJson = extractUsageJson(usageJson);
        jdbc.update(
                "UPDATE business_gateway_call_record SET input_tokens = ?, output_tokens = ?,"
                        + " cache_read_tokens = ?, cache_write_tokens = ?, reasoning_tokens = ?,"
                        + " usage_precision = ?, final_usage_json = ?, finished_at = NOW(6), status = 'ended'"
                        + " WHERE request_id = ? AND retry_seq = ? AND accounted_at IS NULL",
                input,
                output,
                cacheRead,
                cacheWrite,
                usage.measured() ? usage.reasoning() : null,
                precision,
                usageOnlyJson,
                requestId,
                retrySeq);
        if (probe != null) {
            probe.blockAt("USAGE_WRITTEN"); // T08 恢复-1 注入点：usage 已写、结算未提交
        }
        String source = switch (callKind) {
            case EMBEDDING -> "embedding";
            case RERANK -> "rerank";
            case DECISION -> "decision";
            case CHAT -> "model_call";
        };
        accounting.settleCall(requestId, retrySeq, source);
        if (probe != null) {
            probe.blockAt("SETTLED"); // T08 恢复-1 注入点：结算已提交
        }
    }

    /** 兼容旧调用：布尔仅区分嵌入出口与对话。 */
    public void onCallFinished(String requestId, int retrySeq, String usageJson, boolean embedding) {
        onCallFinished(requestId, retrySeq, usageJson,
                embedding ? GatewayCallKind.EMBEDDING : GatewayCallKind.CHAT);
    }

    /** 流断/异常终态：失败尝试不记账（is_billable=0 已由重试环标）。 */
    public void onCallInterrupted(String requestId, int retrySeq) {
        jdbc.update(
                "UPDATE business_gateway_call_record SET status = 'interrupted', finished_at = NOW(6),"
                        + " usage_precision = CASE WHEN usage_precision = 'unknown' THEN 'unknown'"
                        + " ELSE usage_precision END WHERE request_id = ? AND retry_seq = ?"
                        + " AND accounted_at IS NULL",
                requestId,
                retrySeq);
    }

    /**
     * 迟到用量（恢复-6）：已记账（accounted_at 非空）行只追加修订证据——usage_revision 递增
     * （版本条件 CAS）、final_usage_json 缺失时补存原生 usage、按 T05 成本快照核实成本可补齐
     * （upstream_cost/upstream_currency）；原结算事实、用量四维、precision、is_billable、
     * 用户实扣与批次累计一律不改，不自动追扣。返回 true＝修订已追加。
     */
    public boolean appendLateUsage(String requestId, int retrySeq, String usageJson) {
        NormalizedUsage usage = normalizer.normalize(usageJson);
        if (!usage.measured() || usage.input() == null) {
            return false; // 迟到证据不可解析或输入不可识别：留待对账告警，不覆盖事实
        }
        Long input = usage.input();
        Long output = usage.output();
        Long cacheRead = usage.cacheRead();
        Long cacheWrite = usage.cacheWrite();
        String usageOnlyJson = extractUsageJson(usageJson);
        Integer revision = jdbc.queryForObject(
                "SELECT usage_revision FROM business_gateway_call_record"
                        + " WHERE request_id = ? AND retry_seq = ?",
                Integer.class,
                requestId,
                retrySeq);
        if (revision == null) {
            return false;
        }
        ProviderCostSnapshot cost = providerCostOf(requestId, retrySeq, input, output, cacheRead, cacheWrite,
                !"anthropic".equals(usage.sourceForm()),
                usage.reasoning() != null && usage.reasoning() > 0);
        int updated = jdbc.update(
                "UPDATE business_gateway_call_record SET"
                        + " usage_revision = usage_revision + 1,"
                        + " final_usage_json = COALESCE(final_usage_json, ?),"
                        + " upstream_cost = COALESCE(upstream_cost, ?),"
                        + " upstream_currency = COALESCE(upstream_currency, ?)"
                        + " WHERE request_id = ? AND retry_seq = ? AND accounted_at IS NOT NULL"
                        + " AND usage_revision = ?",
                usageOnlyJson,
                cost.amount(),
                cost.currency(),
                requestId,
                retrySeq,
                revision);
        return updated == 1;
    }

    /**
     * 只保留原生 usage 对象（无外壳）。解析不出对象（含 "usage": null 这类占位帧）返回 null：
     * 列保持为空，迟到用量仍可回填（appendLateUsage 的 COALESCE），不会落一个字面量 "null"。
     */
    private String extractUsageJson(String usageJson) {
        if (usageJson == null) {
            return null;
        }
        try {
            JsonNode root = mapper.readTree(usageJson);
            JsonNode usage = root.path("usage");
            JsonNode node = usage.isMissingNode() ? root : usage;
            return node.isObject() ? node.toString() : null;
        } catch (Exception e) {
            return null;
        }
    }

    /** 逐尝试核实成本与币种（§3.3：按 T05 冻结的供应商成本快照；未知保持 NULL 不写零）。 */
    private record ProviderCostSnapshot(BigDecimal amount, String currency) {}

    private ProviderCostSnapshot providerCostOf(
            String requestId, int retrySeq, Long input, Long output, Long cacheRead, Long cacheWrite,
            boolean cacheInPrompt, boolean reasoningOutput) {
        if (input == null || output == null) {
            return new ProviderCostSnapshot(null, null); // 未知成本保持 NULL，不写零冒充实测
        }
        try {
            var record = jdbc.queryForMap(
                    "SELECT pricing_snapshot, created_at FROM business_gateway_call_record"
                            + " WHERE request_id = ? AND retry_seq = ?",
                    requestId,
                    retrySeq);
            var set = com.uwork.server.commerce.billing.service.PricingSnapshot
                    .fromJson((String) record.get("pricing_snapshot")).only();
            java.time.Instant occurredAt = ((java.sql.Timestamp) record.get("created_at")).toInstant();
            BigDecimal amount = set.providerCostAmount(
                    input, output, cacheRead == null ? 0 : cacheRead, cacheWrite == null ? 0 : cacheWrite,
                    cacheInPrompt, occurredAt, reasoningOutput);
            return new ProviderCostSnapshot(amount, amount == null ? null : set.providerCurrency());
        } catch (Exception e) {
            return new ProviderCostSnapshot(null, null);
        }
    }
}
