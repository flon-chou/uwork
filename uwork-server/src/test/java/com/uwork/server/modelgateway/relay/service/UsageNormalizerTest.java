package relay.service;

import com.uwork.server.modelgateway.relay.controller.GatewayController;
import com.uwork.server.modelgateway.relay.model.NormalizedUsage;
import com.uwork.server.modelgateway.relay.service.UsageNormalizer;
import static org.assertj.core.api.Assertions.assertThat;

import com.uwork.server.commerce.billing.service.PricingSnapshot;
import com.uwork.server.commerce.pricing.dto.DimensionPrices;
import java.io.InputStream;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 用量字段面金样本（软件设计 §5.4.2 登记）：新增字段形态必须补向量，否则哨兵失败。 */
class UsageNormalizerTest {

    private final ObjectMapper mapper = new ObjectMapper();
    private final UsageNormalizer normalizer = new UsageNormalizer();

    @Test
    void 金样本向量全部按登记字段面归一() throws Exception {
        for (JsonNode vector : vectors()) {
            String name = vector.path("name").asText();
            String json = vector.has("frame") ? vector.path("frame").toString() : vector.path("usage").toString();
            NormalizedUsage usage = normalizer.normalize(json);
            JsonNode expect = vector.path("expect");
            assertThat(usage.input()).as(name + " input").isEqualTo(longOrNull(expect, "input"));
            assertThat(usage.output()).as(name + " output").isEqualTo(longOrNull(expect, "output"));
            assertThat(usage.cacheRead()).as(name + " cacheRead").isEqualTo(longOrNull(expect, "cacheRead"));
            assertThat(usage.cacheWrite()).as(name + " cacheWrite").isEqualTo(longOrNull(expect, "cacheWrite"));
            assertThat(usage.reasoning()).as(name + " reasoning").isEqualTo(longOrNull(expect, "reasoning"));
            assertThat(usage.precision().name()).as(name + " precision").isEqualTo(expect.path("precision").asText());
            assertThat(usage.sourceForm()).as(name + " sourceForm").isEqualTo(expect.path("sourceForm").asText());
        }
    }

    @Test
    void 识别不了的形态记unknown不扣费_实测按四维计价() {
        // 四维单价均为 1 积分/千 token
        PricingSnapshot.ModelPriceSet price = new PricingSnapshot.ModelPriceSet(
                "deepseek-chat", 1, false,
                new DimensionPrices(BigDecimal.ONE, BigDecimal.ONE, BigDecimal.ONE, BigDecimal.ONE),
                BigDecimal.ZERO, null);
        assertThat(normalizer.normalize("{\"tokens_in\":1}").measured()).isFalse();
        assertThat(normalizer.normalize((String) null).precision()).isEqualTo(NormalizedUsage.Precision.UNKNOWN);
        // 输入可识别才算实测：未实测的归一结果不进入在途计价
        assertThat(GatewayController.measuredObservedCredits(
                normalizer.normalize("{\"usage\":{\"tokens_in\":1}}"), price)).isEqualByComparingTo(BigDecimal.ZERO);
        // (120+45+96)/1000×1＝0.261：归一点只识别字段，计价在观测侧按四维单价完成
        NormalizedUsage measured = normalizer.normalize(
                "{\"prompt_tokens\":120,\"completion_tokens\":45,\"prompt_tokens_details\":{\"cached_tokens\":96}}");
        assertThat(GatewayController.measuredObservedCredits(measured, price)).isEqualByComparingTo("0.261");
        // Anthropic 流在 message_delta 前只有输入事实：输出维度缺省按 0 计，不抛错
        NormalizedUsage inputOnly = normalizer.normalize("{\"input_tokens\":100,\"output_tokens\":null}");
        assertThat(inputOnly.measured()).isTrue();
        assertThat(GatewayController.measuredObservedCredits(inputOnly, price)).isEqualByComparingTo("0.1");
    }

    @Test
    void 转回OpenAI形态只保留已知键() {
        String json = UsageNormalizer.toOpenAiJson(new NormalizedUsage(3L, 1L, 2L, null, null,
                NormalizedUsage.Precision.MEASURED, "openai"));
        assertThat(json).contains("\"prompt_tokens\":3").contains("\"completion_tokens\":1")
                .contains("\"cached_tokens\":2").doesNotContain("cache_write_tokens");
    }

    @Test
    void 哨兵_向量文件至少覆盖五种形态() throws Exception {
        List<String> names = new ArrayList<>();
        for (JsonNode vector : vectors()) {
            names.add(vector.path("name").asText());
        }
        assertThat(names).contains("openai-standard", "deepseek-cache-hit", "moonshot-cached-creation",
                "anthropic-non-stream", "unknown-form");
    }

    private static Long longOrNull(JsonNode node, String field) {
        return node.path(field).isNumber() ? node.path(field).asLong() : null;
    }

    private List<JsonNode> vectors() throws Exception {
        try (InputStream in = getClass().getResourceAsStream("/usage_golden_vectors.json")) {
            List<JsonNode> out = new ArrayList<>();
            for (JsonNode v : mapper.readTree(in).path("vectors")) {
                out.add(v);
            }
            return out;
        }
    }
}
