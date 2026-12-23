package com.uwork.server.modelgateway.channel.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.uwork.server.commerce.model.PricingScheme;
import com.uwork.server.commerce.pricing.dto.ProviderPriceInput;
import com.uwork.server.commerce.pricing.model.PriceDimensionState;
import com.uwork.server.commerce.pricing.service.ProviderPriceAdminService;
import java.math.BigDecimal;
import java.time.LocalTime;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 百炼原生价目 prices_raw → 供应商原价映射（币种 CNY、单位每百万 tokens、缺项记 0、缓存写取 5m/1h 较高价）。 */
class UpstreamPriceMapperTest {

    private final ObjectMapper json = new ObjectMapper();

    @Test
    void standardRangeMapsFourDimensionsWithHigherCacheWriteTier() throws Exception {
        var mapped = UpstreamPriceMapper.map(json.readTree("""
                [{"range_name":"Default","prices":[
                  {"type":"input_token","price":"10","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"output_token","price":"30","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"input_token_cache","price":"0.5","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"input_token_cache_read","price":"0.4","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"input_token_cache_creation_5m","price":"12.5","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"input_token_cache_creation_1h","price":"20","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"input_token_batch","price":"5","price_unit":"每百万tokens","time_band":"standard"}
                ]}]
                """));
        assertThat(mapped).isPresent();
        ProviderPriceInput input = mapped.get();
        assertThat(input.currency()).isEqualTo("CNY");
        assertThat(input.priceUnit()).isEqualTo("每百万tokens");
        assertThat(input.inputUncached().price()).isEqualByComparingTo("10");
        assertThat(input.cacheRead().price()).isEqualByComparingTo("0.5");
        assertThat(input.cacheWrite().price()).isEqualByComparingTo("20");
        assertThat(input.output().price()).isEqualByComparingTo("30");
        assertThat(input.tiers()).isEmpty();
        assertThat(input.timeBands()).isEmpty();
        ProviderPriceAdminService.validate("m", input);
    }

    @Test
    void missingUpstreamItemsAreRecordedAsZero() throws Exception {
        var mapped = UpstreamPriceMapper.map(json.readTree("""
                [{"range_name":"Default","prices":[
                  {"type":"input_token","price":"5","price_unit":"每百万tokens","time_band":null},
                  {"type":"output_token","price":"20","price_unit":"每百万tokens","time_band":null},
                  {"type":"input_token_cache","price":"0.3","price_unit":"每百万tokens","time_band":null}
                ]}]
                """));
        ProviderPriceInput input = mapped.orElseThrow();
        assertThat(input.inputUncached().state()).isEqualTo(PriceDimensionState.PRICED);
        assertThat(input.cacheRead().price()).isEqualByComparingTo("0.3");
        assertThat(input.cacheWrite().state()).isEqualTo(PriceDimensionState.PRICED);
        assertThat(input.cacheWrite().price()).isEqualByComparingTo("0");
        assertThat(input.output().price()).isEqualByComparingTo("20");
    }

