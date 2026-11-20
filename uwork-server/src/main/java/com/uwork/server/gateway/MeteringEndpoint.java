package com.uwork.server.gateway;

import com.uwork.server.billing.CallAccountService;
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
    private final com.uwork.server.RecoveryProbeAccessor probe;

    public MeteringEndpoint(
            CallAccountService accounting,
            JdbcTemplate jdbc,
            ObjectMapper mapper,
            @Autowired(required = false) com.uwork.server.RecoveryProbeAccessor probe) {
        this.accounting = accounting;
        this.jdbc = jdbc;
        this.mapper = mapper;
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
        Long input = null;
        Long output = null;
        Long cacheRead = null;
        Long cacheWrite = null;
        String precision = "unknown";
        String usageOnlyJson = null;
        if (usageJson != null) {
            try {
                JsonNode root = mapper.readTree(usageJson);
                JsonNode usage = root.path("usage");
                if (usage.isMissingNode() && root.has("prompt_tokens")) {
                    // 上游语义直接是 usage 对象（无外壳）
                    usage = root;
                }
                if (!usage.isMissingNode() && usage.has("prompt_tokens")) {
                    input = usage.path("prompt_tokens").asLong();
                    output = usage.path("completion_tokens").asLong();
                    JsonNode cached = usage.path("prompt_tokens_details").path("cached_tokens");
                    cacheRead = cached.isNumber() ? cached.asLong() : null;
                    JsonNode cachedWrite = usage.path("cache_write_tokens");
                    if (!cachedWrite.isNumber()) {
                        cachedWrite = usage.path("completion_tokens_details").path("cached_creation_tokens");
                    }
                    cacheWrite = cachedWrite.isNumber() ? cachedWrite.asLong() : null;
                    precision = "measured";
                    // F09 数据最小化：持久化仅保留原生 usage 对象（无正文/外壳）
                    usageOnlyJson = mapper.writeValueAsString(usage);
                }
            } catch (Exception e) {
                precision = "unknown";
            }
        }
        jdbc.update(
                "UPDATE business_gateway_call_record SET input_tokens = ?, output_tokens = ?,"
                        + " cache_read_tokens = ?, cache_write_tokens = ?, usage_precision = ?,"
                        + " final_usage_json = ?, finished_at = NOW(6), status = 'ended'"
                        + " WHERE request_id = ? AND retry_seq = ? AND accounted_at IS NULL",
                input,
                output,
                cacheRead,
                cacheWrite,
                precision,
                usageOnlyJson,
                requestId,
                retrySeq);
        if (probe != null) {
            probe.blockAt("USAGE_WRITTEN"); // T08 恢复-1 注入点：usage 已写、结算未提交
        }
        accounting.settleCall(requestId, retrySeq);
        if (probe != null) {
            probe.blockAt("SETTLED"); // T08 恢复-1 注入点：结算已提交
        }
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
        Long input = null;
        Long output = null;
        Long cacheRead = null;
        Long cacheWrite = null;
        String usageOnlyJson = null;
        if (usageJson != null) {
            try {
                JsonNode root = mapper.readTree(usageJson);
                JsonNode usage = root.path("usage");
                if (usage.isMissingNode() && root.has("prompt_tokens")) {
                    usage = root;
                }
                if (!usage.isMissingNode() && usage.has("prompt_tokens")) {
                    input = usage.path("prompt_tokens").asLong();
                    output = usage.path("completion_tokens").asLong();
                    JsonNode cached = usage.path("prompt_tokens_details").path("cached_tokens");
                    cacheRead = cached.isNumber() ? cached.asLong() : null;
                    JsonNode cachedWrite = usage.path("completion_tokens_details").path("cached_creation_tokens");
                    cacheWrite = cachedWrite.isNumber() ? cachedWrite.asLong() : null;
                    usageOnlyJson = mapper.writeValueAsString(usage);
                }
            } catch (Exception e) {
                return false; // 迟到证据不可解析：留待对账告警，不覆盖事实
            }
        }
        Integer revision = jdbc.queryForObject(
                "SELECT usage_revision FROM business_gateway_call_record"
                        + " WHERE request_id = ? AND retry_seq = ?",
                Integer.class,
                requestId,
                retrySeq);
        if (revision == null) {
            return false;
        }
        ProviderCostSnapshot cost = providerCostOf(requestId, retrySeq, input, output, cacheRead, cacheWrite);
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

    /** 逐尝试核实成本与币种（§3.3：按 T05 冻结的供应商成本快照；未知保持 NULL 不写零）。 */
    private record ProviderCostSnapshot(BigDecimal amount, String currency) {}

    private ProviderCostSnapshot providerCostOf(
            String requestId, int retrySeq, Long input, Long output, Long cacheRead, Long cacheWrite) {
        if (input == null || output == null) {
            return new ProviderCostSnapshot(null, null); // 未知成本保持 NULL，不写零冒充实测
        }
        try {
            String snapshot = jdbc.queryForObject(
                    "SELECT pricing_snapshot FROM business_gateway_call_record"
                            + " WHERE request_id = ? AND retry_seq = ?",
                    String.class,
                    requestId,
                    retrySeq);
            JsonNode models = mapper.readTree(snapshot).path("models");
            JsonNode costNode = null;
            for (String key : models.propertyNames()) {
                costNode = models.path(key).path("provider_cost"); // 子集恰一模型
                break;
            }
            if (costNode == null || costNode.isMissingNode()) {
                return new ProviderCostSnapshot(null, null);
            }
            BigDecimal perMtokInput = new BigDecimal(costNode.path("input_per_mtok").asString("0"));
            BigDecimal perMtokOutput = new BigDecimal(costNode.path("output_per_mtok").asString("0"));
            BigDecimal perMtokCacheRead = new BigDecimal(costNode.path("cache_read_per_mtok").asString("0"));
            BigDecimal perMtokCacheWrite = new BigDecimal(costNode.path("cache_write_per_mtok").asString("0"));
            BigDecimal amount = new BigDecimal(input).multiply(perMtokInput)
                    .add(new BigDecimal(output).multiply(perMtokOutput))
                    .add(new BigDecimal(cacheRead == null ? 0 : cacheRead).multiply(perMtokCacheRead))
                    .add(new BigDecimal(cacheWrite == null ? 0 : cacheWrite).multiply(perMtokCacheWrite))
                    .divide(new BigDecimal("1000000"), 12, java.math.RoundingMode.HALF_UP)
                    .stripTrailingZeros();
            String currency = costNode.path("currency").isTextual()
                    ? costNode.path("currency").asString() : null;
            return new ProviderCostSnapshot(amount, currency);
        } catch (Exception e) {
            return new ProviderCostSnapshot(null, null);
        }
    }
}
