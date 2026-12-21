package com.uwork.server.modelgateway.relay.model;

import java.util.List;
import java.util.Map;

/**
 * 网关 Anthropic messages 请求 DTO（§6.9 2026-11-22 登记：Anthropic 出口字段面白名单
 * model/messages/system/max_tokens/stream/thinking/output_config/temperature/top_p；严格解码，
 * 白名单外顶层字段显式 400 拒绝，§6.5.3-③ 语义两口一致）。
 */
public record AnthropicMessagesRequest(
        String model,
        List<Map<String, Object>> messages,
        String system,
        Integer max_tokens,
        Boolean stream,
        Map<String, Object> thinking,
        Map<String, Object> output_config,
        Double temperature,
        Double top_p) {}
