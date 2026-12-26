package com.uwork.server.modelgateway.adapter.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

/** 统一决策出口入口白名单与上游编码（§6.5.8）：题型/题数/图片 Base64 限制与未知字段拒绝。 */
class DecisionGatewayCodecTest {

    private final ObjectMapper json = new ObjectMapper();
    private final GatewayCodec codec = new GatewayCodec();

    private static byte[] bytes(String text) {
        return text.getBytes(StandardCharsets.UTF_8);
    }

    private static String validBody(String model) {
        return """
                {"model":"%s",
                 "state":{"query":"q","candidates":{"c1":"片段"}},
                 "questions":{
                   "q1":{"type":"noul","instructions":"判断","criteria":{"true":"是","false":"否"}},
                   "q2":{"type":"choice","instructions":"选择","criteria":{"a":"描述","other":"其他"}},
                   "q3":{"type":"score","instructions":["分级"],"criteria":["低","中","高"]}
                 },
                 "image":{"data_base64":"aGVsbG8=","type":"image"}}
                """.formatted(model);
    }

    @Test
    @SuppressWarnings("unchecked")
    void decodesThreeQuestionTypesAndEncodesUpstreamReplacingModel() throws Exception {
        var request = codec.decodeDecision(bytes(validBody("dashscope/decision-model")));
        assertThat(request.model()).isEqualTo("dashscope/decision-model");
        assertThat(request.payload().path("state").path("query").asText()).isEqualTo("q");
        assertThat(request.payload().path("questions").path("q1").path("type").asText()).isEqualTo("noul");

        JsonNode upstream = json.readTree(codec.encodeDecisionUpstream(request, "decision-model"));
        assertThat(upstream.path("model").asText()).isEqualTo("decision-model");
        assertThat(upstream.path("state").path("candidates").path("c1").asText()).isEqualTo("片段");
        assertThat(upstream.path("questions").path("q2").path("criteria").path("a").asText()).isEqualTo("描述");
        assertThat(upstream.path("questions").path("q3").path("criteria").size()).isEqualTo(3);
        assertThat(upstream.path("image").path("data_base64").asText()).isEqualTo("aGVsbG8=");
    }

    @Test
    void rejectsUnknownTopLevelFieldsAndInvalidShapes() {
        for (String body : new String[] {
                "{\"model\":\"m\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"noul\"}},\"extra\":1}",
                "{\"model\":\"m\",\"questions\":{\"q1\":{\"type\":\"noul\"}}}",
                "{\"model\":\"m\",\"state\":123,\"questions\":{\"q1\":{\"type\":\"noul\"}}}",
                "{\"model\":\"\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"noul\"}}}",
                "{\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"noul\"}}}",
                "{\"model\":\"m\",\"state\":\"s\",\"questions\":{}}",
                "{\"model\":\"m\",\"state\":\"s\",\"questions\":[{\"type\":\"noul\"}]}",
                "{\"model\":\"m\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"predicate\"}}}",
                "{\"model\":\"m\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"choice\",\"criteria\":{}}}}",
                "{\"model\":\"m\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"score\",\"criteria\":[\"only\"]}}}",
                "{\"model\":\"m\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"noul\",\"criteria\":[]}}}",
                "{\"model\":\"m\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"noul\",\"unknown\":1}}}",
                "{\"model\":\"m\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"noul\",\"instructions\":42}}}",
                "not-json"}) {
            assertThatThrownBy(() -> codec.decodeDecision(bytes(body)))
                    .as(body)
                    .isInstanceOf(IllegalArgumentException.class);
        }
    }

