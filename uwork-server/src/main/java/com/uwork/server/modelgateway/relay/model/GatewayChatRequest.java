package com.uwork.server.modelgateway.relay.model;

import java.util.List;
import java.util.Map;

/**
 * 网关聊天请求 DTO（P-2：Jackson record 白名单，思考参数族全声明——§6.5.2 借鉴清单＋§9.9 参数面；
 * 反序列化严格模式，白名单外顶层字段显式 400 拒绝，§6.5.3-③）。
 * 思考三态：enable_thinking 等 null＝未配置（2.0.12 语义，请求体不含该字段，§9.10-①）。
 */
public record GatewayChatRequest(
        String model,
        List<Map<String, Object>> messages,
        Boolean stream,
        Map<String, Object> stream_options,
        Double temperature,
        Double top_p,
        Integer max_tokens,
        List<String> stop,
        Double presence_penalty,
        Double frequency_penalty,
        String user,
        Integer n,
        Long seed,
        Map<String, Object> response_format,
        List<Map<String, Object>> tools,
        Object tool_choice,
        Boolean logprobs,
        Integer top_logprobs,
        // ===== 思考参数族（§6.5.2/§9.9）=====
        String reasoning_effort,
        Boolean enable_thinking,
        Boolean thinking_enable,
        Map<String, Object> thinking,
        Integer thinking_budget,
        Integer thinking_token_budget,
        Boolean thinking_display,
        Boolean bidirectional,
        Boolean think,
        Map<String, Object> reasoning) {}
