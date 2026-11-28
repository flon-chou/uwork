package com.uwork.server.gateway;

import com.uwork.server.shared.ShortId;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** BYOK 调用记录：只记用量，不进轮次、守卫、结算与清扫。 */
@Repository
public class ByokCallRepository {

    public record Call(
            String replyId, String accountId, String deviceId, String requestId, String digest,
            String protocol, String upstreamHost, String modelId, boolean stream) {}

    public record Prior(String digest, String accountId, String replyId) {}

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private final JdbcTemplate jdbc;

    public ByokCallRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public Optional<Prior> findByRequestId(String requestId) {
        return jdbc.query(
                "SELECT request_digest, account_id, reply_id FROM business_byok_call_record"
                        + " WHERE request_id = ? ORDER BY retry_seq DESC LIMIT 1",
                (rs, i) -> new Prior(
                        rs.getString("request_digest"), rs.getString("account_id"), rs.getString("reply_id")),
                requestId).stream().findFirst();
    }

    public int insertAttempt(Call call, int retrySeq) {
        jdbc.update(
                "INSERT INTO business_byok_call_record (id, reply_id, account_id, device_id, request_id,"
                        + " request_digest, retry_seq, protocol, upstream_host, model_id, status,"
                        + " usage_precision, is_stream) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?,"
                        + " 'admitted', 'unknown', ?)",
                ShortId.next(), call.replyId(), call.accountId(), call.deviceId(), call.requestId(),
                call.digest(), retrySeq, call.protocol(), call.upstreamHost(), call.modelId(), call.stream());
        return retrySeq;
    }

    public void markFailed(String requestId, int retrySeq, String errorClass, Integer httpStatus) {
        jdbc.update(
                "UPDATE business_byok_call_record SET status = 'failed', error_class = ?,"
                        + " http_status = ?, finished_at = NOW(6) WHERE request_id = ? AND retry_seq = ?",
                errorClass, httpStatus, requestId, retrySeq);
    }

    public void finish(String requestId, int retrySeq, String usageJson) {
        boolean measured = false;
        long input = 0;
        long output = 0;
        long cacheRead = 0;
        long cacheWrite = 0;
        if (usageJson != null) {
            try {
                JsonNode root = MAPPER.readTree(usageJson);
                JsonNode usage = root.has("prompt_tokens") ? root : root.path("usage");
                if (usage.has("prompt_tokens")) {
                    measured = true;
                    input = usage.path("prompt_tokens").asLong(0);
                    output = usage.path("completion_tokens").asLong(0);
                    cacheRead = usage.path("prompt_tokens_details").path("cached_tokens").asLong(0);
                    cacheWrite = usage.path("cache_write_tokens").asLong(0);
                }
            } catch (Exception e) {
                measured = false;
            }
        }
        jdbc.update(
                "UPDATE business_byok_call_record SET status = 'ended', usage_precision = ?,"
                        + " input_tokens = ?, output_tokens = ?, cache_read_tokens = ?, cache_write_tokens = ?,"
                        + " duration_ms = TIMESTAMPDIFF(MICROSECOND, created_at, NOW(6)) DIV 1000,"
                        + " finished_at = NOW(6) WHERE request_id = ? AND retry_seq = ?",
                measured ? "measured" : "unknown", measured ? input : null, measured ? output : null,
                measured ? cacheRead : null, measured ? cacheWrite : null, requestId, retrySeq);
    }

    public void interrupt(String requestId, int retrySeq) {
        jdbc.update(
                "UPDATE business_byok_call_record SET status = 'interrupted',"
                        + " finished_at = NOW(6) WHERE request_id = ? AND retry_seq = ?",
                requestId, retrySeq);
    }
}
