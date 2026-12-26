package com.uwork.server.modelgateway.channel.service;

import com.uwork.server.commerce.pricing.dto.ProviderPriceInput;
import com.uwork.server.commerce.pricing.dto.ProviderPriceInput.DimensionInput;
import com.uwork.server.commerce.pricing.dto.ProviderPriceInput.TierInput;
import com.uwork.server.commerce.pricing.dto.ProviderPriceInput.TimeBandInput;
import com.uwork.server.commerce.pricing.model.PriceDimensionState;
import com.uwork.server.commerce.pricing.service.ProviderPriceAdminService;
import com.uwork.server.common.BillingProfile;
import java.math.BigDecimal;
import java.time.LocalTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;

/**
 * 百炼原生模型价目（prices_raw）适配器（§6.5.7）：
 * 对话形态沿用四维映射，Batch 类型（input_token_batch/output_token_batch/input_token_batch_chat/
 * output_token_batch_chat）保留原始快照并标记 batch_unsupported，不进入当前平台价；
 * 向量/重排形态 embedding_token → 实时输入（input_uncached），
 * embedding_token_batch → Batch 输入（保留原始快照并标记 batch_unsupported，不进入当前平台价）；
 * 决策形态 decision_input 只接受实测 input_token → 实时输入（input_uncached），其余维度不适用；
 * 未知 type 显式失败并列出未知项，不静默跳过。
 */
@Component
public class DashScopePriceAdapter implements ProviderPriceAdapter {

    public static final String CURRENCY = "CNY";
    public static final String PRICE_UNIT = ProviderPriceAdminService.SUPPORTED_PRICE_UNIT;
    private static final Pattern UPPER_BOUND = Pattern.compile("<=([0-9]+)([km])$");
    private static final List<Integer> PEAK_WEEKDAYS = List.of(1, 2, 3, 4, 5);
    private static final LocalTime MORNING_START = LocalTime.of(9, 0);
    private static final LocalTime MORNING_END = LocalTime.of(12, 0);
    private static final LocalTime AFTERNOON_START = LocalTime.of(14, 0);
    private static final LocalTime AFTERNOON_END = LocalTime.of(18, 0);

    private static final String INPUT_TOKEN = "input_token";
    private static final String OUTPUT_TOKEN = "output_token";
    private static final String CACHE_HIT_IMPLICIT = "input_token_cache";
    private static final String CACHE_HIT_EXPLICIT = "input_token_cache_read";
    private static final String CACHE_WRITE_5M = "input_token_cache_creation_5m";
    private static final String CACHE_WRITE_1H = "input_token_cache_creation_1h";
    private static final String THINKING_OUTPUT = "thinking_output_token";
    private static final String CHAT_BATCH_INPUT = "input_token_batch";
    private static final String CHAT_BATCH_OUTPUT = "output_token_batch";
    private static final String CHAT_BATCH_CHAT_INPUT = "input_token_batch_chat";
    private static final String CHAT_BATCH_CHAT_OUTPUT = "output_token_batch_chat";
    private static final String EMBEDDING_TOKEN = "embedding_token";
    private static final String EMBEDDING_TOKEN_BATCH = "embedding_token_batch";

    private static final Set<String> CHAT_REALTIME = Set.of(
            INPUT_TOKEN, OUTPUT_TOKEN, CACHE_HIT_IMPLICIT, CACHE_HIT_EXPLICIT,
            CACHE_WRITE_5M, CACHE_WRITE_1H, THINKING_OUTPUT);
    private static final Set<String> CHAT_BATCH_TYPES = Set.of(CHAT_BATCH_INPUT, CHAT_BATCH_OUTPUT,
            CHAT_BATCH_CHAT_INPUT, CHAT_BATCH_CHAT_OUTPUT);
    private static final Set<String> EMBEDDING_REALTIME = Set.of(EMBEDDING_TOKEN);
    private static final Set<String> EMBEDDING_BATCH_TYPES = Set.of(EMBEDDING_TOKEN_BATCH);
    private static final Set<String> RERANK_REALTIME = Set.of(EMBEDDING_TOKEN);
    private static final Set<String> DECISION_REALTIME = Set.of(INPUT_TOKEN);

