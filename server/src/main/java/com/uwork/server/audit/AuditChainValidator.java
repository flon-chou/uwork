package com.uwork.server.audit;

import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.HexFormat;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;

/**
 * 端侧审计哈希链校验（US-PLT-01 GWT④；§2.6.1 端侧上送关联段）。
 * 摘要公式（值级实现口径，端侧内核阶段 5 按同公式上送）：
 * {@code entry_hash = SHA-256(prev_hash + '\u001f' + action + '\u001f' + occurred_at + '\u001f' + canonical_json(metadata))}
 * 首条 prev_hash 为空（请求中可省略）；canonical_json＝键递归排序、无空格紧凑序列化。
 * 断链（首条 prev_hash 非空、相邻 prev_hash≠前条 entry_hash、entry_hash 与重算不符或格式非法）
 * → 整批拒绝 AUDIT_CHAIN_BROKEN。
 */
@Component
public class AuditChainValidator {

    private static final String SEPARATOR = "\u001f";

    public void validate(List<JsonNode> events) {
        if (events == null || events.isEmpty()) {
            throw new ApiException(ApiError.AUDIT_CHAIN_BROKEN, HttpStatus.BAD_REQUEST, "空批次不允许上送");
        }
        String prevHash = "";
        for (int i = 0; i < events.size(); i++) {
            JsonNode event = events.get(i);
            String action = requireText(event, "action", i);
            String occurredAt = requireText(event, "occurred_at", i);
            String entryHash = requireHex64(event, "entry_hash", i);
            String prev = event.path("prev_hash").isTextual() ? event.path("prev_hash").asString() : "";
            if (!prev.equals(prevHash)) {
                throw broken(i, "prev_hash 与前条 entry_hash 不衔接");
            }
            String expected = sha256Hex(
                    prevHash + SEPARATOR + action + SEPARATOR + occurredAt + SEPARATOR
                            + canonical(event.path("metadata")));
            if (!entryHash.equals(expected)) {
                throw broken(i, "entry_hash 与摘要重算不符");
            }
            prevHash = entryHash;
        }
    }

    private static String requireText(JsonNode event, String field, int index) {
        JsonNode node = event.path(field);
        if (!node.isTextual() || node.asString().isBlank()) {
            throw broken(index, field + " 缺失或非法");
        }
        return node.asString();
    }

    private static String requireHex64(JsonNode event, String field, int index) {
        String value = requireText(event, field, index);
        if (!value.matches("[0-9a-f]{64}")) {
            throw broken(index, field + " 须为小写 hex64");
        }
        return value;
    }

    private static ApiException broken(int index, String reason) {
        return new ApiException(
                ApiError.AUDIT_CHAIN_BROKEN, HttpStatus.BAD_REQUEST,
                "端侧审计链校验失败（第 " + (index + 1) + " 条）：" + reason);
    }

    static String sha256Hex(String input) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            return HexFormat.of().formatHex(digest.digest(input.getBytes(StandardCharsets.UTF_8)));
        } catch (Exception e) {
            throw new IllegalStateException("SHA-256 不可用", e);
        }
    }

    /** 键递归排序的紧凑 JSON 序列化（哈希口径的规范化形态）。 */
    static String canonical(JsonNode node) {
        StringBuilder sb = new StringBuilder();
        writeCanonical(node, sb);
        return sb.toString();
    }

    private static void writeCanonical(JsonNode node, StringBuilder sb) {
        if (node.isObject()) {
            sb.append('{');
            List<String> keys = new ArrayList<>(node.propertyNames());
            Collections.sort(keys);
            for (int i = 0; i < keys.size(); i++) {
                if (i > 0) {
                    sb.append(',');
                }
                sb.append('"').append(keys.get(i)).append("\":");
                writeCanonical(node.path(keys.get(i)), sb);
            }
            sb.append('}');
        } else if (node.isArray()) {
            sb.append('[');
            for (int i = 0; i < node.size(); i++) {
                if (i > 0) {
                    sb.append(',');
                }
                writeCanonical(node.get(i), sb);
            }
            sb.append(']');
        } else {
            sb.append(node.toString());
        }
    }
}
