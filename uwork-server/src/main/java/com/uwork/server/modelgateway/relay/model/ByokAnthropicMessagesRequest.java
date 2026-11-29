package com.uwork.server.modelgateway.relay.model;

import java.util.List;
import java.util.Map;

/** BYOK Anthropic 出口请求 DTO：白名单取自钉版 SDK 签名，并保留 temperature 与 top_p。 */
public record ByokAnthropicMessagesRequest(
        String model,
        List<Map<String, Object>> messages,
        Object system,
        Integer max_tokens,
        Boolean stream,
        Map<String, Object> thinking,
        Map<String, Object> output_config,
        List<Map<String, Object>> tools,
        Object tool_choice,
        List<String> stop_sequences,
        Map<String, Object> metadata,
        Double temperature,
        Double top_p) {}
