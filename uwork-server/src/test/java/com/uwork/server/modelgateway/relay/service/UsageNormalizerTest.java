package relay.service;

import com.uwork.server.modelgateway.relay.controller.GatewayController;
import com.uwork.server.modelgateway.relay.model.NormalizedUsage;
import com.uwork.server.modelgateway.relay.service.UsageNormalizer;
import static org.assertj.core.api.Assertions.assertThat;

import com.uwork.server.commerce.billing.service.PricingSnapshot;
import com.uwork.server.commerce.pricing.dto.DimensionPrices;
import java.io.InputStream;
import java.math.BigDecimal;
import java.time.Instant;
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
        // 四维平台单价均为 1000 积分/百万 token：原价 1 × 兑换比例 1000 × 系数 1 = 1000（显式测试输入）
        com.uwork.server.commerce.pricing.model.ProviderPriceVersionDO provider =
                new com.uwork.server.commerce.pricing.model.ProviderPriceVersionDO(
                        "pp-1", "deepseek-chat", 1, "USD", "每百万tokens",
                        com.uwork.server.commerce.pricing.model.PriceDimensionState.PRICED, BigDecimal.ONE,
                        com.uwork.server.commerce.pricing.model.PriceDimensionState.PRICED, BigDecimal.ONE,
                        com.uwork.server.commerce.pricing.model.PriceDimensionState.PRICED, BigDecimal.ONE,
                        com.uwork.server.commerce.pricing.model.PriceDimensionState.PRICED, BigDecimal.ONE,
                        null);
        PricingSnapshot.ModelPriceSet price = new PricingSnapshot.ModelPriceSet(
                "deepseek-chat", 1, BigDecimal.ONE, new BigDecimal("1000"),
                new DimensionPrices(BigDecimal.valueOf(1000), BigDecimal.valueOf(1000),
                        BigDecimal.valueOf(1000), BigDecimal.valueOf(1000)),
                null, BigDecimal.ZERO, provider, List.of(), List.of(), null);
        assertThat(normalizer.normalize("{\"tokens_in\":1}").measured()).isFalse();
        assertThat(normalizer.normalize((String) null).precision()).isEqualTo(NormalizedUsage.Precision.UNKNOWN);
        // 输入可识别才算实测：未实测的归一结果不进入在途计价
        assertThat(GatewayController.measuredObservedCredits(
                normalizer.normalize("{\"usage\":{\"tokens_in\":1}}"), price)).isEqualByComparingTo(BigDecimal.ZERO);
        // OpenAI 形态 prompt_tokens 含缓存读：输入先扣减缓存读，(120−96+45+96)×1000/1000000＝0.165
        NormalizedUsage measured = normalizer.normalize(
                "{\"prompt_tokens\":120,\"completion_tokens\":45,\"prompt_tokens_details\":{\"cached_tokens\":96}}");
        assertThat(GatewayController.measuredObservedCredits(measured, price)).isEqualByComparingTo("0.165");
        // Anthropic 形态 input_tokens 不含缓存：输出维度缺省按 0 计，100×1000/1000000＝0.1
        NormalizedUsage inputOnly = normalizer.normalize("{\"input_tokens\":100,\"output_tokens\":null}");
        assertThat(inputOnly.measured()).isTrue();
        assertThat(GatewayController.measuredObservedCredits(inputOnly, price)).isEqualByComparingTo("0.1");
    }

    @Test
    void anthropic缓存口径在途观测与结算一致且思考模式输出价生效() {
        com.uwork.server.commerce.pricing.model.ProviderPriceVersionDO provider =
                new com.uwork.server.commerce.pricing.model.ProviderPriceVersionDO(
                        "pp-ant", "deepseek-chat", 1, "USD", "每百万tokens",
                        com.uwork.server.commerce.pricing.model.PriceDimensionState.PRICED, new BigDecimal("1.7"),
                        com.uwork.server.commerce.pricing.model.PriceDimensionState.PRICED, new BigDecimal("0.17"),
                        com.uwork.server.commerce.pricing.model.PriceDimensionState.PRICED, new BigDecimal("2.0"),
                        com.uwork.server.commerce.pricing.model.PriceDimensionState.PRICED, new BigDecimal("5.1"),
                        new BigDecimal("10"));
        DimensionPrices platform = new DimensionPrices(
                new BigDecimal("1700"), new BigDecimal("5100"), new BigDecimal("170"), new BigDecimal("2000"));
        PricingSnapshot.ModelPriceSet price = new PricingSnapshot.ModelPriceSet(
                "deepseek-chat", 1, BigDecimal.ONE, new BigDecimal("1000"), platform, new BigDecimal("10000"),
                BigDecimal.ZERO, provider, List.of(), List.of(), null);
        NormalizedUsage plain = new NormalizedUsage(25L, 15L, 4L, 2L, null,
                NormalizedUsage.Precision.MEASURED, "anthropic");
        NormalizedUsage thinking = new NormalizedUsage(25L, 15L, 4L, 2L, 1L,
                NormalizedUsage.Precision.MEASURED, "anthropic");
        // 观测侧（Anthropic 源形态：input 不含缓存读/写）：25×1700/1e6 + 15×5100/1e6 + 4×170/1e6 + 2×2000/1e6
        assertThat(GatewayController.measuredObservedCredits(plain, price)).isEqualByComparingTo("0.12368");
        // 思考模式输出价：输出 15×10000/1e6 → 0.0425 + 0.15 + 0.00068 + 0.004 = 0.19718
        assertThat(GatewayController.measuredObservedCredits(thinking, price)).isEqualByComparingTo("0.19718");
        // 结算侧同一缓存口径（cacheInPrompt=false）与阶梯输入长度（input+cacheRead+cacheWrite）结果一致
        long length = com.uwork.server.commerce.pricing.service.PricingCalculator.requestInputLength(
                new com.uwork.server.commerce.pricing.dto.TokenUsage(25L, 15L, 4L, 2L), false);
        assertThat(length).isEqualTo(31L);
        DimensionPrices settled = price.resolvePrices(Instant.parse("2026-11-20T04:00:00Z"), length, false);
        com.uwork.server.commerce.pricing.dto.TokenUsage usage =
                new com.uwork.server.commerce.pricing.dto.TokenUsage(25L, 15L, 4L, 2L);
        assertThat(com.uwork.server.commerce.pricing.service.PricingCalculator.rawCredits(
                usage, settled, List.of(), false)).isEqualByComparingTo("0.12368");
        DimensionPrices settledThinking = price.resolvePrices(Instant.parse("2026-11-20T04:00:00Z"), length, true);
        assertThat(com.uwork.server.commerce.pricing.service.PricingCalculator.rawCredits(
                usage, settledThinking, List.of(), false)).isEqualByComparingTo("0.19718");
    }

    @Test
    void 嵌入用量只取输入并明确记零() {
        NormalizedUsage prompt = normalizer.normalizeEmbedding(
                "{\"object\":\"list\",\"usage\":{\"prompt_tokens\":12,\"total_tokens\":12}}");
        assertThat(prompt.measured()).isTrue();
        assertThat(prompt.input()).isEqualTo(12L);
        assertThat(prompt.output()).isZero();
        assertThat(prompt.cacheRead()).isZero();
        assertThat(prompt.cacheWrite()).isZero();
        assertThat(prompt.reasoning()).isZero();
        NormalizedUsage total = normalizer.normalizeEmbedding("{\"total_tokens\":7}");
        assertThat(total.input()).isEqualTo(7L);
        assertThat(normalizer.normalizeEmbedding("{\"model\":\"m\"}").measured()).isFalse();
        assertThat(normalizer.normalizeEmbedding("{not-json").measured()).isFalse();
        assertThat(normalizer.normalizeEmbedding((String) null).measured()).isFalse();
    }

    @Test
    void 重排用量只取输入并明确记零_prompt优先否则total() {
        NormalizedUsage prompt = normalizer.normalizeRerank(
                "{\"output\":{\"results\":[]},\"usage\":{\"prompt_tokens\":12,\"total_tokens\":99}}");
        assertThat(prompt.measured()).isTrue();
        assertThat(prompt.input()).isEqualTo(12L);
        assertThat(prompt.output()).isZero();
        assertThat(prompt.cacheRead()).isZero();
        assertThat(prompt.cacheWrite()).isZero();
        assertThat(prompt.reasoning()).isZero();
        assertThat(prompt.sourceForm()).isEqualTo("rerank");
        NormalizedUsage total = normalizer.normalizeRerank("{\"usage\":{\"total_tokens\":7}}");
        assertThat(total.input()).isEqualTo(7L);
        assertThat(normalizer.normalizeRerank("{\"results\":[]}").measured()).isFalse();
        assertThat(normalizer.normalizeRerank("{not-json").measured()).isFalse();
        assertThat(normalizer.normalizeRerank((String) null).measured()).isFalse();
    }

    @Test
    void 决策用量认input_tokens并明确记零_缺失usage记unknown() {
        NormalizedUsage decision = normalizer.normalizeDecision(
                "{\"answers\":{},\"usage\":{\"input_tokens\":125}}");
        assertThat(decision.measured()).isTrue();
        assertThat(decision.input()).isEqualTo(125L);
        assertThat(decision.output()).isZero();
        assertThat(decision.cacheRead()).isZero();
        assertThat(decision.cacheWrite()).isZero();
        assertThat(decision.reasoning()).isZero();
        assertThat(decision.sourceForm()).isEqualTo("decision");
        assertThat(normalizer.normalizeDecision("{\"usage\":{\"input_tokens\":3,\"prompt_tokens\":9}}")
                .input()).isEqualTo(3L);
        assertThat(normalizer.normalizeDecision("{\"usage\":{\"prompt_tokens\":9}}").input()).isEqualTo(9L);
        assertThat(normalizer.normalizeDecision("{\"usage\":{\"total_tokens\":7}}").input()).isEqualTo(7L);
        assertThat(normalizer.normalizeDecision("{\"answers\":{}}").measured()).isFalse();
        assertThat(normalizer.normalizeDecision("{\"usage\":null}").measured()).isFalse();
        assertThat(normalizer.normalizeDecision("{not-json").measured()).isFalse();
        assertThat(normalizer.normalizeDecision((String) null).measured()).isFalse();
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
                "anthropic-non-stream", "dashscope-explicit-cache", "dashscope-cache-ttl-sum",
                "anthropic-cache-breakdown", "unknown-form");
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
