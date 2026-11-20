package com.uwork.server.gateway;

import com.uwork.server.billing.CallAccountService;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 计量端点接入（Task 10）：上游接受→记录 upstream_request_id 与 streaming 态；
 * 调用结束→最终原生 usage 落 call_record（measured/unknown）→每调用记账 settleCall。
 * usage 缺失＝unknown 不当 0（§5.5.2-3；客户端事件绝非收费真源）。
 */
@Service
public class MeteringEndpoint {

    private final CallAccountService accounting;
    private final JdbcTemplate jdbc;
    private final ObjectMapper mapper;

    public MeteringEndpoint(CallAccountService accounting, JdbcTemplate jdbc, ObjectMapper mapper) {
        this.accounting = accounting;
        this.jdbc = jdbc;
        this.mapper = mapper;
    }

    /** 上游受理：留痕 upstream_request_id（流断恢复按其查询，§5.5.3）与 streaming 态。 */
    public void onUpstreamAccepted(String requestId, int retrySeq, String upstreamRequestId, boolean stream) {
        jdbc.update(
                "UPDATE business_gateway_call_record SET status = 'streaming', upstream_request_id = ?"
                        + " WHERE request_id = ? AND retry_seq = ?",
                upstreamRequestId,
                requestId,
                retrySeq);
    }

    /** 调用结束：写最终 usage（无则 unknown）并触发每调用记账（HAZARD-22 防线主链）。 */
    public void onCallFinished(String requestId, int retrySeq, String usageJson) {
        Long input = null;
        Long output = null;
        Long cacheRead = null;
        Long cacheWrite = null;
        String precision = "unknown";
        if (usageJson != null) {
            try {
                JsonNode usage = mapper.readTree(usageJson).path("usage");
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
                }
            } catch (Exception e) {
                precision = "unknown";
            }
        }
        jdbc.update(
                "UPDATE business_gateway_call_record SET input_tokens = ?, output_tokens = ?,"
                        + " cache_read_tokens = ?, cache_write_tokens = ?, usage_precision = ?,"
                        + " final_usage_json = ?, finished_at = NOW(6), status = 'ended'"
                        + " WHERE request_id = ? AND retry_seq = ?",
                input,
                output,
                cacheRead,
                cacheWrite,
                precision,
                usageJson,
                requestId,
                retrySeq);
        accounting.settleCall(requestId, retrySeq);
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

}