    @Test
    void rejectsTooManyQuestionsAndOversizedCriteria() throws Exception {
        ObjectNode root = (ObjectNode) readTree("""
                {"model":"m","state":"s","questions":{}}
                """);
        ObjectNode questions = (ObjectNode) root.path("questions");
        for (int i = 0; i < 17; i++) {
            questions.putObject("q" + i).put("type", "noul");
        }
        assertThatThrownBy(() -> codec.decodeDecision(bytes(root.toString())))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("16");

        ObjectNode choice = (ObjectNode) readTree("""
                {"model":"m","state":"s","questions":{"q1":{"type":"choice","criteria":{}}}}
                """);
        ObjectNode criteria = (ObjectNode) choice.path("questions").path("q1").path("criteria");
        for (int i = 0; i < 256; i++) {
            criteria.put("c" + i, "d");
        }
        assertThatThrownBy(() -> codec.decodeDecision(bytes(choice.toString())))
                .isInstanceOf(IllegalArgumentException.class);

        ObjectNode score = (ObjectNode) readTree("""
                {"model":"m","state":"s","questions":{"q1":{"type":"score","criteria":[]}}}
                """);
        ArrayNode levels = (ArrayNode) score.path("questions").path("q1").path("criteria");
        for (int i = 0; i < 256; i++) {
            levels.add("l" + i);
        }
        assertThatThrownBy(() -> codec.decodeDecision(bytes(score.toString())))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void imagesAcceptOfficialBase64AndDataUrlAndAssetsMapOnly() throws Exception {
        var dataUrl = codec.decodeDecision(bytes(
                "{\"model\":\"m\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"noul\"}},"
                        + "\"image\":{\"url\":\"data:image/png;base64,aGVsbG8=\",\"type\":\"image\"}}"));
        assertThat(dataUrl.payload().path("image").path("url").asText()).startsWith("data:image/");

        var images = codec.decodeDecision(bytes(
                "{\"model\":\"m\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"noul\"}},"
                        + "\"images\":[{\"url\":\"data:image/png;base64,aGVsbG8=\"},"
                        + "{\"data_base64\":\"aGVsbG8=\",\"type\":\"image\"}]}"));
        assertThat(images.payload().path("images").size()).isEqualTo(2);

        var assets = codec.decodeDecision(bytes(
                "{\"model\":\"m\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"noul\"}},"
                        + "\"assets\":{\"order\":{\"type\":\"image\",\"data_base64\":\"aGVsbG8=\"}}}"));
        assertThat(assets.payload().path("assets").path("order").path("type").asText())
                .isEqualTo("image");

        for (String body : new String[] {
                "{\"model\":\"m\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"noul\"}},"
                        + "\"image\":\"https://evil.invalid/x.png\"}",
                "{\"model\":\"m\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"noul\"}},"
                        + "\"image\":\"data:image/png;base64,aGVsbG8=\"}",
                "{\"model\":\"m\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"noul\"}},"
                        + "\"image\":{\"url\":\"https://evil.invalid/x.png\"}}",
                "{\"model\":\"m\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"noul\"}},"
                        + "\"image\":{\"url\":\"http://evil.invalid/x.png\"}}",
                "{\"model\":\"m\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"noul\"}},"
                        + "\"image\":{\"data\":\"data:image/png;base64,aGVsbG8=\"}}",
                "{\"model\":\"m\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"noul\"}},"
                        + "\"image\":{\"data_base64\":\"http://evil.invalid/x.png\"}}",
                "{\"model\":\"m\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"noul\"}},"
                        + "\"image\":{\"data_base64\":\"data:image/png;base64,aGVsbG8=\"}}",
                "{\"model\":\"m\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"noul\"}},"
                        + "\"image\":{\"data_base64\":\"aGVsbG8=\",\"url\":\"data:image/png;base64,aGVsbG8=\"}}",
                "{\"model\":\"m\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"noul\"}},"
                        + "\"image\":{\"data_base64\":\"aGVsbG8=\",\"type\":\"photo\"}}",
                "{\"model\":\"m\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"noul\"}},"
                        + "\"image\":{},\"images\":[]}",
                "{\"model\":\"m\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"noul\"}},"
                        + "\"images\":[\"data:image/png;base64,aGVsbG8=\"]}",
                "{\"model\":\"m\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"noul\"}},"
                        + "\"images\":[{\"data_base64\":\"aGVsbG8=\"},{\"data_base64\":\"aGVsbG8=\"},"
                        + "{\"data_base64\":\"aGVsbG8=\"},{\"data_base64\":\"aGVsbG8=\"},"
                        + "{\"data_base64\":\"aGVsbG8=\"}]}",
                "{\"model\":\"m\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"noul\"}},"
                        + "\"assets\":[{\"type\":\"image\",\"data_base64\":\"aGVsbG8=\"}]}",
                "{\"model\":\"m\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"noul\"}},"
                        + "\"assets\":{\"order\":{\"data_base64\":\"aGVsbG8=\"}}}",
                "{\"model\":\"m\",\"state\":\"s\",\"questions\":{\"q1\":{\"type\":\"noul\"}},"
                        + "\"image\":{\"data_base64\":\"aGVsbG8=\"},"
                        + "\"images\":[{\"data_base64\":\"aGVsbG8=\"}]}",
        }) {
            assertThatThrownBy(() -> codec.decodeDecision(bytes(body)))
                    .as(body)
                    .isInstanceOf(IllegalArgumentException.class);
        }
    }

    @Test
    void rejectsRequestLargerThanEightMiB() {
        String padding = "x".repeat(8 * 1024 * 1024);
        String body = "{\"model\":\"m\",\"state\":\"" + padding
                + "\",\"questions\":{\"q1\":{\"type\":\"noul\"}}}";
        assertThatThrownBy(() -> codec.decodeDecision(bytes(body)))
                .isInstanceOf(IllegalArgumentException.class);
    }

    private JsonNode readTree(String text) throws Exception {
        return json.readTree(text);
    }
}
