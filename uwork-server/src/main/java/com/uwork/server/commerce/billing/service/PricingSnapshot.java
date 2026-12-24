package com.uwork.server.commerce.billing.service;

import com.uwork.server.commerce.pricing.dto.DimensionPrices;
import com.uwork.server.commerce.pricing.model.PriceDimensionState;
import com.uwork.server.commerce.pricing.model.ProviderPriceTierDO;
import com.uwork.server.commerce.pricing.model.ProviderPriceTimeBandDO;
import com.uwork.server.commerce.pricing.model.ProviderPriceVersionDO;
import com.uwork.server.commerce.pricing.service.PriceModelCalculator;
import com.uwork.server.common.BillingProfile;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * 预检冻结的完整价格集（§5.5.2-1 价格集段）：每个获准模型冻结同版本平台价（系数、兑换比例、
 * 四维平台价、思考模式输出价、最低费）与供应商原价版本（真实币种/单位、四维三态、思考模式输出价）、
 * 阶梯档与忙闲时段；逐尝试子集另冻结所选渠道的供应商原价快照（provider_cost）。
 * 结算只读快照，不重查可变规则；缺失/格式错误/模型缺失/维度 missing 均明确失败，不返回零价兜底。
 */
public final class PricingSnapshot {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    /** 单模型的冻结定价；providerCost 仅在逐尝试子集快照中存在；billingProfile 随快照固化。 */
    public record ModelPriceSet(
            String modelId,
            int rateVersion,
            BigDecimal coefficient,
            BigDecimal exchangeRatio,
            DimensionPrices prices,
            BigDecimal thinkingOutputCreditsPerMtok,
            BigDecimal minChargeCredits,
            ProviderPriceVersionDO providerPrice,
            List<ProviderPriceTierDO> tiers,
            List<ProviderPriceTimeBandDO> timeBands,
            ProviderPriceVersionDO providerCost,
            BillingProfile billingProfile) {

        public ModelPriceSet {
            tiers = tiers == null ? List.of() : List.copyOf(tiers);
            timeBands = timeBands == null ? List.of() : List.copyOf(timeBands);
            billingProfile = billingProfile == null ? BillingProfile.UNKNOWN : billingProfile;
        }

        /** 兼容旧调用/历史快照：无 billing_profile 时按对话计价形态结算（历史回放）。 */
        public ModelPriceSet(
                String modelId, int rateVersion, BigDecimal coefficient, BigDecimal exchangeRatio,
                DimensionPrices prices, BigDecimal thinkingOutputCreditsPerMtok,
                BigDecimal minChargeCredits, ProviderPriceVersionDO providerPrice,
                List<ProviderPriceTierDO> tiers, List<ProviderPriceTimeBandDO> timeBands,
                ProviderPriceVersionDO providerCost) {
            this(modelId, rateVersion, coefficient, exchangeRatio, prices, thinkingOutputCreditsPerMtok,
                    minChargeCredits, providerPrice, tiers, timeBands, providerCost, BillingProfile.CHAT_TOKEN);
        }

        public ModelPriceSet withProviderCost(ProviderPriceVersionDO cost) {
            return new ModelPriceSet(modelId, rateVersion, coefficient, exchangeRatio, prices,
                    thinkingOutputCreditsPerMtok, minChargeCredits, providerPrice, tiers, timeBands,
                    cost, billingProfile);
        }

        /** 单次调用的冻结供应商原价（平台价版本对应的原价版本）：阶梯按输入长度、忙闲按时段、思考模式按输出思考过程。 */
        public PriceModelCalculator.ResolvedProviderPrices resolveProviderPrices(
                Instant occurredAt, long inputTokens, boolean reasoningOutput) {
            return resolveProviderPrices(providerPrice, occurredAt, inputTokens, reasoningOutput);
        }

        private PriceModelCalculator.ResolvedProviderPrices resolveProviderPrices(
                ProviderPriceVersionDO provider, Instant occurredAt, long inputTokens,
                boolean reasoningOutput) {
            if (!PriceModelCalculator.isComplete(provider, billingProfile)) {
                throw missing("冻结价格不完整（维度 missing 不得按 0 计）");
            }
            return PriceModelCalculator.resolveProviderPrices(provider, tiers, timeBands, inputTokens,
                    occurredAt, reasoningOutput);
        }

        /** 适用维度平台单价（积分/百万 token）：命中原价 × 兑换比例 × 系数；适用维度 missing 明确失败，不适用维度贡献 0。 */
        public DimensionPrices resolvePrices(
                Instant occurredAt, long inputTokens, boolean reasoningOutput) {
            PriceModelCalculator.ResolvedProviderPrices resolved =
                    resolveProviderPrices(occurredAt, inputTokens, reasoningOutput);
            BigDecimal input = resolvedPrice("input_uncached", billingProfile, resolved.inputUncached());
            BigDecimal output = resolvedPrice("output", billingProfile, resolved.output());
            BigDecimal cacheRead = resolvedPrice("cache_read", billingProfile, resolved.cacheRead());
            BigDecimal cacheWrite = resolvedPrice("cache_write", billingProfile, resolved.cacheWrite());
            return new DimensionPrices(input, output, cacheRead, cacheWrite);
        }

        private BigDecimal resolvedPrice(String dimension, BillingProfile profile, BigDecimal providerValue) {
            if (!profile.appliesTo(dimension)) {
                return null; // DimensionPrices 将不适用维度按 0 贡献处理，不视为免费定价
            }
            BigDecimal value = PriceModelCalculator.platformFromResolved(
                    providerValue, exchangeRatio, coefficient);
            if (value == null) {
                throw missing("冻结价格缺少可计费维度（不得视作免费）");
            }
            return value;
        }

        /** 逐尝试上游成本（原币）：按命中阶梯/时段/思考模式的原价 × 适用维度用量；适用维度缺失返回 null。 */
        public BigDecimal providerCostAmount(
                long inputTokens, long outputTokens, long cacheRead, long cacheWrite,
                boolean cacheInPrompt, Instant occurredAt, boolean reasoningOutput) {
            if (providerCost == null) {
                return null;
            }
            // cacheInPrompt=true 时 inputTokens 含缓存读与缓存写（百炼 prompt_tokens 口径），先扣减避免重复计入
            long uncachedInput = cacheInPrompt
                    ? Math.max(0L, inputTokens - cacheRead - cacheWrite)
                    : inputTokens;
            long requestLength = uncachedInput + cacheRead + cacheWrite;
            PriceModelCalculator.ResolvedProviderPrices resolved = resolveProviderPrices(
                    providerCost, occurredAt, requestLength, reasoningOutput);
            BigDecimal total = BigDecimal.ZERO;
            if (billingProfile.appliesTo("input_uncached")) {
                if (resolved.inputUncached() == null) return null;
                total = total.add(BigDecimal.valueOf(uncachedInput).multiply(resolved.inputUncached()));
            }
            if (billingProfile.appliesTo("output")) {
                if (resolved.output() == null) return null;
                total = total.add(BigDecimal.valueOf(outputTokens).multiply(resolved.output()));
            }
            if (billingProfile.appliesTo("cache_read")) {
                if (resolved.cacheRead() == null) return null;
                total = total.add(BigDecimal.valueOf(cacheRead).multiply(resolved.cacheRead()));
            }
            if (billingProfile.appliesTo("cache_write")) {
                if (resolved.cacheWrite() == null) return null;
                total = total.add(BigDecimal.valueOf(cacheWrite).multiply(resolved.cacheWrite()));
            }
            return total
                    .divide(BigDecimal.valueOf(1_000_000), 12, java.math.RoundingMode.HALF_UP)
                    .stripTrailingZeros();
        }

        public String providerCurrency() {
            ProviderPriceVersionDO provider = providerCost != null ? providerCost : providerPrice;
            return provider == null ? null : provider.currency();
        }
    }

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

