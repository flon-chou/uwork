package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.doReturn;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.sun.net.httpserver.HttpServer;
import com.uwork.server.common.ChannelKeyCipher;
import com.uwork.server.it.support.GatewayProvision;
import com.uwork.server.it.support.PriceSeed;
import com.uwork.server.modelgateway.adapter.model.ChannelAdapterDefinition;
import com.uwork.server.modelgateway.adapter.service.ChannelAdapterService;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 上游原价同步：添加自动发布、重新同步价格差异确认保留运营维护维度、移除清理业务配置（US-PLT-05/07）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class UpstreamPriceSyncIT extends ItBase {

    private static final String CHANNEL_ID = "ds-price";
    private static final String QWEN4_MODEL = "dashscope/qwen4-max";
    private static final String DEEPSEEK_MODEL = "dashscope/deepseek-v4.1-flash-1214";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired ChannelKeyCipher cipher;
    @Autowired ObjectMapper json;
    @MockitoSpyBean ChannelAdapterService adapters;

    final AtomicReference<String> dashscopeBody = new AtomicReference<>();
    HttpServer upstream;
    String token;

    @BeforeEach
    void setup() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_model_sync_diff");
        jdbc.update("DELETE FROM business_model_sync_snapshot");
        jdbc.update("DELETE FROM business_model_channel");
        jdbc.update("DELETE FROM business_model_overlay");
        jdbc.update("DELETE FROM system_exchange_ratio");
        PriceSeed.clear(jdbc);
        token = ItAccounts.bearer(GatewayProvision.bootstrapOperator(mvc, jdbc));
        dashscopeBody.set(upstreamModels(standardPrices("10", "30", "0.5", "12.5", "20"))
                + "," + deepseekModel());
        upstream = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        upstream.createContext("/api/v1/models", exchange -> {
            byte[] bytes = ("{\"output\":{\"total\":2,\"models\":[" + dashscopeBody.get() + "]}}")
                    .getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(200, bytes.length);
            exchange.getResponseBody().write(bytes);
            exchange.close();
        });
        upstream.start();
        ChannelAdapterDefinition dashscope = new ChannelAdapterService(json).find("dashscope").orElseThrow();
        doReturn(Optional.of(new ChannelAdapterDefinition(dashscope.provider(), dashscope.label(),
                dashscope.baseUrl(), dashscope.protocol(), dashscope.maxRetries(), dashscope.timeoutMs(),
                "http://127.0.0.1:" + upstream.getAddress().getPort() + "/api/v1/models", null, null)))
                .when(adapters).find("dashscope");
        jdbc.update("INSERT INTO business_model_channel (id,name,provider,api_key_cipher,model_catalog)"
                + " VALUES (?,?,?,?,?)", CHANNEL_ID, "price-channel", "dashscope",
                cipher.encrypt("sk-fixture"), "[]");
    }

    @AfterEach
    void teardown() {
        if (upstream != null) upstream.stop(0);
    }

    @Test
    void addPublishesMappedProviderPriceIncludingOffpeakPeakTimeBands() throws Exception {
        addModel("qwen4-max");
        addModel("deepseek-v4.1-flash-1214");

        var qwen = jdbc.queryForMap("SELECT currency, price_unit, input_uncached_price, cache_read_price,"
                + " cache_write_price, output_price FROM business_provider_price_version WHERE model_id = ?"
                + " ORDER BY rate_version DESC LIMIT 1", QWEN4_MODEL);
        assertThat(qwen.get("currency")).isEqualTo("CNY");
        assertThat(qwen.get("price_unit")).isEqualTo("每百万tokens");
        assertThat(qwen.get("input_uncached_price").toString()).isEqualTo("10.00000000");
        assertThat(qwen.get("cache_read_price").toString()).isEqualTo("0.50000000");
        // 缓存写入单档取 5m(12.5)/1h(20) 较高价
        assertThat(qwen.get("cache_write_price").toString()).isEqualTo("20.00000000");
        assertThat(qwen.get("output_price").toString()).isEqualTo("30.00000000");

        var deepseek = jdbc.queryForMap("SELECT input_uncached_price, cache_read_price, cache_write_price,"
                + " output_price FROM business_provider_price_version WHERE model_id = ?"
                + " ORDER BY rate_version DESC LIMIT 1", DEEPSEEK_MODEL);
        // 闲时作基础价；缺缓存写入项记 0
        assertThat(deepseek.get("input_uncached_price").toString()).isEqualTo("1.00000000");
        assertThat(deepseek.get("cache_read_price").toString()).isEqualTo("0.02000000");
        assertThat((java.math.BigDecimal) deepseek.get("cache_write_price")).isEqualByComparingTo("0");
        assertThat(deepseek.get("output_price").toString()).isEqualTo("4.00000000");
        assertThat(jdbc.queryForList("SELECT band_name, TIME_FORMAT(band_start,'%H:%i'),"
                + " TIME_FORMAT(band_end,'%H:%i'), input_uncached_price, output_price"
                + " FROM business_provider_price_time_band WHERE model_id = ? ORDER BY band_start",
                DEEPSEEK_MODEL)).hasSize(2);

        JsonNode listed = json.readTree(mvc.perform(get("/api/v1/admin/models").header("Authorization", token))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString());
        JsonNode qwenListed = null;
        for (JsonNode item : listed) {
            if (QWEN4_MODEL.equals(item.path("model_id").asText())) qwenListed = item;
        }
        assertThat(qwenListed).isNotNull();
        assertThat(qwenListed.path("provider_price").path("currency").asText()).isEqualTo("CNY");
        assertThat(qwenListed.path("provider_price").path("cache_write_price").decimalValue())
                .isEqualByComparingTo("20");
    }

    @Test
    void resyncPriceDiffPreservesOperatorMaintainedDimensionAndConfirmPublishesNewVersion() throws Exception {
        addModel("qwen4-max");
        mvc.perform(put("/api/v1/admin/models/defaults").param("model_id", QWEN4_MODEL)
                        .header("Authorization", token).contentType("application/json")
                        .content("{\"is_available\":true,\"default_level\":null}"))
                .andExpect(status().isOk());
        // 运营手工改缓存写入价为 99：与最近一次上游映射（20）不同 → 视为运营维护
        mvc.perform(post("/api/v1/admin/provider-prices").header("Authorization", token)
                        .contentType("application/json")
                        .content("{\"model_id\":\"" + QWEN4_MODEL + "\",\"currency\":\"CNY\","
                                + "\"price_unit\":\"每百万tokens\","
                                + "\"input_uncached_state\":\"priced\",\"input_uncached_price\":10,"
                                + "\"cache_read_state\":\"priced\",\"cache_read_price\":0.5,"
                                + "\"cache_write_state\":\"priced\",\"cache_write_price\":99,"
                                + "\"output_state\":\"priced\",\"output_price\":30}"))
                .andExpect(status().isOk());
        // 已有平台价版本（系数 2、平台当前兑换比例 1000）：价格确认后应同步发布新平台价版本
        setRatio("1000");
        mvc.perform(post("/api/v1/admin/model-prices").header("Authorization", token)
                        .contentType("application/json")
                        .content("{\"model_id\":\"" + QWEN4_MODEL + "\",\"coefficient\":2,"
                                + "\"min_charge_credits\":0,"
                                + "\"effective_from\":\"2026-01-01T00:00:00Z\"}"))
                .andExpect(status().isOk());

        dashscopeBody.set(upstreamModels(standardPrices("12", "36", "0.6", "15", "24"))
                + "," + deepseekModel());
        JsonNode resync = json.readTree(mvc.perform(post("/api/v1/admin/channels/" + CHANNEL_ID + "/models/resync")
                        .header("Authorization", token))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString());
        JsonNode diff = null;
        JsonNode priceItem = null;
        for (JsonNode candidate : resync.path("diffs")) {
            if (QWEN4_MODEL.equals(candidate.path("model_id").asText())) {
                diff = candidate;
                for (JsonNode item : candidate.path("items")) {
                    if ("prices".equals(item.path("field").asText())) priceItem = item;
                }
            }
        }
        assertThat(diff).isNotNull();
        assertThat(priceItem).isNotNull();
        assertThat(priceItem.path("operator_maintained").asBoolean()).isTrue();
        // 运营维护的缓存写入 99 保留，其余采用新上游价
        assertThat(priceItem.path("after").path("input_uncached").path("price").asText()).isEqualTo("12");
        assertThat(priceItem.path("after").path("cache_write").path("price").asText()).isEqualTo("99");
        assertThat(priceItem.path("after").path("output").path("price").asText()).isEqualTo("36");

        mvc.perform(post("/api/v1/admin/model-sync-diffs/" + diff.path("id").asText() + "/confirm")
                        .header("Authorization", token).contentType("application/json")
                        .content("{\"fields\":[\"prices\"]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("applied"));

        var latest = jdbc.queryForMap("SELECT rate_version, input_uncached_price, cache_read_price,"
                + " cache_write_price, output_price FROM business_provider_price_version"
                + " WHERE model_id = ? ORDER BY rate_version DESC LIMIT 1", QWEN4_MODEL);
        assertThat(latest.get("rate_version")).isEqualTo(3);
        assertThat(latest.get("input_uncached_price").toString()).isEqualTo("12.00000000");
        assertThat(latest.get("cache_read_price").toString()).isEqualTo("0.60000000");
        assertThat(latest.get("cache_write_price").toString()).isEqualTo("99.00000000");
        assertThat(latest.get("output_price").toString()).isEqualTo("36.00000000");
        var platform = jdbc.queryForMap("SELECT rate_version, coefficient, input_uncached_credits_per_mtok,"
                + " cache_write_credits_per_mtok, output_credits_per_mtok FROM business_model_price_version"
                + " WHERE model_id = ? ORDER BY rate_version DESC LIMIT 1", QWEN4_MODEL);
        // 原系数 2、兑换比例 1000 → 平台价 = 原价 × 1000 × 2（积分/百万 token）
        assertThat(platform.get("rate_version")).isEqualTo(3);
        assertThat(platform.get("coefficient").toString()).isEqualTo("2.000000");
        assertThat(platform.get("input_uncached_credits_per_mtok").toString()).isEqualTo("24000.000000");
        assertThat(platform.get("cache_write_credits_per_mtok").toString()).isEqualTo("198000.000000");
        assertThat(platform.get("output_credits_per_mtok").toString()).isEqualTo("72000.000000");
        assertThat(jdbc.queryForObject("SELECT prices_raw FROM business_model_sync_snapshot WHERE model_id = ?",
                String.class, QWEN4_MODEL)).contains("\"price\": \"12\"");
    }

    @Test
    void confirmPriceDiffRejectsWholeWriteWhenExchangeRatioUnset() throws Exception {
        addModel("qwen4-max");
        setRatio("1000");
        mvc.perform(post("/api/v1/admin/model-prices").header("Authorization", token)
                        .contentType("application/json")
                        .content("{\"model_id\":\"" + QWEN4_MODEL + "\",\"coefficient\":2,"
                                + "\"min_charge_credits\":0,"
                                + "\"effective_from\":\"2026-01-01T00:00:00Z\"}"))
                .andExpect(status().isOk());
        String snapshotBefore = jdbc.queryForObject(
                "SELECT prices_raw FROM business_model_sync_snapshot WHERE model_id = ?",
                String.class, QWEN4_MODEL);
        Integer providerBefore = jdbc.queryForObject(
                "SELECT MAX(rate_version) FROM business_provider_price_version WHERE model_id = ?",
                Integer.class, QWEN4_MODEL);
        Integer platformCountBefore = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_model_price_version WHERE model_id = ?",
                Integer.class, QWEN4_MODEL);
        // 模拟平台比例未设置：已有平台价版本时确认价格差异触发自动发布须拒绝
        jdbc.update("DELETE FROM system_exchange_ratio");

        dashscopeBody.set(upstreamModels(standardPrices("12", "36", "0.6", "15", "24"))
                + "," + deepseekModel());
        JsonNode resync = json.readTree(mvc.perform(post("/api/v1/admin/channels/" + CHANNEL_ID + "/models/resync")
                        .header("Authorization", token))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString());
        String diffId = null;
        for (JsonNode candidate : resync.path("diffs")) {
            if (QWEN4_MODEL.equals(candidate.path("model_id").asText())) {
                diffId = candidate.path("id").asText();
            }
        }
        assertThat(diffId).isNotNull();

        mvc.perform(post("/api/v1/admin/model-sync-diffs/" + diffId + "/confirm")
                        .header("Authorization", token).contentType("application/json")
                        .content("{\"fields\":[\"prices\"]}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("EXCHANGE_RATIO_UNSET"));

        // 整体拒绝且不写入：原价/平台价版本、待确认差异与快照保持原状
        assertThat(jdbc.queryForObject(
                "SELECT MAX(rate_version) FROM business_provider_price_version WHERE model_id = ?",
                Integer.class, QWEN4_MODEL)).isEqualTo(providerBefore);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_model_price_version WHERE model_id = ?",
                Integer.class, QWEN4_MODEL)).isEqualTo(platformCountBefore);
        assertThat(jdbc.queryForObject(
                "SELECT prices_raw FROM business_model_sync_snapshot WHERE model_id = ?",
                String.class, QWEN4_MODEL)).isEqualTo(snapshotBefore);
        assertThat(jdbc.queryForObject(
                "SELECT status FROM business_model_sync_diff WHERE id = ?", String.class, diffId))
                .isEqualTo("pending");
    }

    @Test
    void removingModelCleansOverlayAndPricesAndDropsItFromCatalogList() throws Exception {
        addModel("qwen4-max");
        mvc.perform(put("/api/v1/admin/models/defaults").param("model_id", QWEN4_MODEL)
                        .header("Authorization", token).contentType("application/json")
                        .content("{\"is_available\":true,\"default_level\":null}"))
                .andExpect(status().isOk());
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM business_model_overlay WHERE model_id = ?",
                Integer.class, QWEN4_MODEL)).isEqualTo(1);

        mvc.perform(delete("/api/v1/admin/channels/" + CHANNEL_ID + "/models")
                        .param("model_id", QWEN4_MODEL)
                        .header("Authorization", token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.remaining_models").value(0));

        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM business_model_overlay WHERE model_id = ?",
                Integer.class, QWEN4_MODEL)).isZero();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM business_provider_price_version WHERE model_id = ?",
                Integer.class, QWEN4_MODEL)).isZero();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM business_provider_price_time_band WHERE model_id = ?",
                Integer.class, QWEN4_MODEL)).isZero();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM business_model_price_version WHERE model_id = ?",
                Integer.class, QWEN4_MODEL)).isZero();
        mvc.perform(get("/api/v1/admin/models").header("Authorization", token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(0));
    }

    private void setRatio(String ratio) throws Exception {
        mvc.perform(put("/api/v1/admin/exchange-ratio").header("Authorization", token)
                        .contentType("application/json")
                        .content("{\"ratio\":" + ratio + "}"))
                .andExpect(status().isOk());
    }

    private void addModel(String upstreamModelId) throws Exception {
        mvc.perform(post("/api/v1/admin/channels/" + CHANNEL_ID + "/models")
                        .header("Authorization", token).contentType("application/json")
                        .content("{\"models\":[{\"upstream_model_id\":\"" + upstreamModelId + "\"}]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.added").value(1));
    }

    private static String upstreamModels(String prices) {
        return "{\"model\":\"qwen4-max\",\"capabilities\":[\"TG\",\"Reasoning\"],\"model_info\":{},"
                + "\"prices\":[" + prices + "]}";
    }

    private static String deepseekModel() {
        return "{\"model\":\"deepseek-v4.1-flash-1214\",\"capabilities\":[\"TG\",\"Reasoning\"],\"model_info\":{},"
                + "\"prices\":[{\"range_name\":\"Default\",\"prices\":["
                + "{\"type\":\"input_token\",\"price\":\"1\",\"price_unit\":\"每百万tokens\",\"time_band\":\"offpeak\"},"
                + "{\"type\":\"input_token\",\"price\":\"2\",\"price_unit\":\"每百万tokens\",\"time_band\":\"peak\"},"
                + "{\"type\":\"output_token\",\"price\":\"4\",\"price_unit\":\"每百万tokens\",\"time_band\":\"offpeak\"},"
                + "{\"type\":\"output_token\",\"price\":\"8\",\"price_unit\":\"每百万tokens\",\"time_band\":\"peak\"},"
                + "{\"type\":\"input_token_cache\",\"price\":\"0.02\",\"price_unit\":\"每百万tokens\",\"time_band\":\"offpeak\"},"
                + "{\"type\":\"input_token_cache\",\"price\":\"0.04\",\"price_unit\":\"每百万tokens\",\"time_band\":\"peak\"}]}]}";
    }

    private static String standardPrices(String input, String output, String cacheRead, String creation5m, String creation1h) {
        return "{\"range_name\":\"Default\",\"prices\":["
                + "{\"type\":\"input_token\",\"price\":\"" + input + "\",\"price_unit\":\"每百万tokens\",\"time_band\":\"standard\"},"
                + "{\"type\":\"output_token\",\"price\":\"" + output + "\",\"price_unit\":\"每百万tokens\",\"time_band\":\"standard\"},"
                + "{\"type\":\"input_token_cache\",\"price\":\"" + cacheRead + "\",\"price_unit\":\"每百万tokens\",\"time_band\":\"standard\"},"
                + "{\"type\":\"input_token_cache_creation_5m\",\"price\":\"" + creation5m + "\",\"price_unit\":\"每百万tokens\",\"time_band\":\"standard\"},"
                + "{\"type\":\"input_token_cache_creation_1h\",\"price\":\"" + creation1h + "\",\"price_unit\":\"每百万tokens\",\"time_band\":\"standard\"}]}";
    }
}
