package com.uwork.server.modelgateway.relay.dao;

import com.uwork.server.modelgateway.relay.model.NormalizedUsage;
import com.uwork.server.modelgateway.relay.service.UsageNormalizer;
import com.uwork.server.common.ShortId;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** BYOK 调用记录：只记用量，不进轮次、守卫、结算与清扫。 */
@Repository
public class ByokCallRepository {

    public record Call(
            String replyId, String accountId, String deviceId, String requestId, String digest,
            String protocol, String upstreamHost, String modelId, boolean stream) {}

    public record Prior(String digest, String accountId, String replyId) {}

    private final JdbcTemplate jdbc;
    private final UsageNormalizer normalizer;

    public ByokCallRepository(JdbcTemplate jdbc, UsageNormalizer normalizer) {
        this.jdbc = jdbc;
        this.normalizer = normalizer;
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
        NormalizedUsage usage = normalizer.normalize(usageJson);
        boolean measured = usage.measured() && usage.input() != null;
        long input = measured ? usage.input() : 0;
        long output = measured ? usage.output() : 0;
        long cacheRead = usage.cacheRead() == null ? 0 : usage.cacheRead();
        long cacheWrite = usage.cacheWrite() == null ? 0 : usage.cacheWrite();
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
