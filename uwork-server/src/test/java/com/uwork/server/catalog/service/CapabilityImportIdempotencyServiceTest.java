package com.uwork.server.catalog.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.when;

import com.uwork.server.catalog.dao.CapabilityImportRequestRepository;
import com.uwork.server.catalog.model.CapabilityImportRequestDO;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.dao.DuplicateKeyException;
import tools.jackson.databind.ObjectMapper;

/**
 * 规范化幂等请求服务单测（§3.17「幂等与结果」）：同 key 同哈希重放首次结果、
 * 同 key 不同哈希 409 冲突、处理中重复 409、失败落 failed、调用方声明 partial。
 * 仓库用内存夹具（Mockito thenAnswer 模拟主键冲突语义），无真库。
 */
class CapabilityImportIdempotencyServiceTest {

    private final ObjectMapper mapper = new ObjectMapper();
    private final Map<String, CapabilityImportRequestDO> store = new HashMap<>();

    /** 内存仓库夹具：insertProcessing 模拟主键冲突；complete 就地更新状态与结果。 */
    private CapabilityImportRequestRepository inMemoryRepo() {
        CapabilityImportRequestRepository repo =
                Mockito.mock(CapabilityImportRequestRepository.class);
        Mockito.doAnswer(inv -> {
            String key = inv.getArgument(1);
            if (store.containsKey(key)) {
                throw new DuplicateKeyException("主键冲突：" + key);
            }
            store.put(key, new CapabilityImportRequestDO(
                    inv.getArgument(0), key, inv.getArgument(2), inv.getArgument(3),
                    "processing", "null", Timestamp.from(Instant.now()), null));
            return null;
        }).when(repo).insertProcessing(anyString(), anyString(), anyString(), anyString(), anyString());
        when(repo.find(anyString(), anyString()))
                .thenAnswer(inv -> Optional.ofNullable(store.get(inv.getArgument(1))));
        Mockito.doAnswer(inv -> {
            CapabilityImportRequestDO existing = store.get(inv.getArgument(1));
            if (existing != null) {
                store.put(inv.getArgument(1), new CapabilityImportRequestDO(
                        existing.actorAccountId(), existing.idempotencyKey(),
                        existing.sourceType(), existing.requestHash(),
                        inv.getArgument(2), inv.getArgument(3),
                        existing.createdAt(), inv.getArgument(4)));
            }
            return null;
        }).when(repo).complete(anyString(), anyString(), anyString(), anyString(), any());
        return repo;
    }

    @Test
    void sameKeySameHashReplaysAndDifferentHashConflicts() {
        var service = new CapabilityImportIdempotencyService(inMemoryRepo(),
                new CanonicalJson(mapper), mapper);
        var request = Map.of("items", List.of(Map.of("slug", "a")));
        String first = service.execute("op1", "k1", "skillhub", request, () -> "ok");
        String replay = service.execute("op1", "k1", "skillhub", request, () -> {
            throw new IllegalStateException("重放不应再次执行 work");
        });
        assertThat(first).isEqualTo("ok");
        assertThat(replay).isEqualTo("ok");
        assertThatThrownBy(() -> service.execute("op1", "k1", "skillhub",
                Map.of("items", List.of(Map.of("slug", "b"))), () -> "fail"))
                .isInstanceOfSatisfying(ApiException.class,
                        error -> assertThat(error.code())
                                .isEqualTo(ApiError.CAPABILITY_IDEMPOTENCY_CONFLICT));
    }

    @Test
    void processingRequestReturnsInProgress() {
        var service = new CapabilityImportIdempotencyService(inMemoryRepo(),
                new CanonicalJson(mapper), mapper);
        // 预置处理中行（哈希与请求一致）
        store.put("k1", new CapabilityImportRequestDO(
                "op1", "k1", "skillhub", service.canonicalHash(Map.of("a", 1)),
                "processing", "null", Timestamp.from(Instant.EPOCH), null));
        assertThatThrownBy(() -> service.execute("op1", "k1", "skillhub",
                Map.of("a", 1), () -> "x"))
                .isInstanceOfSatisfying(ApiException.class,
                        error -> assertThat(error.code())
                                .isEqualTo(ApiError.CAPABILITY_IMPORT_IN_PROGRESS));
    }

    @Test
    void failedWorkRecordsFailedStatusAndRethrows() {
        var service = new CapabilityImportIdempotencyService(inMemoryRepo(),
                new CanonicalJson(mapper), mapper);
        assertThatThrownBy(() -> service.execute("op1", "k9", "modelscope",
                Map.of("x", 1), () -> {
                    throw new ApiException(
                            ApiError.CAPABILITY_EXTERNAL_IMPORT_FAILED,
                            org.springframework.http.HttpStatus.BAD_REQUEST,
                            "单项失败");
                }))
                .isInstanceOf(ApiException.class);
        assertThat(store.get("k9").status()).isEqualTo("failed");
        assertThat(store.get("k9").resultJson()).contains("CAPABILITY_EXTERNAL_IMPORT_FAILED");
    }

    @Test
    void callerDeclaredStatusIsPersisted() {
        var service = new CapabilityImportIdempotencyService(inMemoryRepo(),
                new CanonicalJson(mapper), mapper);
        @SuppressWarnings("unchecked")
        Map<String, List<String>> outcome = service.execute("op1", "k2", "skillhub",
                Map.of("items", List.of()),
                () -> Map.of("succeeded", List.of(), "failed", List.of("b")),
                (Class<Map<String, List<String>>>) (Class<?>) Map.class,
                r -> r.get("failed").isEmpty() ? "succeeded" : "partial");
        assertThat(outcome).containsKey("failed");
        assertThat(store.get("k2").status()).isEqualTo("partial");
    }
}
