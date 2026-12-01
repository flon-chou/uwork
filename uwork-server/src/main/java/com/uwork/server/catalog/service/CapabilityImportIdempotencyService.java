package com.uwork.server.catalog.service;

import com.uwork.server.catalog.dao.CapabilityImportRequestRepository;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.function.Function;
import java.util.function.Supplier;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;

/**
 * 规范化幂等请求服务（§3.17「幂等与结果」）：请求哈希＝去除 Idempotency-Key 后规范化 JSON 的
 * SHA-256（CanonicalJson）；按「操作者＋key」写 business_capability_import_request。
 * 同 key 同哈希返回首次结果；同 key 不同哈希 409 CAPABILITY_IDEMPOTENCY_CONFLICT；
 * 处理中重复请求 409 CAPABILITY_IMPORT_IN_PROGRESS；work 异常落 failed 后原样重抛。
 */
@Service
public class CapabilityImportIdempotencyService {

    private final CapabilityImportRequestRepository requests;
    private final CanonicalJson canonicalJson;
    private final ObjectMapper mapper;

    public CapabilityImportIdempotencyService(
            CapabilityImportRequestRepository requests,
            CanonicalJson canonicalJson,
            ObjectMapper mapper) {
        this.requests = requests;
        this.canonicalJson = canonicalJson;
        this.mapper = mapper;
    }

    /** 简化入口：重放结果按 JSON 自然映射（标量/Map/List）返回；结果为 POJO 时请用带类型的重载。 */
    @SuppressWarnings("unchecked")
    public <T> T execute(
            String actorAccountId,
            String idempotencyKey,
            String sourceType,
            Object request,
            Supplier<T> work) {
        Object result = execute(
                actorAccountId,
                idempotencyKey,
                sourceType,
                request,
                (Supplier<Object>) work,
                Object.class);
        return (T) result;
    }

    /** 带结果类型入口：重放路径按 resultType 反序列化。 */
    public <T> T execute(
            String actorAccountId,
            String idempotencyKey,
            String sourceType,
            Object request,
            Supplier<T> work,
            Class<T> resultType) {
        return execute(actorAccountId, idempotencyKey, sourceType, request, work,
                resultType, result -> "succeeded");
    }

    /**
     * 核心入口：statusOf 由调用方按业务结果声明行状态（succeeded/partial/failed）。
     * 插入 processing 占位后执行 work；唯一键冲突时读既有行判定重放/冲突/处理中。
     */
    public <T> T execute(
            String actorAccountId,
            String idempotencyKey,
            String sourceType,
            Object request,
            Supplier<T> work,
            Class<T> resultType,
            Function<T, String> statusOf) {
        String hash = canonicalJson.sha256(request);
        try {
            // result_json NOT NULL：占位 null（JSON 字面量），完成时覆盖
            requests.insertProcessing(actorAccountId, idempotencyKey, sourceType, hash, "null");
        } catch (DuplicateKeyException e) {
            var existing = requests.find(actorAccountId, idempotencyKey)
                    .orElseThrow(() -> e);
            if (!hash.equals(existing.requestHash())) {
                throw new ApiException(
                        ApiError.CAPABILITY_IDEMPOTENCY_CONFLICT,
                        HttpStatus.CONFLICT,
                        "同一幂等键对应不同请求哈希：" + idempotencyKey);
            }
            if ("processing".equals(existing.status())) {
                throw new ApiException(
                        ApiError.CAPABILITY_IMPORT_IN_PROGRESS,
                        HttpStatus.CONFLICT,
                        "同一幂等请求仍在处理中：" + idempotencyKey);
            }
            return mapper.readValue(existing.resultJson(), resultType);
        }
        try {
            T result = work.get();
            requests.complete(
                    actorAccountId,
                    idempotencyKey,
                    statusOf.apply(result),
                    mapper.writeValueAsString(result),
                    Timestamp.from(Instant.now()));
            return result;
        } catch (ApiException e) {
            requests.complete(
                    actorAccountId,
                    idempotencyKey,
                    "failed",
                    errorJson(e.code(), e.getMessage()),
                    Timestamp.from(Instant.now()));
            throw e;
        } catch (RuntimeException e) {
            requests.complete(
                    actorAccountId,
                    idempotencyKey,
                    "failed",
                    errorJson(ApiError.CAPABILITY_EXTERNAL_IMPORT_FAILED, null),
                    Timestamp.from(Instant.now()));
            throw e;
        }
    }

    /** 供测试与调用方计算请求哈希（与 execute 内一致）。 */
    public String canonicalHash(Object request) {
        return canonicalJson.sha256(request);
    }

    private String errorJson(String code, String detail) {
        var node = mapper.createObjectNode();
        node.put("error", code);
        if (detail != null && !detail.isBlank()) {
            node.put("detail", detail);
        }
        return mapper.writeValueAsString(node);
    }
}
