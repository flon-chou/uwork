package com.uwork.server.platform.audit.service;

import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.regex.Pattern;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import tools.jackson.core.StreamReadFeature;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;

/**
 * 端侧审计哈希链校验（T04；§2.6.1 链协议段；§3.5 底座整改计划）。
 *
 * <p>字节协议（唯一实现口径；端侧内核阶段 5 按同公式上送）：
 * {@code entry_hash = SHA-256(hex_decode(prev_hash) || uint64_be(chain_index) || UTF8(payload_json))}
 * 创世 prev_hash 为 64 个零；chain_index 从 1 递增、跨批续接。
 * payload_json 为原始传输字符串——本类按同一字节串验摘要，再以标准 JSON 解析器
 * （开启重复键严格检测）验证白名单与结构，不手写第二套跨语言规范化算法。
 *
 * <p>载荷白名单（隐私-2）：action 命名规范＋metadata 结构校验（对象/标量类型白名单、
 * 键数/深度/字符串长度/总大小上限）；错误响应只含索引与原因，不回显非法正文。
 * 断链/复用/冲突 → 整批拒绝 AUDIT_CHAIN_BROKEN 或 AUDIT_PAYLOAD_INVALID。
 */
@Component
public class AuditChainValidator {

    /** 创世前哈希：64 个零（§2.6.1 链协议段）。 */
    public static final String GENESIS_HASH = "0".repeat(64);

    static final int MAX_PAYLOAD_BYTES = 8 * 1024;
    static final int MAX_METADATA_KEYS = 32;
    static final int MAX_METADATA_DEPTH = 4;
    static final int MAX_METADATA_TEXT = 256;
    static final Pattern ACTION_PATTERN = Pattern.compile("^[a-z][a-z0-9_.]{2,63}$");

