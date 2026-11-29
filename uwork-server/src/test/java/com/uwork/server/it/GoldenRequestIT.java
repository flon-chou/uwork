package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;

import com.uwork.server.modelgateway.relay.model.GatewayChatRequest;
import com.uwork.server.modelgateway.adapter.service.GatewayCodec;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** PoC-1 金样本：六家预设已验证字段经入口白名单与上游编码后全部保留（替代逐渠道白名单的流程门）。 */
@Tag("it")
class GoldenRequestIT {

    @Test
    void 六家金样本请求字段全部保留() throws Exception {
        ObjectMapper mapper = new ObjectMapper();
        GatewayCodec codec = new GatewayCodec();
        List<String> providers = new ArrayList<>();
        try (InputStream in = getClass().getResourceAsStream("/poc1_golden_requests.json")) {
            JsonNode root = mapper.readTree(in);
            for (Map.Entry<String, JsonNode> entry : root.properties()) {
                providers.add(entry.getKey());
                GatewayChatRequest request = codec.decode(entry.getValue().toString().getBytes(StandardCharsets.UTF_8));
                byte[] encoded = codec.encodeUpstream(request, "upstream-" + entry.getKey());
                JsonNode body = mapper.readTree(encoded);
                for (Map.Entry<String, JsonNode> field : entry.getValue().properties()) {
                    if (!"model".equals(field.getKey())) {
                        assertThat(body.has(field.getKey())).as(entry.getKey() + "." + field.getKey()).isTrue();
                        assertThat(body.path(field.getKey())).as(entry.getKey() + "." + field.getKey()).isEqualTo(field.getValue());
                    }
                }
                assertThat(body.path("model").asText()).isEqualTo("upstream-" + entry.getKey());
            }
        }
        assertThat(providers).containsExactlyInAnyOrder("dashscope", "deepseek", "zhipu", "moonshot", "minimax", "openai");
    }
}
