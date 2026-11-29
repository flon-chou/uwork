package com.uwork.server.commerce.billing.service;

import com.uwork.server.commerce.pricing.service.TimeBandMatcher;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.commerce.pricing.dto.DimensionPrices;
import java.math.BigDecimal;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 预检冻结的完整价格集（T05；§3.3 底座整改计划；软件设计 §5.5.2-1 价格集段）。
 *
 * <p>结构：{@code {"models": {"<model_id>": {"rate_version":..,"cache_in_prompt_tokens":..,
 * "input_credits_per_ktok":..,"output_credits_per_ktok":..,"cache_read_credits_per_ktok":..,
 * "cache_write_credits_per_ktok":..,"min_charge_credits":..,"bands":[...分时规则随快照固化..]}}}}。
 * 只承载冻结价格集与类型化解析，不新增第二个计价引擎（计划 §5 T05）。
 * 快照缺失/格式错误/模型缺失均明确失败（留元数据证据），不返回零价兜底。
 */
public final class PricingSnapshot {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    /** 单模型的冻结定价（四维＋缓存口径＋最低费＋分时规则）。 */
    public record ModelPriceSet(
            String modelId,
            int rateVersion,
            boolean cacheInPromptTokens,
            DimensionPrices prices,
            BigDecimal minChargeCredits,
            JsonNode bands) {}

    private final Map<String, ModelPriceSet> models;

    private PricingSnapshot(Map<String, ModelPriceSet> models) {
        this.models = models;
    }

    public static PricingSnapshot fromJson(String snapshotJson) {
        if (snapshotJson == null || snapshotJson.isBlank()) {
            throw missing("价格快照缺失（批次未冻结定价）");
        }
        JsonNode root;
        try {
            root = MAPPER.readTree(snapshotJson);
        } catch (Exception e) {
            throw missing("价格快照格式错误（不可解析）");
        }
        JsonNode modelsNode = root.path("models");
        if (!modelsNode.isObject() || modelsNode.isEmpty()) {
            throw missing("价格快照缺完整模型价格集（models）");
        }
        Map<String, ModelPriceSet> parsed = new LinkedHashMap<>();
        for (String modelId : modelsNode.propertyNames()) {
            parsed.put(modelId, parseModel(modelId, modelsNode.path(modelId)));
        }
        return new PricingSnapshot(parsed);
    }

    private static ModelPriceSet parseModel(String modelId, JsonNode m) {
        try {
            DimensionPrices prices = new DimensionPrices(
                    new BigDecimal(m.path("input_credits_per_ktok").asString()),
                    new BigDecimal(m.path("output_credits_per_ktok").asString()),
                    new BigDecimal(m.path("cache_read_credits_per_ktok").asString()),
                    new BigDecimal(m.path("cache_write_credits_per_ktok").asString()));
            return new ModelPriceSet(
                    modelId,
                    m.path("rate_version").asInt(),
                    m.path("cache_in_prompt_tokens").asBoolean(),
                    prices,
                    new BigDecimal(m.path("min_charge_credits").asString()),
                    m.path("bands"));
        } catch (Exception e) {
            throw missing("价格快照模型定价不完整：" + modelId);
        }
    }

    /** 是否含该模型的冻结定价。 */
    public boolean has(String modelId) {
        return models.containsKey(modelId);
    }

    /** 单模型快照取唯一模型（record 子集形态）。 */
    public ModelPriceSet only() {
        if (models.size() != 1) {
            throw missing("子集快照应恰含一个模型定价（实际键：" + models.keySet() + "）");
        }
        return models.values().iterator().next();
    }

    /** 实际模型的冻结定价；缺失即明确失败（不零价兜底，§5.5.2-2）。 */
    public ModelPriceSet model(String modelId) {
        ModelPriceSet set = models.get(modelId);
        if (set == null) {
            throw new ApiException(
                    ApiError.GATEWAY_MODEL_NOT_FOUND,
                    HttpStatus.CONFLICT,
                    "模型不在预检冻结价格集内（换模型须重新预检）：" + modelId);
        }
        return set;
    }