    @Test
    void offpeakPeakRangeUsesOffpeakAsBaseAndPeakAsBeijingWeekdayBands() throws Exception {
        ProviderPriceInput input = UpstreamPriceMapper.map(json.readTree("""
                [{"range_name":"Default","prices":[
                  {"type":"input_token","price":"1","price_unit":"每百万tokens","time_band":"offpeak"},
                  {"type":"input_token","price":"2","price_unit":"每百万tokens","time_band":"peak"},
                  {"type":"output_token","price":"4","price_unit":"每百万tokens","time_band":"offpeak"},
                  {"type":"output_token","price":"8","price_unit":"每百万tokens","time_band":"peak"},
                  {"type":"input_token_cache","price":"0.02","price_unit":"每百万tokens","time_band":"offpeak"},
                  {"type":"input_token_cache","price":"0.04","price_unit":"每百万tokens","time_band":"peak"}
                ]}]
                """)).orElseThrow();
        assertThat(input.inputUncached().price()).isEqualByComparingTo("1");
        assertThat(input.cacheRead().price()).isEqualByComparingTo("0.02");
        assertThat(input.cacheWrite().price()).isEqualByComparingTo("0");
        assertThat(input.output().price()).isEqualByComparingTo("4");
        assertThat(input.timeBands()).hasSize(2);
        assertThat(input.timeBands().get(0).bandStart()).isEqualTo(LocalTime.of(9, 0));
        assertThat(input.timeBands().get(0).bandEnd()).isEqualTo(LocalTime.of(12, 0));
        assertThat(input.timeBands().get(1).bandStart()).isEqualTo(LocalTime.of(14, 0));
        assertThat(input.timeBands().get(1).bandEnd()).isEqualTo(LocalTime.of(18, 0));
        assertThat(input.timeBands().get(0).weekdays()).containsExactly(1, 2, 3, 4, 5);
        assertThat(input.timeBands().get(0).inputUncachedPrice()).isEqualByComparingTo("2");
        assertThat(input.timeBands().get(0).outputPrice()).isEqualByComparingTo("8");
        assertThat(input.timeBands().get(0).cacheReadPrice()).isEqualByComparingTo("0.04");
        assertThat(input.timeBands().get(0).cacheWritePrice()).isEqualByComparingTo("0");
        ProviderPriceAdminService.validate("m", input);
    }

    @Test
    void tieredRangesMapUpToInputTokensAndLastTierAsBase() throws Exception {
        ProviderPriceInput input = UpstreamPriceMapper.map(json.readTree("""
                [{"range_name":"输入<=32k","prices":[
                  {"type":"input_token","price":"0.2","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"output_token","price":"0.8","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"input_token_cache","price":"0.04","price_unit":"每百万tokens","time_band":"standard"}]},
                 {"range_name":"32k<输入<=256k","prices":[
                  {"type":"input_token","price":"1.2","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"output_token","price":"4.8","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"input_token_cache","price":"0.24","price_unit":"每百万tokens","time_band":"standard"}]}]
                """)).orElseThrow();
        assertThat(input.tiers()).hasSize(2);
        assertThat(input.tiers().get(0).upToInputTokens()).isEqualTo(32_000L);
        assertThat(input.tiers().get(0).inputUncachedPrice()).isEqualByComparingTo("0.2");
        assertThat(input.tiers().get(1).upToInputTokens()).isEqualTo(256_000L);
        assertThat(input.tiers().get(1).outputPrice()).isEqualByComparingTo("4.8");
        assertThat(input.inputUncached().price()).isEqualByComparingTo("1.2");
        assertThat(input.output().price()).isEqualByComparingTo("4.8");
        ProviderPriceAdminService.validate("m", input);
    }

    @Test
    void thinkingOutputPriceIsMappedWhenPresent() throws Exception {
        ProviderPriceInput input = UpstreamPriceMapper.map(json.readTree("""
                [{"range_name":"Default","prices":[
                  {"type":"input_token","price":"0.8","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"output_token","price":"2","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"thinking_output_token","price":"8","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"input_token_cache","price":"0.16","price_unit":"每百万tokens","time_band":"standard"}
                ]}]
                """)).orElseThrow();
        assertThat(input.thinkingOutputPrice()).isEqualByComparingTo("8");
        assertThat(input.output().price()).isEqualByComparingTo("2");
    }

    @Test
    void inputOnlyPricesMapWithoutOutputToken() throws Exception {
        JsonNode raw = json.readTree("""
                [{"range_name":"Default","prices":[
                  {"type":"input_token","price":"0.8","price_unit":"每百万tokens","time_band":"standard"}
                ]}]
                """);
        var mapped = UpstreamPriceMapper.map(raw, PricingScheme.INPUT_TOKEN_ONLY).orElseThrow();
        assertThat(mapped.inputUncached().state()).isEqualTo(PriceDimensionState.PRICED);
        assertThat(mapped.inputUncached().price()).isEqualByComparingTo("0.8");
        assertThat(mapped.cacheRead().state()).isEqualTo(PriceDimensionState.DECLARED_FREE);
        assertThat(mapped.cacheRead().price()).isNull();
        assertThat(mapped.cacheWrite().state()).isEqualTo(PriceDimensionState.DECLARED_FREE);
        assertThat(mapped.output().state()).isEqualTo(PriceDimensionState.DECLARED_FREE);
        assertThat(mapped.thinkingOutputPrice()).isNull();
        assertThat(mapped.tiers()).isEmpty();
        assertThat(mapped.timeBands()).isEmpty();
        // 旧方法保持四维口径：缺 output_token 无法映射
        assertThat(UpstreamPriceMapper.map(raw)).isEmpty();
    }