    /** 组装快照 JSON（冻结写入批次与调用记录）。 */
    public static String toJson(Map<String, ModelPriceSet> models) {
        ObjectNode root = MAPPER.createObjectNode();
        ObjectNode modelsNode = root.putObject("models");
        for (Map.Entry<String, ModelPriceSet> entry : models.entrySet()) {
            modelsNode.set(entry.getKey(), modelNode(entry.getValue()));
        }
        return MAPPER.writeValueAsString(root);
    }

    private static ModelPriceSet parseModel(String modelId, JsonNode m) {
        if (m == null || !m.isObject()) {
            throw missing("价格快照模型定价缺失：" + modelId);
        }
        if (!m.has("input_uncached_credits_per_mtok")) {
            throw missing("旧格式价格快照（积分/千 token），运行时拒绝");
        }
        try {
            int rateVersion = requireInt(m, "rate_version");
            BigDecimal coefficient = requireDecimal(m, "coefficient");
            BigDecimal exchangeRatio = requireDecimal(m, "exchange_ratio");
            PriceModelCalculator.requireCoefficient(coefficient);
            PriceModelCalculator.requireExchangeRatio(exchangeRatio);
            BillingProfile declaredProfile = parseProfile(m.get("billing_profile"));
            DimValue input = dimPlatformPrice(m, "input_uncached_credits_per_mtok", declaredProfile);
            DimValue output = dimPlatformPrice(m, "output_credits_per_mtok", declaredProfile);
            DimValue cacheRead = dimPlatformPrice(m, "cache_read_credits_per_mtok", declaredProfile);
            DimValue cacheWrite = dimPlatformPrice(m, "cache_write_credits_per_mtok", declaredProfile);
            BigDecimal thinking = parsedDecimalOrNull(m.get("thinking_output_credits_per_mtok"));
            BigDecimal minCharge = requireDecimal(m, "min_charge_credits");
            ProviderPriceVersionDO providerPrice = parseProviderPrice(modelId, m.get("provider_price"), declaredProfile);
            BillingProfile profile = declaredProfile != null ? declaredProfile
                    : providerPrice.billingProfile() != BillingProfile.UNKNOWN
                            ? providerPrice.billingProfile() : BillingProfile.CHAT_TOKEN;
            if (providerPrice.billingProfile() != profile) {
                providerPrice = withProfile(providerPrice, profile);
            }
            if (!PriceModelCalculator.isComplete(providerPrice, profile)) {
                throw missing("冻结原价维度未补齐：" + modelId);
            }
            // 适用维度平台价必须可解析；不适用维度允许为空/0
            for (String dimension : java.util.List.of("input_uncached", "output", "cache_read", "cache_write")) {
                DimValue value = switch (dimension) {
                    case "input_uncached" -> input;
                    case "output" -> output;
                    case "cache_read" -> cacheRead;
                    default -> cacheWrite;
                };
                if (profile.appliesTo(dimension) && value.value() == null) {
                    throw missing("冻结价格缺少可计费维度（不得视作免费）：" + dimension);
                }
            }
            DimensionPrices prices = new DimensionPrices(input.value(), output.value(),
                    cacheRead.value(), cacheWrite.value());
            List<ProviderPriceTierDO> tiers = parseTiers(modelId, rateVersion, m.get("tiers"));
            List<ProviderPriceTimeBandDO> timeBands = parseTimeBands(modelId, rateVersion, m.get("time_bands"));
            ProviderPriceVersionDO providerCost = null;
            JsonNode costNode = m.get("provider_cost");
            if (costNode != null && !costNode.isNull()) {
                providerCost = parseProviderPrice(modelId, costNode, profile);
                if (providerCost.billingProfile() != profile) {
                    providerCost = withProfile(providerCost, profile);
                }
                if (!PriceModelCalculator.isComplete(providerCost, profile)) {
                    throw missing("冻结供应商原价维度未补齐：" + modelId);
                }
            }
            return new ModelPriceSet(modelId, rateVersion, coefficient, exchangeRatio, prices, thinking,
                    minCharge, providerPrice, tiers, timeBands, providerCost, profile);
        } catch (ApiException e) {
            throw e;
        } catch (Exception e) {
            throw missing("价格快照模型定价不完整：" + modelId);
        }
    }

