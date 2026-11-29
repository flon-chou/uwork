package adapter.service;

import com.uwork.server.modelgateway.adapter.service.ByokGatewayCodec;
import com.uwork.server.modelgateway.relay.model.ByokAnthropicMessagesRequest;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;

class ByokGatewayCodecTest {

    private final ByokGatewayCodec codec = new ByokGatewayCodec();

    @Test
    void 白名单外字段显式拒绝() {
        assertThatThrownBy(() -> codec.decode(
                "{\"model\":\"claude-x\",\"max_tokens\":10,\"messages\":[],\"top_k\":5}"
                        .getBytes(StandardCharsets.UTF_8)))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("top_k");
    }

    @Test
    void 白名单内字段原样透传并替换模型名() {
        ByokAnthropicMessagesRequest request = codec.decode(
                ("{\"model\":\"claude-x\",\"max_tokens\":10,\"stream\":true,\"system\":\"s\","
                        + "\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}],"
                        + "\"thinking\":{\"type\":\"enabled\",\"budget_tokens\":2048},"
                        + "\"output_config\":{\"effort\":\"high\"},\"tools\":[{\"name\":\"t\"}],"
                        + "\"tool_choice\":{\"type\":\"auto\"},\"stop_sequences\":[\"END\"],"
                        + "\"metadata\":{\"user_id\":\"u\"}}").getBytes(StandardCharsets.UTF_8));
        byte[] body = codec.encodeUpstream(request, "claude-y");
        assertThat(new String(body, StandardCharsets.UTF_8))
                .contains("\"model\":\"claude-y\"").contains("\"output_config\"").contains("\"tools\"")
                .contains("\"stop_sequences\"");
    }
}