    @Test
    void inputOnlyRejectsMultiRangePeakBandAndMissingInput() throws Exception {
        // 多段（阶梯）不猜测
        assertThat(UpstreamPriceMapper.map(json.readTree("""
                [{"range_name":"输入<=32k","prices":[
                  {"type":"input_token","price":"0.2","price_unit":"每百万tokens","time_band":"standard"}]},
                 {"range_name":"32k<输入<=256k","prices":[
                  {"type":"input_token","price":"1.2","price_unit":"每百万tokens","time_band":"standard"}]}]
                """), PricingScheme.INPUT_TOKEN_ONLY)).isEmpty();
        // 分时（offpeak/peak）不猜测
        assertThat(UpstreamPriceMapper.map(json.readTree("""
                [{"range_name":"Default","prices":[
                  {"type":"input_token","price":"1","price_unit":"每百万tokens","time_band":"offpeak"},
                  {"type":"input_token","price":"2","price_unit":"每百万tokens","time_band":"peak"}]}]
                """), PricingScheme.INPUT_TOKEN_ONLY)).isEmpty();
        // 缺 input_token
        assertThat(UpstreamPriceMapper.map(json.readTree("""
                [{"range_name":"Default","prices":[
                  {"type":"output_token","price":"2","price_unit":"每百万tokens","time_band":"standard"}]}]
                """), PricingScheme.INPUT_TOKEN_ONLY)).isEmpty();
        // 单位非每百万tokens
        assertThat(UpstreamPriceMapper.map(json.readTree("""
                [{"range_name":"Default","prices":[
                  {"type":"input_token","price":"1","price_unit":"每千tokens","time_band":"standard"}]}]
                """), PricingScheme.INPUT_TOKEN_ONLY)).isEmpty();
    }

    @Test
    void unsupportedShapesReturnEmpty() throws Exception {
        // 非 tokens 计价
        assertThat(UpstreamPriceMapper.map(json.readTree("""
                [{"range_name":"Default","prices":[
                  {"type":"image","price":"0.2","price_unit":"每张","time_band":null}]}]
                """))).isEmpty();
        // 结构未登记的 range_name
        assertThat(UpstreamPriceMapper.map(json.readTree("""
                [{"range_name":"promo","prices":[
                  {"type":"input_token","price":"1","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"output_token","price":"2","price_unit":"每百万tokens","time_band":"standard"}]}]
                """))).isEmpty();
        // 缺少 output_token
        assertThat(UpstreamPriceMapper.map(json.readTree("""
                [{"range_name":"Default","prices":[
                  {"type":"input_token","price":"1","price_unit":"每百万tokens","time_band":"standard"}]}]
                """))).isEmpty();
        // 未知 time_band
        assertThat(UpstreamPriceMapper.map(json.readTree("""
                [{"range_name":"Default","prices":[
                  {"type":"input_token","price":"1","price_unit":"每百万tokens","time_band":"holiday"},
                  {"type":"output_token","price":"2","price_unit":"每百万tokens","time_band":"holiday"}]}]
                """))).isEmpty();
        // 阶梯档位思考输出价不一致：单值字段无法承载
        assertThat(UpstreamPriceMapper.map(json.readTree("""
                [{"range_name":"输入<=32k","prices":[
                  {"type":"input_token","price":"1","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"output_token","price":"2","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"thinking_output_token","price":"3","price_unit":"每百万tokens","time_band":"standard"}]},
                 {"range_name":"32k<输入<=256k","prices":[
                  {"type":"input_token","price":"2","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"output_token","price":"4","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"thinking_output_token","price":"9","price_unit":"每百万tokens","time_band":"standard"}]}]
                """))).isEmpty();
    }
}
