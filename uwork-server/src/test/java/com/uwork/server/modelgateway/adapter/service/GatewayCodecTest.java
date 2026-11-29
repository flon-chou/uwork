package adapter.service;

import com.uwork.server.modelgateway.adapter.service.GatewayCodec;
import com.uwork.server.modelgateway.relay.model.GatewayChatRequest;
import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 入口 DTO 与上游白名单必须保真支持模型元数据使用的思考字段。 */
class GatewayCodecTest {

    private final GatewayCodec codec = new GatewayCodec();
    private final ObjectMapper mapper = new ObjectMapper();

    @Test
    void acceptsAndForwardsThinkingEnable() throws Exception {
        GatewayChatRequest request = codec.decode(
                "{\"model\":\"model-a\",\"messages\":[],\"thinking_enable\":true}".getBytes());

        byte[] encoded = codec.encodeUpstream(request, "upstream-a");
        JsonNode body = mapper.readTree(encoded);

        assertThat(mapper.valueToTree(request).path("thinking_enable").asBoolean()).isTrue();
        assertThat(body.path("thinking_enable").asBoolean()).isTrue();
        assertThat(body.path("model").asText()).isEqualTo("upstream-a");
    }
}
