package com.uwork.server.modelgateway.channel.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.uwork.server.commerce.pricing.model.PriceDimensionState;
import com.uwork.server.common.BillingProfile;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;

/** 百炼价格适配器：真实 embedding_token / embedding_token_batch 价目与未知 type 显式失败。 */
class DashScopePriceAdapterTest {

    private final ObjectMapper json = new ObjectMapper();
    private final DashScopePriceAdapter adapter = new DashScopePriceAdapter();

    @Test
    void embeddingTokenMapsRealtimeInputAndBatchIsReportedUnsupported() throws Exception {
        var raw = json.readTree("""
                [{"range_name":"Default","prices":[
                  {"type":"embedding_token","price":"0.5","price_unit":"每百万tokens",
                   "price_name":"文本输入","time_band":"standard"},
                  {"type":"embedding_token_batch","price":"0.25","price_unit":"每百万tokens",
                   "price_name":"向量输入（Batch File）","time_band":"standard"}
                ]}]
                """);
        var result = adapter.map(raw, BillingProfile.EMBEDDING_INPUT).orElseThrow();
        assertThat(result.billingProfile()).isEqualTo(BillingProfile.EMBEDDING_INPUT);
        assertThat(result.inputUncached().state()).isEqualTo(PriceDimensionState.PRICED);
        assertThat(result.inputUncached().price()).isEqualByComparingTo("0.5");
        assertThat(result.cacheRead().state()).isEqualTo(PriceDimensionState.NOT_APPLICABLE);
        assertThat(result.cacheRead().price()).isNull();
        assertThat(result.cacheWrite().state()).isEqualTo(PriceDimensionState.NOT_APPLICABLE);
        assertThat(result.output().state()).isEqualTo(PriceDimensionState.NOT_APPLICABLE);
        assertThat(result.output().price()).isNull();
        assertThat(result.thinkingOutputPrice()).isNull();
        assertThat(result.tiers()).isEmpty();
        assertThat(result.timeBands()).isEmpty();
        assertThat(adapter.unsupportedTypes(raw, BillingProfile.EMBEDDING_INPUT))
                .containsExactly("embedding_token_batch");
        assertThat(adapter.batchUnsupportedTypes(raw, BillingProfile.EMBEDDING_INPUT))
                .containsExactly("embedding_token_batch");
        assertThat(adapter.unknownTypes(raw, BillingProfile.EMBEDDING_INPUT)).isEmpty();
    }

    @Test
    void rerankUsesEmbeddingTokenWithoutBatch() throws Exception {
        var raw = json.readTree("""
                [{"range_name":"Default","prices":[
                  {"type":"embedding_token","price":"0.6","price_unit":"每百万tokens","time_band":"standard"}
                ]}]
                """);
        var result = adapter.map(raw, BillingProfile.RERANK_INPUT).orElseThrow();
        assertThat(result.inputUncached().price()).isEqualByComparingTo("0.6");
        assertThat(result.cacheRead().state()).isEqualTo(PriceDimensionState.NOT_APPLICABLE);
        assertThat(adapter.unsupportedTypes(raw, BillingProfile.RERANK_INPUT)).isEmpty();
    }

    @Test
    void decisionInputTokenMapsRealtimeInputOnly() throws Exception {
        var raw = json.readTree("""
                [{"range_name":"Default","prices":[
                  {"type":"input_token","price":"0.3","price_unit":"每百万tokens",
                   "price_name":"输入","time_band":"standard"}
                ]}]
                """);
        var result = adapter.map(raw, BillingProfile.DECISION_INPUT).orElseThrow();
        assertThat(result.billingProfile()).isEqualTo(BillingProfile.DECISION_INPUT);
        assertThat(result.inputUncached().state()).isEqualTo(PriceDimensionState.PRICED);
        assertThat(result.inputUncached().price()).isEqualByComparingTo("0.3");
        assertThat(result.cacheRead().state()).isEqualTo(PriceDimensionState.NOT_APPLICABLE);
        assertThat(result.cacheWrite().state()).isEqualTo(PriceDimensionState.NOT_APPLICABLE);
        assertThat(result.output().state()).isEqualTo(PriceDimensionState.NOT_APPLICABLE);
        assertThat(adapter.unknownTypes(raw, BillingProfile.DECISION_INPUT)).isEmpty();
        assertThat(adapter.unsupportedTypes(raw, BillingProfile.DECISION_INPUT)).isEmpty();
        // 决策形态不接受输出/缓存/思考维度（未登记价格类型显式失败）
        var extra = json.readTree("""
                [{"range_name":"Default","prices":[
                  {"type":"input_token","price":"0.3","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"output_token","price":"1","price_unit":"每百万tokens","time_band":"standard"}
                ]}]
                """);
        assertThat(adapter.unknownTypes(extra, BillingProfile.DECISION_INPUT)).containsExactly("output_token");
        assertThat(adapter.map(extra, BillingProfile.DECISION_INPUT)).isEmpty();
    }