    private record DimensionField(PriceDimensionState state, BigDecimal price) {}

    private static ProviderPriceVersionDO parseProviderPrice(
            String modelId, JsonNode n, BillingProfile fallbackProfile) {
        if (n == null || !n.isObject()) {
            throw missing("价格快照缺供应商原价版本");
        }
        DimensionField input = dimension(n, "input_uncached");
        DimensionField cacheRead = dimension(n, "cache_read");
        DimensionField cacheWrite = dimension(n, "cache_write");
        DimensionField output = dimension(n, "output");
        BillingProfile providerProfile = parseProfile(n.get("billing_profile"));
        if (providerProfile == null) {
            providerProfile = fallbackProfile == null ? BillingProfile.UNKNOWN : fallbackProfile;
        }
        return new ProviderPriceVersionDO(
                requireText(n, "id"),
                modelId,
                requireInt(n, "rate_version"),
                requireText(n, "currency"),
                requireText(n, "price_unit"),
                providerProfile,
                input.state(), input.price(),
                cacheRead.state(), cacheRead.price(),
                cacheWrite.state(), cacheWrite.price(),
                output.state(), output.price(),
                decimalOrNull(n.get("thinking_output_price")));
    }

    private static DimensionField dimension(JsonNode provider, String name) {
        PriceDimensionState state;
        try {
            state = PriceDimensionState.ofCode(requireText(provider, name + "_state"));
        } catch (IllegalArgumentException e) {
            throw missing("供应商原价维度状态非法：" + name);
        }
        BigDecimal price = decimalOrNull(provider.get(name + "_price"));
        if (state == PriceDimensionState.PRICED && price == null) {
            throw missing("供应商原价有价维度缺单价：" + name);
        }
        if (state != PriceDimensionState.PRICED && price != null) {
            throw missing("供应商原价未提供或显式不收费维度不得带单价：" + name);
        }
        return new DimensionField(state, price);
    }