    private static Set<String> realtimeFor(BillingProfile profile) {
        if (profile == null) return Set.of();
        return switch (profile) {
            case CHAT_TOKEN -> CHAT_REALTIME;
            case EMBEDDING_INPUT -> EMBEDDING_REALTIME;
            case RERANK_INPUT -> RERANK_REALTIME;
            case DECISION_INPUT -> DECISION_REALTIME;
            case UNKNOWN -> Set.of();
        };
    }

    private static Set<String> batchFor(BillingProfile profile) {
        if (profile == null) return Set.of();
        return switch (profile) {
            case CHAT_TOKEN -> CHAT_BATCH_TYPES;
            case EMBEDDING_INPUT -> EMBEDDING_BATCH_TYPES;
            case RERANK_INPUT, DECISION_INPUT, UNKNOWN -> Set.of();
        };
    }

    @Override
    public Optional<ProviderPriceInput> map(JsonNode pricesRaw, BillingProfile profile) {
        if (profile == null || profile == BillingProfile.UNKNOWN) return Optional.empty();
        if (pricesRaw == null || !pricesRaw.isArray() || pricesRaw.isEmpty()) return Optional.empty();
        if (!unknownTypes(pricesRaw, profile).isEmpty()) return Optional.empty();
        List<Range> ranges = new ArrayList<>();
        for (JsonNode rangeNode : pricesRaw) {
            if (!rangeNode.isObject()) return Optional.empty();
            JsonNode rangeName = rangeNode.path("range_name");
            JsonNode prices = rangeNode.path("prices");
            if (!rangeName.isTextual() || !prices.isArray()) return Optional.empty();
            ranges.add(new Range(rangeName.asText(), prices));
        }
        if (profile.inputOnly()) {
            return mapInputOnly(ranges, profile);
        }
        if (ranges.size() == 1 && "Default".equals(ranges.getFirst().name())) {
            RangeDims dims = parseRange(ranges.getFirst().prices());
            if (dims == null) return Optional.empty();
            return build(dims.base(), dims.peak(), List.of(), profile);
        }
        TreeMap<Long, RangeDims> tiers = new TreeMap<>();
        for (Range range : ranges) {
            Long upper = upperBound(range.name());
            if (upper == null) return Optional.empty();
            RangeDims dims = parseRange(range.prices());
            if (dims == null || dims.peak() != null || tiers.put(upper, dims) != null) {
                return Optional.empty();
            }
        }
        if (tiers.isEmpty()) return Optional.empty();
        BigDecimal thinking = null;
        List<TierInput> tierInputs = new ArrayList<>();
        Dims base = null;
        for (Map.Entry<Long, RangeDims> entry : tiers.entrySet()) {
            Dims dims = entry.getValue().base();
            if (dims.thinkingOutput() != null) {
                if (thinking == null) thinking = dims.thinkingOutput();
                else if (thinking.compareTo(dims.thinkingOutput()) != 0) return Optional.empty();
            }
            tierInputs.add(new TierInput(entry.getKey(), dims.inputUncached(), dims.cacheRead(),
                    dims.cacheWrite(), dims.output()));
            base = dims;
        }
        return Optional.of(new ProviderPriceInput(CURRENCY, PRICE_UNIT,
                priced(base.inputUncached()), priced(base.cacheRead()),
                priced(base.cacheWrite()), priced(base.output()), thinking, tierInputs, List.of(), profile));
    }

