package relay.service;

import com.uwork.server.modelgateway.relay.model.NormalizedUsage;
import com.uwork.server.modelgateway.relay.service.AnthropicUsageAccumulator;
import com.uwork.server.modelgateway.relay.service.UsageNormalizer;
import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/**
 * Anthropic 用量分帧累积（软件设计 §4「Anthropic 流式」）：message_start 吸收输入与缓存读写，
 * message_delta 归并输出；累计结果经归一点与计价侧消费，不在此处做字段解析以外的任何判定。
 */
class AnthropicUsageAccumulatorTest {

    private static final String MESSAGE_START = "{\"type\":\"message_start\",\"message\":{\"usage\":"
            + "{\"input_tokens\":100,\"output_tokens\":1,\"cache_read_input_tokens\":60,"
            + "\"cache_creation_input_tokens\":25}}}";
    private static final String CONTENT_BLOCK = "{\"type\":\"content_block_start\",\"index\":0,"
            + "\"content_block\":{\"type\":\"text\",\"text\":\"\"}}";
    private static final String MESSAGE_DELTA = "{\"type\":\"message_delta\",\"delta\":{},"
            + "\"usage\":{\"output_tokens\":30}}";

    @Test
    void 流式_首帧只有输入事实时已可实测观测() {
        AnthropicUsageAccumulator usage = new AnthropicUsageAccumulator();
        assertThat(usage.current()).isNull(); // 尚无任何用量事实＝unknown，不当 0

        usage.onDataFrame(MESSAGE_START);
        NormalizedUsage partial = usage.current();
        assertThat(partial.measured()).isTrue();
        assertThat(partial.input()).isEqualTo(100);
        assertThat(partial.output()).isEqualTo(1);
        assertThat(partial.cacheRead()).isEqualTo(60);
        assertThat(partial.cacheWrite()).isEqualTo(25);
    }

    @Test
    void 流式_message_delta归并输出并转回OpenAI形态() {
        AnthropicUsageAccumulator usage = new AnthropicUsageAccumulator();
        usage.onDataFrame(MESSAGE_START);
        usage.onDataFrame(CONTENT_BLOCK); // 非用量帧忽略
        usage.onDataFrame("{\"type\":\"content_block_delta\",\"delta\":{\"text\":\"hi\"}}");
        usage.onDataFrame(MESSAGE_DELTA);

        NormalizedUsage finalUsage = usage.current();
        assertThat(finalUsage.input()).isEqualTo(100);
        assertThat(finalUsage.output()).isEqualTo(30);
        assertThat(finalUsage.cacheRead()).isEqualTo(60);
        assertThat(finalUsage.cacheWrite()).isEqualTo(25);
        String openAi = UsageNormalizer.toOpenAiJson(finalUsage);
        assertThat(openAi).contains("\"prompt_tokens\":100").contains("\"completion_tokens\":30")
                .contains("\"cached_tokens\":60").contains("\"cache_write_tokens\":25");
        // 转回的形态可被归一点原样读回（计量端点入口）
        NormalizedUsage roundTrip = new UsageNormalizer().normalize(openAi);
        assertThat(roundTrip.measured()).isTrue();
        assertThat(roundTrip.cacheWrite()).isEqualTo(25);
    }

    @Test
    void 非流式完整响应同样吸收归一() {
        AnthropicUsageAccumulator usage = new AnthropicUsageAccumulator();
        usage.onCompleteJson("{\"id\":\"msg_1\",\"type\":\"message\",\"usage\":"
                + "{\"input_tokens\":7,\"output_tokens\":3}}");
        NormalizedUsage normalized = usage.current();
        assertThat(normalized.input()).isEqualTo(7);
        assertThat(normalized.output()).isEqualTo(3);
        assertThat(normalized.cacheRead()).isNull();
    }

    @Test
    void 畸形流缺输入事实时保持unknown() {
        AnthropicUsageAccumulator usage = new AnthropicUsageAccumulator();
        usage.onDataFrame(MESSAGE_DELTA); // 缺 message_start：只有输出事实
        assertThat(usage.current().measured()).isFalse();
        assertThat(usage.current().output()).isEqualTo(30);
    }
}