    private record DimValue(BigDecimal value) {}

    private static BillingProfile parseProfile(JsonNode node) {
        if (node == null || node.isNull() || node.isMissingNode()) return null;
        if (!node.isTextual() || node.asString().isBlank()) {
            throw missing("价格快照 billing_profile 非法");
        }
        BillingProfile profile = BillingProfile.ofCode(node.asString());
        if (profile == null || profile == BillingProfile.UNKNOWN) {
            throw missing("价格快照 billing_profile 非法：" + node.asString());
        }
        return profile;
    }

    private static DimValue dimPlatformPrice(JsonNode m, String field, BillingProfile profile) {
        JsonNode node = m.get(field);
        if (node == null || node.isNull() || node.isMissingNode()) {
            return new DimValue(null);
        }
        return new DimValue(new BigDecimal(node.asString()));
    }

    private static BigDecimal parsedDecimalOrNull(JsonNode node) {
        return decimalOrNull(node);
    }

    private static ProviderPriceVersionDO withProfile(ProviderPriceVersionDO provider, BillingProfile profile) {
        return new ProviderPriceVersionDO(provider.id(), provider.modelId(), provider.rateVersion(),
                provider.currency(), provider.priceUnit(), profile,
                provider.inputUncachedState(), provider.inputUncachedPrice(),
                provider.cacheReadState(), provider.cacheReadPrice(),
                provider.cacheWriteState(), provider.cacheWritePrice(),
                provider.outputState(), provider.outputPrice(), provider.thinkingOutputPrice());
    }