    /** 向量/重排：只接受 Default 单段、standard 时段，实时 embedding_token 映射输入；Batch 不进入平台价。 */
    private Optional<ProviderPriceInput> mapInputOnly(List<Range> ranges, BillingProfile profile) {
        if (ranges.size() != 1 || !"Default".equals(ranges.getFirst().name())) {
            return Optional.empty();
        }
        Map<String, BigDecimal> entries = new HashMap<>();
        for (JsonNode entry : ranges.getFirst().prices()) {
            if (!entry.isObject()) return Optional.empty();
            JsonNode typeNode = entry.path("type");
            JsonNode unitNode = entry.path("price_unit");
            if (!typeNode.isTextual() || !unitNode.isTextual()) return Optional.empty();
            if (!PRICE_UNIT.equals(unitNode.asText())) continue;
            String band = normalizeBand(entry.path("time_band"));
            if (!"standard".equals(band)) return Optional.empty();
            BigDecimal price = price(entry.path("price"));
            if (price == null) return Optional.empty();
            String type = typeNode.asText();
            if (!realtimeFor(profile).contains(type)) {
                continue; // Batch 类型（已由 batchUnsupportedTypes 报告）不进入实时价
            }
            entries.merge(type, price, (left, right) -> left.compareTo(right) >= 0 ? left : right);
        }
        String inputType = profile == BillingProfile.DECISION_INPUT ? INPUT_TOKEN : EMBEDDING_TOKEN;
        BigDecimal inputPrice = entries.get(inputType);
        if (inputPrice == null) return Optional.empty();
        return Optional.of(new ProviderPriceInput(CURRENCY, PRICE_UNIT,
                priced(inputPrice),
                new DimensionInput(PriceDimensionState.NOT_APPLICABLE, null),
                new DimensionInput(PriceDimensionState.NOT_APPLICABLE, null),
                new DimensionInput(PriceDimensionState.NOT_APPLICABLE, null),
                null, List.of(), List.of(), profile));
    }

    private Optional<ProviderPriceInput> build(Dims base, Dims peak, List<TierInput> tiers, BillingProfile profile) {
        if (peak != null && base.thinkingOutput() != null && peak.thinkingOutput() != null
                && base.thinkingOutput().compareTo(peak.thinkingOutput()) != 0) {
            // 思考模式输出价无法按忙闲时段分别承载，交运营补齐
            return Optional.empty();
        }
        BigDecimal thinking = base.thinkingOutput() != null ? base.thinkingOutput()
                : peak == null ? null : peak.thinkingOutput();
        List<TimeBandInput> bands = new ArrayList<>();
        if (peak != null) {
            bands.add(new TimeBandInput("忙时（上午）", MORNING_START, MORNING_END, PEAK_WEEKDAYS,
                    peak.inputUncached(), peak.cacheRead(), peak.cacheWrite(), peak.output()));
            bands.add(new TimeBandInput("忙时（下午）", AFTERNOON_START, AFTERNOON_END, PEAK_WEEKDAYS,
                    peak.inputUncached(), peak.cacheRead(), peak.cacheWrite(), peak.output()));
        }
        return Optional.of(new ProviderPriceInput(CURRENCY, PRICE_UNIT,
                priced(base.inputUncached()), priced(base.cacheRead()),
                priced(base.cacheWrite()), priced(base.output()), thinking, tiers, bands, profile));
    }

    @Override
    public List<String> unsupportedTypes(JsonNode pricesRaw, BillingProfile profile) {
        LinkedHashSet<String> result = new LinkedHashSet<>();
        result.addAll(batchUnsupportedTypes(pricesRaw, profile));
        result.addAll(unknownTypes(pricesRaw, profile));
        return List.copyOf(result);
    }

    @Override
    public List<String> unknownTypes(JsonNode pricesRaw, BillingProfile profile) {
        Set<String> known = new LinkedHashSet<>(realtimeFor(profile));
        known.addAll(batchFor(profile));
        LinkedHashSet<String> unknown = new LinkedHashSet<>();
        for (String type : presentTypes(pricesRaw)) {
            if (!known.contains(type)) unknown.add(type);
        }
        return List.copyOf(unknown);
    }

    @Override
    public List<String> batchUnsupportedTypes(JsonNode pricesRaw, BillingProfile profile) {
        Set<String> batchTypes = batchFor(profile);
        LinkedHashSet<String> result = new LinkedHashSet<>();
        for (String type : presentTypes(pricesRaw)) {
            if (batchTypes.contains(type)) result.add(type);
        }
        return List.copyOf(result);
    }

    private static List<String> presentTypes(JsonNode pricesRaw) {
        List<String> types = new ArrayList<>();
        if (pricesRaw == null || !pricesRaw.isArray()) return types;
        for (JsonNode range : pricesRaw) {
            JsonNode prices = range.path("prices");
            if (!prices.isArray()) continue;
            for (JsonNode entry : prices) {
                JsonNode type = entry.path("type");
                if (type.isTextual() && !type.asText().isBlank()) types.add(type.asText());
            }
        }
        return types;
    }