    private final ObjectMapper strictMapper =
            JsonMapper.builder().enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION).build();

    /** 单条载荷的解析产物（白名单通过后的规整视图）。 */
    public record ValidatedEntry(
            long chainIndex, String prevHash, String entryHash, String action,
            String occurredAt, String payloadJson, JsonNode metadata) {}

    /** 整批校验：链衔接由批次内前驱推导（首条前驱由调用方按库内续接位置传入）。 */
    public List<ValidatedEntry> validateBatch(
            List<JsonNode> events, long expectedStartIndex, String expectedPrevHash) {
        if (events == null || events.isEmpty()) {
            throw payloadInvalid("空批次不允许上送");
        }
        List<ValidatedEntry> validated = new ArrayList<>(events.size());
        long chainIndex = expectedStartIndex;
        String prevHash = expectedPrevHash;
        for (int i = 0; i < events.size(); i++) {
            validated.add(validateOne(events.get(i), chainIndex, prevHash, i));
            prevHash = validated.get(i).entryHash();
            chainIndex++;
        }
        return validated;
    }

    private ValidatedEntry validateOne(
            JsonNode event, long chainIndex, String prevHash, int i) {
        // 传输字段：chain_index / prev_hash / entry_hash / payload_json（T04 批次格式）
        String indexField = event.path("chain_index").isNumber()
                ? event.path("chain_index").asString()
                : null;
        if (indexField == null || !indexField.equals(String.valueOf(chainIndex))) {
            throw broken(i, "chain_index 与续接位置不符（期望 " + chainIndex + "）");
        }
        JsonNode prevNode = event.path("prev_hash");
        String prev = prevNode.isTextual() ? prevNode.asString() : null;
        if (prev == null || !prev.equals(prevHash)) {
            throw broken(i, "prev_hash 与链位置不符");
        }
        String entryHash = requireHex64(event, "entry_hash", i);
        String payloadJson = event.path("payload_json").isTextual()
                ? event.path("payload_json").asString()
                : null;
        if (payloadJson == null || payloadJson.isBlank()) {
            throw payloadInvalid("payload_json 缺失（第 " + (i + 1) + " 条）");
        }
        byte[] payloadBytes = payloadJson.getBytes(StandardCharsets.UTF_8);
        if (payloadBytes.length > MAX_PAYLOAD_BYTES) {
            throw payloadInvalid("payload 超出大小上限（第 " + (i + 1) + " 条）");
        }
        // 字节协议验摘要：hex_decode(prev) || uint64_be(index) || UTF8(payload)
        byte[] prevBytes = HexFormat.of().parseHex(prevHash);
        byte[] indexBytes = new byte[] {
            (byte) (chainIndex >>> 56), (byte) (chainIndex >>> 48), (byte) (chainIndex >>> 40),
            (byte) (chainIndex >>> 32), (byte) (chainIndex >>> 24), (byte) (chainIndex >>> 16),
            (byte) (chainIndex >>> 8), (byte) chainIndex,
        };
        byte[] head = new byte[prevBytes.length + indexBytes.length];
        System.arraycopy(prevBytes, 0, head, 0, prevBytes.length);
        System.arraycopy(indexBytes, 0, head, prevBytes.length, indexBytes.length);
        MessageDigest digest = sha256();
        digest.update(head);
        digest.update(payloadBytes);
        String expected = HexFormat.of().formatHex(digest.digest());
        if (!entryHash.equals(expected)) {
            throw broken(i, "entry_hash 与字节协议重算不符");
        }
        // 标准 JSON 解析（重复键严格拒绝）+ 白名单结构校验
        JsonNode payload = parseStrict(payloadJson, i);
        String action = requireText(payload, "action", i);
        if (!ACTION_PATTERN.matcher(action).matches()) {
            throw payloadInvalid("action 命名不符合规范（第 " + (i + 1) + " 条）");
        }
        requireText(payload, "occurred_at", i);
        JsonNode metadata = payload.path("metadata");
        validateMetadata(metadata, i);
        return new ValidatedEntry(
                chainIndex, prevHash, entryHash, action,
                payload.path("occurred_at").asString(), payloadJson, metadata);
    }

    private JsonNode parseStrict(String payloadJson, int i) {
        try {
            return strictMapper.readTree(payloadJson);
        } catch (Exception e) {
            throw payloadInvalid("payload 不是合法 JSON 或含重复键（第 " + (i + 1) + " 条）");
        }
    }

    /** metadata 结构白名单：对象/数组/标量；键数、深度、文本长度上限；拒绝空对象缺字段。 */
    private void validateMetadata(JsonNode metadata, int i) {
        if (!metadata.isObject()) {
            throw payloadInvalid("metadata 必须是对象（第 " + (i + 1) + " 条）");
        }
        validateNode(metadata, 1, i);
    }

    private void validateNode(JsonNode node, int depth, int i) {
        if (node.isObject()) {
            if (node.size() > MAX_METADATA_KEYS) {
                throw payloadInvalid("metadata 键数超上限（第 " + (i + 1) + " 条）");
            }
            if (depth > MAX_METADATA_DEPTH) {
                throw payloadInvalid("metadata 嵌套深度超上限（第 " + (i + 1) + " 条）");
            }
            for (String key : node.propertyNames()) {
                if (key.length() > MAX_METADATA_TEXT) {
                    throw payloadInvalid("metadata 键名超长（第 " + (i + 1) + " 条）");
                }
                validateNode(node.path(key), depth + 1, i);
            }
        } else if (node.isArray()) {
            if (node.size() > MAX_METADATA_KEYS) {
                throw payloadInvalid("metadata 数组长度超上限（第 " + (i + 1) + " 条）");
            }
            for (JsonNode item : node) {
                validateNode(item, depth + 1, i);
            }
        } else if (node.isTextual()) {
            if (node.asString().length() > MAX_METADATA_TEXT) {
                throw payloadInvalid("metadata 文本字段超长（第 " + (i + 1) + " 条）");
            }
        } else if (!node.isNumber() && !node.isBoolean() && !node.isNull()) {
            throw payloadInvalid("metadata 含不允许的值类型（第 " + (i + 1) + " 条）");
        }
    }

    private static String requireText(JsonNode event, String field, int index) {
        JsonNode node = event.path(field);
        if (!node.isTextual() || node.asString().isBlank()) {
            throw payloadInvalid(field + " 缺失或非法（第 " + (index + 1) + " 条）");
        }
        return node.asString();
    }

    private static String requireHex64(JsonNode event, String field, int index) {
        String value = requireText(event, field, index);
        if (!value.matches("[0-9a-f]{64}")) {
            throw payloadInvalid(field + " 须为小写 hex64（第 " + (index + 1) + " 条）");
        }
        return value;
    }

    private static ApiException broken(int index, String reason) {
        return new ApiException(
                ApiError.AUDIT_CHAIN_BROKEN, HttpStatus.BAD_REQUEST,
                "端侧审计链校验失败（第 " + (index + 1) + " 条）：" + reason);
    }

    private static ApiException payloadInvalid(String reason) {
        return new ApiException(
                ApiError.AUDIT_PAYLOAD_INVALID, HttpStatus.BAD_REQUEST, reason);
    }

    static MessageDigest sha256() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (Exception e) {
            throw new IllegalStateException("SHA-256 不可用", e);
        }
    }
}