    private static List<ProviderPriceTierDO> parseTiers(String modelId, int rateVersion, JsonNode node) {
        if (node == null || node.isNull()) {
            return List.of();
        }
        if (!node.isArray()) {
            throw missing("价格快照阶梯格式错误：" + modelId);
        }
        List<ProviderPriceTierDO> tiers = new ArrayList<>();
        for (JsonNode item : node) {
            tiers.add(new ProviderPriceTierDO(
                    requireText(item, "id"),
                    modelId,
                    rateVersion,
                    requireLong(item, "up_to_input_tokens"),
                    requireDecimal(item, "input_uncached_price"),
                    requireDecimal(item, "cache_read_price"),
                    requireDecimal(item, "cache_write_price"),
                    requireDecimal(item, "output_price")));
        }
        return tiers;
    }

    private static List<ProviderPriceTimeBandDO> parseTimeBands(String modelId, int rateVersion, JsonNode node) {
        if (node == null || node.isNull()) {
            return List.of();
        }
        if (!node.isArray()) {
            throw missing("价格快照忙闲时段格式错误：" + modelId);
        }
        List<ProviderPriceTimeBandDO> bands = new ArrayList<>();
        for (JsonNode item : node) {
            List<Integer> weekdays = new ArrayList<>();
            JsonNode days = item.get("weekdays");
            if (days != null && days.isArray()) {
                for (JsonNode day : days) {
                    weekdays.add(day.asInt());
                }
            }
            bands.add(new ProviderPriceTimeBandDO(
                    requireText(item, "id"),
                    modelId,
                    rateVersion,
                    requireText(item, "band_name"),
                    LocalTime.parse(requireText(item, "band_start")),
                    LocalTime.parse(requireText(item, "band_end")),
                    List.copyOf(weekdays),
                    requireDecimal(item, "input_uncached_price"),
                    requireDecimal(item, "cache_read_price"),
                    requireDecimal(item, "cache_write_price"),
                    requireDecimal(item, "output_price")));
        }
        return bands;
    }

    private static ObjectNode modelNode(ModelPriceSet set) {
        ObjectNode node = MAPPER.createObjectNode();
        node.put("rate_version", set.rateVersion());
        node.put("billing_profile", set.billingProfile().code());
        putDecimal(node, "coefficient", set.coefficient());
        putDecimal(node, "exchange_ratio", set.exchangeRatio());
        putDecimal(node, "input_uncached_credits_per_mtok", set.prices().inputPerMtok());
        putDecimal(node, "output_credits_per_mtok", set.prices().outputPerMtok());
        putDecimal(node, "cache_read_credits_per_mtok", set.prices().cacheReadPerMtok());
        putDecimal(node, "cache_write_credits_per_mtok", set.prices().cacheWritePerMtok());
        putDecimal(node, "thinking_output_credits_per_mtok", set.thinkingOutputCreditsPerMtok());
        putDecimal(node, "min_charge_credits", set.minChargeCredits());
        ProviderPriceVersionDO frozenProvider = providerPriceForProfile(set.providerPrice(), set.billingProfile());
        node.set("provider_price", providerPriceNode(frozenProvider));
        ArrayNode tiers = node.putArray("tiers");
        for (ProviderPriceTierDO tier : set.tiers()) {
            ObjectNode item = tiers.addObject();
            item.put("id", tier.id());
            item.put("up_to_input_tokens", tier.upToInputTokens());
            putDecimal(item, "input_uncached_price", tier.inputUncachedPrice());
            putDecimal(item, "cache_read_price", tier.cacheReadPrice());
            putDecimal(item, "cache_write_price", tier.cacheWritePrice());
            putDecimal(item, "output_price", tier.outputPrice());
        }
        ArrayNode bands = node.putArray("time_bands");
        for (ProviderPriceTimeBandDO band : set.timeBands()) {
            ObjectNode item = bands.addObject();
            item.put("id", band.id());
            item.put("band_name", band.bandName());
            item.put("band_start", band.bandStart().toString());
            item.put("band_end", band.bandEnd().toString());
            ArrayNode weekdays = item.putArray("weekdays");
            for (Integer day : band.weekdays()) {
                weekdays.add(day);
            }
            putDecimal(item, "input_uncached_price", band.inputUncachedPrice());
            putDecimal(item, "cache_read_price", band.cacheReadPrice());
            putDecimal(item, "cache_write_price", band.cacheWritePrice());
            putDecimal(item, "output_price", band.outputPrice());
        }
        if (set.providerCost() != null) {
            node.set("provider_cost",
                    providerPriceNode(providerPriceForProfile(set.providerCost(), set.billingProfile())));
        }
        return node;
    }

