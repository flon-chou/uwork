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

    @Test
    void embeddings入口白名单解码与上游编码保真() {
        var request = codec.decodeEmbeddings(
                "{\"model\":\"m\",\"input\":[\"a\",\"b\"],\"encoding_format\":\"base64\",\"dimensions\":8}".getBytes());
        JsonNode body = mapper.readTree(codec.encodeEmbeddingsUpstream(request, "upstream-a"));
        assertThat(body.path("model").asText()).isEqualTo("upstream-a");
        assertThat(body.path("input").isArray()).isTrue();
        assertThat(body.path("input").get(1).asText()).isEqualTo("b");
        assertThat(body.path("encoding_format").asText()).isEqualTo("base64");
        assertThat(body.path("dimensions").asInt()).isEqualTo(8);

        var plain = codec.decodeEmbeddings("{\"model\":\"m\",\"input\":\"hello\"}".getBytes());
        JsonNode plainBody = mapper.readTree(codec.encodeEmbeddingsUpstream(plain, "upstream-a"));
        assertThat(plainBody.path("input").asText()).isEqualTo("hello");
        assertThat(plainBody.has("encoding_format")).isFalse();
        assertThat(plainBody.has("dimensions")).isFalse();
    }

    @Test
    void embeddings入口拒绝白名单外字段与非法形状() {
        for (String body : new String[] {
            "{\"model\":\"m\",\"input\":\"x\",\"dimensions\":0}",
            "{\"model\":\"m\",\"input\":\"x\",\"dimensions\":1.5}",
            "{\"model\":\"m\",\"input\":\"x\",\"encoding_format\":\"hex\"}",
            "{\"model\":\"m\",\"input\":[]}",
            "{\"model\":\"m\",\"input\":\"\"}",
            "{\"model\":\"m\",\"input\":[\"a\",1]}",
            "{\"model\":\"m\"}",
            "{\"input\":\"x\"}",
            "{\"model\":\"m\",\"input\":\"x\",\"stream\":true}",
            "{\"model\":\"m\",\"input\":\"x\",\"user\":\"u\"}"
        }) {
            org.assertj.core.api.Assertions.assertThatThrownBy(() -> codec.decodeEmbeddings(body.getBytes()))
                    .as(body).isInstanceOf(IllegalArgumentException.class);
        }
    }
}