    /** 该模型的不可变子集（admitted 记录与逐尝试落库；record 快照是实际模型的子集，§5.5.2-1）。 */
    public String subsetJson(String modelId) {
        ModelPriceSet set = model(modelId);
        return "{\"models\":{\"" + modelId + "\":" + modelsJsonOf(set) + "}}";
    }

    private static String modelsJsonOf(ModelPriceSet set) {
        StringBuilder sb = new StringBuilder("{");
        sb.append("\"rate_version\":").append(set.rateVersion()).append(',');
        sb.append("\"cache_in_prompt_tokens\":").append(set.cacheInPromptTokens()).append(',');
        sb.append("\"input_credits_per_ktok\":\"").append(set.prices().inputPerKtok()).append("\",");
        sb.append("\"output_credits_per_ktok\":\"").append(set.prices().outputPerKtok()).append("\",");
        sb.append("\"cache_read_credits_per_ktok\":\"").append(set.prices().cacheReadPerKtok()).append("\",");
        sb.append("\"cache_write_credits_per_ktok\":\"").append(set.prices().cacheWritePerKtok()).append("\",");
        sb.append("\"min_charge_credits\":\"").append(set.minChargeCredits()).append("\"");
        if (set.bands() != null && set.bands().isArray()) {
            sb.append(",\"bands\":").append(set.bands().toString());
        }
        return sb.append('}').toString();
    }

    /** 冻结的分时规则（随快照固化的 bands 反序列化；不经 DB——F14）。 */
    public List<com.uwork.server.commerce.pricing.service.TimeBandMatcher.TimeBandRule> frozenBands(String modelId) {
        ModelPriceSet set = models.get(modelId);
        if (set == null || set.bands() == null || !set.bands().isArray()) {
            return List.of();
        }
        List<com.uwork.server.commerce.pricing.service.TimeBandMatcher.TimeBandRule> rules = new java.util.ArrayList<>();
        for (JsonNode band : set.bands()) {
            try {
                rules.add(new com.uwork.server.commerce.pricing.service.TimeBandMatcher.TimeBandRule(
                        modelId,
                        java.time.LocalTime.parse(band.path("band_start").asString()),
                        java.time.LocalTime.parse(band.path("band_end").asString()),
                        toIntList(band.path("weekdays")),
                        band.path("pricing_mode").asString(),
                        band.path("multiplier").isNumber()
                                ? new BigDecimal(band.path("multiplier").asString())
                                : BigDecimal.ONE,
                        textDecimal(band.path("input_per_ktok")),
                        textDecimal(band.path("output_per_ktok")),
                        textDecimal(band.path("cache_read_per_ktok")),
                        textDecimal(band.path("cache_write_per_ktok")),
                        band.path("rate_version").asInt(),
                        java.time.Instant.EPOCH,
                        null,
                        "active"));
            } catch (Exception e) {
                throw missing("冻结分时规则不可解析（model=" + modelId + "）");
            }
        }
        return rules;
    }

    private static List<Integer> toIntList(JsonNode array) {
        List<Integer> values = new java.util.ArrayList<>();
        if (array.isArray()) {
            for (JsonNode item : array) {
                values.add(item.asInt());
            }
        }
        return values;
    }

    private static BigDecimal textDecimal(JsonNode node) {
        if (node == null || node.isNull() || node.isMissingNode()) {
            return null;
        }
        return new BigDecimal(node.asString());
    }

    private static ApiException missing(String detail) {
        return new ApiException(
                ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.CONFLICT, detail);
    }

    /** 供应商成本快照（逐尝试冻结；§3.3：复用 business_provider_price 行，不另造版本字段）。 */
    public record ProviderCost(
            String priceId, String currency, BigDecimal inputPerMtok, BigDecimal outputPerMtok,
            BigDecimal cacheReadPerMtok, BigDecimal cacheWritePerMtok) {

        public String toJson() {
            return "{\"price_id\":\"" + priceId + "\",\"currency\":\"" + currency
                    + "\",\"input_per_mtok\":\"" + inputPerMtok
                    + "\",\"output_per_mtok\":\"" + outputPerMtok
                    + "\",\"cache_read_per_mtok\":\"" + cacheReadPerMtok
                    + "\",\"cache_write_per_mtok\":\"" + cacheWritePerMtok + "\"}";
        }
    }
}