    /** 写入快照时补齐版本 profile（历史构造未带 profile 的按所在快照 profile 固化）。 */
    private static ProviderPriceVersionDO providerPriceForProfile(
            ProviderPriceVersionDO provider, BillingProfile profile) {
        if (provider == null) return null;
        if (provider.billingProfile() == profile) return provider;
        return withProfile(provider, profile);
    }

    private static ObjectNode providerPriceNode(ProviderPriceVersionDO provider) {
        ObjectNode node = MAPPER.createObjectNode();
        node.put("id", provider.id());
        node.put("rate_version", provider.rateVersion());
        node.put("currency", provider.currency());
        node.put("price_unit", provider.priceUnit());
        node.put("billing_profile", provider.billingProfile().code());
        node.put("input_uncached_state", provider.inputUncachedState().code());
        putDecimal(node, "input_uncached_price", provider.inputUncachedPrice());
        node.put("cache_read_state", provider.cacheReadState().code());
        putDecimal(node, "cache_read_price", provider.cacheReadPrice());
        node.put("cache_write_state", provider.cacheWriteState().code());
        putDecimal(node, "cache_write_price", provider.cacheWritePrice());
        node.put("output_state", provider.outputState().code());
        putDecimal(node, "output_price", provider.outputPrice());
        putDecimal(node, "thinking_output_price", provider.thinkingOutputPrice());
        return node;
    }

    private static void putDecimal(ObjectNode node, String field, BigDecimal value) {
        if (value == null) {
            node.putNull(field);
        } else {
            node.put(field, value.toPlainString());
        }
    }

    private static String requireText(JsonNode node, String field) {
        JsonNode value = node == null ? null : node.get(field);
        if (value == null || !value.isTextual() || value.asString().isBlank()) {
            throw missing("价格快照缺字段：" + field);
        }
        return value.asString();
    }

    private static int requireInt(JsonNode node, String field) {
        JsonNode value = node == null ? null : node.get(field);
        if (value == null || !value.isNumber()) {
            throw missing("价格快照缺数值字段：" + field);
        }
        return value.asInt();
    }

    private static long requireLong(JsonNode node, String field) {
        JsonNode value = node == null ? null : node.get(field);
        if (value == null || !value.isNumber()) {
            throw missing("价格快照缺数值字段：" + field);
        }
        return value.asLong();
    }

    private static BigDecimal requireDecimal(JsonNode node, String field) {
        BigDecimal value = decimalOrNull(node == null ? null : node.get(field));
        if (value == null) {
            throw missing("价格快照缺数值字段：" + field);
        }
        return value;
    }

    private static BigDecimal decimalOrNull(JsonNode node) {
        if (node == null || node.isNull() || node.isMissingNode()) {
            return null;
        }
        return new BigDecimal(node.asString());
    }

    /** 是否含该模型的冻结定价。 */
    public boolean has(String modelId) {
        return models.containsKey(modelId);
    }

    /** 取首个冻结模型（完整价格集按主模型优先顺序写入；用于轮次最低费兜底）。 */
    public ModelPriceSet first() {
        if (models.isEmpty()) {
            throw missing("价格快照缺完整模型价格集（models）");
        }
        return models.values().iterator().next();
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
        return toJson(Map.of(modelId, model(modelId)));
    }

    /** 逐尝试子集：冻结模型定价＋所选渠道的供应商原价快照。 */
    public String subsetJsonWithProviderCost(String modelId, ProviderPriceVersionDO providerCost) {
        return toJson(Map.of(modelId, model(modelId).withProviderCost(providerCost)));
    }

    private static ApiException missing(String detail) {
        return new ApiException(
                ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.CONFLICT, detail);
    }
}
