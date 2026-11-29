package com.uwork.server.it;

import com.uwork.server.modelgateway.relay.model.ByokCallDO;
import com.uwork.server.modelgateway.relay.model.ByokCallPriorDO;
import static org.assertj.core.api.Assertions.assertThat;

import com.uwork.server.modelgateway.relay.service.ByokCallService;
import com.uwork.server.modelgateway.relay.dao.ByokCallRepository;
import com.uwork.server.modelgateway.relay.service.UsageNormalizer;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;

@Tag("it")
@SpringBootTest
class ByokCallIT extends ItBase {

    @Autowired JdbcTemplate jdbc;

    @BeforeEach
    void clearCalls() {
        jdbc.update("DELETE FROM business_byok_call_record");
    }

    @Test
    void 调用记录落库收尾且幂等回读按最后尝试() {
        ByokCallService repository = new ByokCallService(new ByokCallRepository(jdbc), new UsageNormalizer());
        ByokCallDO call = new ByokCallDO("reply-1", "acct", "dev", "req-1",
                "digest-1", "openai", "api.example.com", "m-a", true);
        repository.insertAttempt(call, 0);
        repository.markFailed("req-1", 0, "IOException", null);
        repository.insertAttempt(call, 1);
        repository.finish("req-1", 1,
                "{\"prompt_tokens\":12,\"completion_tokens\":34,\"prompt_tokens_details\":{\"cached_tokens\":3}}");

        Map<String, Object> failed = jdbc.queryForMap(
                "SELECT status FROM business_byok_call_record WHERE request_id = ? AND retry_seq = 0", "req-1");
        Map<String, Object> ended = jdbc.queryForMap(
                "SELECT status, usage_precision, input_tokens, output_tokens, cache_read_tokens, upstream_host"
                        + " FROM business_byok_call_record WHERE request_id = ? AND retry_seq = 1", "req-1");
        assertThat(failed).containsEntry("status", "failed");
        assertThat(ended).containsEntry("status", "ended").containsEntry("usage_precision", "measured")
                .containsEntry("input_tokens", 12L).containsEntry("output_tokens", 34L)
                .containsEntry("cache_read_tokens", 3L).containsEntry("upstream_host", "api.example.com");

        ByokCallPriorDO prior = repository.findByRequestId("req-1").orElseThrow();
        assertThat(prior.digest()).isEqualTo("digest-1");
        assertThat(prior.accountId()).isEqualTo("acct");
        assertThat(prior.replyId()).isEqualTo("reply-1");
    }

    @Test
    void 中断与未知用量分别落终态且不伪造零值() {
        ByokCallService repository = new ByokCallService(new ByokCallRepository(jdbc), new UsageNormalizer());
        repository.insertAttempt(new ByokCallDO(
                "reply-2", "acct", "dev", "req-interrupted", "digest-2", "anthropic",
                "api.anthropic.com", "claude", true), 0);
        repository.insertAttempt(new ByokCallDO(
                "reply-3", "acct", "dev", "req-unknown", "digest-3", "openai",
                "api.example.com", "m-b", false), 0);

        repository.interrupt("req-interrupted", 0);
        repository.finish("req-unknown", 0, null);

        assertThat(jdbc.queryForObject(
                "SELECT status FROM business_byok_call_record WHERE request_id = 'req-interrupted'",
                String.class)).isEqualTo("interrupted");
        Map<String, Object> unknown = jdbc.queryForMap(
                "SELECT status, usage_precision, input_tokens, output_tokens"
                        + " FROM business_byok_call_record WHERE request_id = 'req-unknown'");
        assertThat(unknown).containsEntry("status", "ended").containsEntry("usage_precision", "unknown")
                .containsEntry("input_tokens", null).containsEntry("output_tokens", null);
    }
}