    @Test
    void unknownPriceTypeFailsExplicitlyAndListsUnknownItems() throws Exception {
        var raw = json.readTree("""
                [{"range_name":"Default","prices":[
                  {"type":"embedding_token","price":"0.5","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"mystery_token","price":"1","price_unit":"每百万tokens","time_band":"standard"}
                ]}]
                """);
        assertThat(adapter.unknownTypes(raw, BillingProfile.EMBEDDING_INPUT))
                .containsExactly("mystery_token");
        assertThat(adapter.unsupportedTypes(raw, BillingProfile.EMBEDDING_INPUT))
                .contains("mystery_token");
        assertThat(adapter.map(raw, BillingProfile.EMBEDDING_INPUT)).isEmpty();
    }

    @Test
    void chatTypesKeepFourDimensionMappingIncludingBatchReport() throws Exception {
        var raw = json.readTree("""
                [{"range_name":"Default","prices":[
                  {"type":"input_token","price":"10","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"output_token","price":"30","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"input_token_cache","price":"0.5","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"input_token_batch","price":"5","price_unit":"每百万tokens","time_band":"standard"}
                ]}]
                """);
        var result = adapter.map(raw, BillingProfile.CHAT_TOKEN).orElseThrow();
        assertThat(result.inputUncached().price()).isEqualByComparingTo("10");
        assertThat(result.output().price()).isEqualByComparingTo("30");
        assertThat(result.cacheRead().price()).isEqualByComparingTo("0.5");
        assertThat(result.billingProfile()).isEqualTo(BillingProfile.CHAT_TOKEN);
        assertThat(adapter.unsupportedTypes(raw, BillingProfile.CHAT_TOKEN))
                .containsExactly("input_token_batch");
        assertThat(adapter.unknownTypes(raw, BillingProfile.CHAT_TOKEN)).isEmpty();
    }

    @Test
    void chatBatchVariantsAreRegisteredAsBatchUnsupported() throws Exception {
        var raw = json.readTree("""
                [{"range_name":"Default","prices":[
                  {"type":"input_token","price":"10","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"output_token","price":"30","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"input_token_batch","price":"5","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"output_token_batch","price":"15","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"input_token_batch_chat","price":"5","price_unit":"每百万tokens","time_band":"standard"},
                  {"type":"output_token_batch_chat","price":"15","price_unit":"每百万tokens","time_band":"standard"}
                ]}]
                """);
        var result = adapter.map(raw, BillingProfile.CHAT_TOKEN).orElseThrow();
        assertThat(result.inputUncached().price()).isEqualByComparingTo("10");
        assertThat(result.output().price()).isEqualByComparingTo("30");
        assertThat(adapter.unknownTypes(raw, BillingProfile.CHAT_TOKEN)).isEmpty();
        assertThat(adapter.batchUnsupportedTypes(raw, BillingProfile.CHAT_TOKEN))
                .containsExactly("input_token_batch", "output_token_batch",
                        "input_token_batch_chat", "output_token_batch_chat");
        assertThat(adapter.unsupportedTypes(raw, BillingProfile.CHAT_TOKEN))
                .containsExactly("input_token_batch", "output_token_batch",
                        "input_token_batch_chat", "output_token_batch_chat");
    }
}
