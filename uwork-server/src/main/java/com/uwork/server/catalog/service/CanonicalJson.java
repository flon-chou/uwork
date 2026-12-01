package com.uwork.server.catalog.service;

import cn.hutool.crypto.digest.DigestUtil;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.StringJoiner;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.JsonNodeFactory;

/**
 * 规范化 JSON 序列化与哈希（§3.17「幂等与结果」）：对象键按字典序、数组保序、UTF-8、无空白；
 * SHA-256 由 Hutool DigestUtil 计算（通用加密操作优先 Hutool，禁自造轮子）。
 */
@Component
public final class CanonicalJson {

    private final ObjectMapper mapper;

    public CanonicalJson(ObjectMapper mapper) {
        this.mapper = mapper;
    }

    public String sha256(Object value) {
        JsonNode node = mapper.valueToTree(value);
        return DigestUtil.sha256Hex(writeCanonical(node).getBytes(StandardCharsets.UTF_8));
    }

    /** 对象键字典序、数组保序的紧凑序列化（无空白）。 */
    private String writeCanonical(JsonNode node) {
        if (node.isObject()) {
            List<String> names = new ArrayList<>(node.propertyNames());
            Collections.sort(names);
            StringJoiner joiner = new StringJoiner(",", "{", "}");
            for (String name : names) {
                joiner.add(JsonNodeFactory.instance.stringNode(name).toString()
                        + ":" + writeCanonical(node.get(name)));
            }
            return joiner.toString();
        }
        if (node.isArray()) {
            StringJoiner joiner = new StringJoiner(",", "[", "]");
            node.forEach(item -> joiner.add(writeCanonical(item)));
            return joiner.toString();
        }
        return node.toString();
    }
}
