package com.uwork.server.modelgateway.adapter.service;

import com.uwork.server.modelgateway.relay.model.ByokAnthropicMessagesRequest;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.stereotype.Component;
import tools.jackson.databind.DatabindException;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;

/** BYOK Anthropic 编解码：严格解码白名单，上游编码透传并替换模型名。 */
@Component
public class ByokGatewayCodec {

    private final ObjectMapper strict = JsonMapper.builder()
            .configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, true)
            .build();
    private final ObjectMapper lenient = JsonMapper.builder().build();

    public ByokAnthropicMessagesRequest decode(byte[] rawBody) {
        try {
            return strict.readValue(rawBody, ByokAnthropicMessagesRequest.class);
        } catch (DatabindException e) {
            throw new IllegalArgumentException("请求含未登记字段或类型非法：" + e.getMessage());
        } catch (Exception e) {
            throw new IllegalArgumentException("请求体不是合法 JSON：" + e.getMessage());
        }
    }

    public byte[] encodeUpstream(ByokAnthropicMessagesRequest request, String upstreamModelId) {
        Map<String, Object> out = new LinkedHashMap<>();
        if (request.messages() != null) out.put("messages", request.messages());
        if (request.system() != null) out.put("system", request.system());
        if (request.max_tokens() != null) out.put("max_tokens", request.max_tokens());
        if (request.stream() != null) out.put("stream", request.stream());
        if (request.thinking() != null) out.put("thinking", request.thinking());
        if (request.output_config() != null) out.put("output_config", request.output_config());
        if (request.tools() != null) out.put("tools", request.tools());
        if (request.tool_choice() != null) out.put("tool_choice", request.tool_choice());
        if (request.stop_sequences() != null) out.put("stop_sequences", request.stop_sequences());
        if (request.metadata() != null) out.put("metadata", request.metadata());
        if (request.temperature() != null) out.put("temperature", request.temperature());
        if (request.top_p() != null) out.put("top_p", request.top_p());
        out.put("model", upstreamModelId);
        return lenient.writeValueAsBytes(out);
    }
}
