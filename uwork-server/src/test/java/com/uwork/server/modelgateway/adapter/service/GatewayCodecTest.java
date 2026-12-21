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

    @Test
    void acceptsMaxEffortAndDoesNotSendUnconfiguredThinkingFields() throws Exception {
        GatewayChatRequest request = codec.decode(
                "{\"model\":\"model-a\",\"messages\":[],\"reasoning_effort\":\"max\"}".getBytes());
        JsonNode body = mapper.readTree(codec.encodeUpstream(request, "upstream-a"));
        assertThat(body.path("reasoning_effort").asText()).isEqualTo("max");
        assertThat(body.has("thinking_budget")).isFalse();
        assertThat(body.has("thinking_enable")).isFalse();

        GatewayChatRequest plain = codec.decode("{\"model\":\"model-a\",\"messages\":[]}".getBytes());
        JsonNode plainBody = mapper.readTree(codec.encodeUpstream(plain, "upstream-a"));
        assertThat(plainBody.has("reasoning_effort")).isFalse();
        assertThat(plainBody.has("thinking_enable")).isFalse();
        assertThat(plainBody.has("thinking_budget")).isFalse();
    }

    @Test
    void anthropicEntryWhitelistsAndForwardsOutputConfigEffort() throws Exception {
        var request = codec.decodeAnthropic(
                "{\"model\":\"m\",\"messages\":[],\"max_tokens\":1024,\"output_config\":{\"effort\":\"max\"}}".getBytes());
        JsonNode body = mapper.readTree(codec.encodeAnthropicUpstream(request, "upstream-a"));
        assertThat(body.path("output_config").path("effort").asText()).isEqualTo("max");
        assertThat(body.has("reasoning_effort")).isFalse();

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> codec.decodeAnthropic(
                        "{\"model\":\"m\",\"messages\":[],\"reasoning_effort\":\"max\"}".getBytes()))
                .isInstanceOf(IllegalArgumentException.class);

        var noEffort = codec.decodeAnthropic("{\"model\":\"m\",\"messages\":[],\"max_tokens\":1024}".getBytes());
        JsonNode plain = mapper.readTree(codec.encodeAnthropicUpstream(noEffort, "upstream-a"));
        assertThat(plain.has("output_config")).isFalse();
    }
}