    private static DimensionInput priced(BigDecimal price) {
        return new DimensionInput(PriceDimensionState.PRICED, price);
    }

    /** 单段价目：standard 单组返回 base；offpeak/peak 两段返回 base=offpeak、peak=peak；结构异常返回 null。 */
    private static RangeDims parseRange(JsonNode priceNodes) {
        Map<String, Map<String, BigDecimal>> bands = new HashMap<>();
        for (JsonNode entry : priceNodes) {
            if (!entry.isObject()) return null;
            JsonNode typeNode = entry.path("type");
            JsonNode unitNode = entry.path("price_unit");
            if (!typeNode.isTextual() || !unitNode.isTextual()) return null;
            if (!PRICE_UNIT.equals(unitNode.asText())) continue;
            String band = normalizeBand(entry.path("time_band"));
            if (band == null) return null;
            BigDecimal price = price(entry.path("price"));
            if (price == null) return null;
            bands.computeIfAbsent(band, key -> new HashMap<>())
                    .merge(typeNode.asText(), price, DashScopePriceAdapter::max);
        }
        if (bands.isEmpty()) return null;
        if (bands.containsKey("standard") && !bands.containsKey("offpeak") && !bands.containsKey("peak")) {
            Dims dims = dims(bands.get("standard"));
            return dims == null ? null : new RangeDims(dims, null);
        }
        if (bands.containsKey("offpeak") && bands.containsKey("peak") && !bands.containsKey("standard")) {
            Dims offpeak = dims(bands.get("offpeak"));
            Dims peak = dims(bands.get("peak"));
            return offpeak == null || peak == null ? null : new RangeDims(offpeak, peak);
        }
        return null;
    }

    private static Dims dims(Map<String, BigDecimal> entries) {
        BigDecimal input = entries.get(INPUT_TOKEN);
        BigDecimal output = entries.get(OUTPUT_TOKEN);
        if (input == null || output == null) return null;
        BigDecimal cacheRead = max(entries.get(CACHE_HIT_IMPLICIT), entries.get(CACHE_HIT_EXPLICIT));
        BigDecimal cacheWrite = max(entries.get(CACHE_WRITE_5M), entries.get(CACHE_WRITE_1H));
        return new Dims(input, cacheRead, cacheWrite, output, entries.get(THINKING_OUTPUT));
    }

    private static String normalizeBand(JsonNode node) {
        if (node == null || node.isMissingNode() || node.isNull()) return "standard";
        if (!node.isTextual()) return null;
        String value = node.asText().trim().toLowerCase(Locale.ROOT);
        return switch (value) {
            case "", "standard" -> "standard";
            case "offpeak", "peak" -> value;
            default -> null;
        };
    }

    private static BigDecimal price(JsonNode node) {
        try {
            BigDecimal value;
            if (node.isNumber()) value = node.decimalValue();
            else if (node.isTextual() && !node.asText().isBlank()) value = new BigDecimal(node.asText().trim());
            else return null;
            return value.signum() < 0 ? null : value;
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private static BigDecimal max(BigDecimal left, BigDecimal right) {
        if (left == null) return right == null ? BigDecimal.ZERO : right;
        if (right == null) return left;
        return left.compareTo(right) >= 0 ? left : right;
    }

    private static Long upperBound(String rangeName) {
        Matcher matcher = UPPER_BOUND.matcher(rangeName.trim().toLowerCase(Locale.ROOT));
        if (!matcher.find()) return null;
        try {
            long number = Long.parseLong(matcher.group(1));
            long multiplier = "m".equals(matcher.group(2)) ? 1_000_000L : 1_000L;
            long bound = number * multiplier;
            return bound > 0 ? bound : null;
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private record Range(String name, JsonNode prices) {}

    private record Dims(BigDecimal inputUncached, BigDecimal cacheRead, BigDecimal cacheWrite,
            BigDecimal output, BigDecimal thinkingOutput) {}

    private record RangeDims(Dims base, Dims peak) {}
}
