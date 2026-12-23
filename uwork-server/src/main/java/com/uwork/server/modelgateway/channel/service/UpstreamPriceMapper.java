package com.uwork.server.modelgateway.channel.service;

import com.uwork.server.commerce.model.PricingScheme;
import com.uwork.server.commerce.pricing.dto.ProviderPriceInput;
import com.uwork.server.commerce.pricing.dto.ProviderPriceInput.DimensionInput;
import com.uwork.server.commerce.pricing.dto.ProviderPriceInput.TierInput;
import com.uwork.server.commerce.pricing.dto.ProviderPriceInput.TimeBandInput;
import com.uwork.server.commerce.pricing.model.PriceDimensionState;
import com.uwork.server.commerce.pricing.service.ProviderPriceAdminService;
import java.math.BigDecimal;
import java.time.LocalTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.TreeMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import tools.jackson.databind.JsonNode;

/**
 * 百炼原生模型价目（prices_raw）→ 供应商原价输入映射（§5.4.1 / §6.5.5）。
 * 币种按百炼官方价目为 CNY、单位每百万 tokens；隐式/显式缓存命中取较高价，缓存写入取 5m/1h 较高价（单档保守口径）；
 * 上游价目缺项记 0（供应商不收该维度）；Batch 与未登记类型不纳入计费；无法表达的价目结构返回 empty 交运营补齐。
 */
public final class UpstreamPriceMapper {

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

    private UpstreamPriceMapper() {}

    /** 无法映射（非 tokens 计价、结构未登记、阶梯与思考差价无法承载等）返回 empty。 */
    public static Optional<ProviderPriceInput> map(JsonNode pricesRaw) {
        return map(pricesRaw, PricingScheme.TOKEN_FOUR_DIM);
    }

    /** 按计价形态映射：输入单向仅接受单一标准段含 input_token；四维沿用原规则。 */
    public static Optional<ProviderPriceInput> map(JsonNode pricesRaw, PricingScheme scheme) {
        if (scheme == PricingScheme.INPUT_TOKEN_ONLY) {
            return mapInputOnly(pricesRaw);
        }
        if (pricesRaw == null || !pricesRaw.isArray() || pricesRaw.isEmpty()) {
            return Optional.empty();
        }
        List<Range> ranges = new ArrayList<>();
        for (JsonNode rangeNode : pricesRaw) {
            if (!rangeNode.isObject()) return Optional.empty();
            JsonNode rangeName = rangeNode.path("range_name");
            JsonNode prices = rangeNode.path("prices");
            if (!rangeName.isTextual() || !prices.isArray()) return Optional.empty();
            ranges.add(new Range(rangeName.asText(), prices));
        }
        if (ranges.size() == 1 && "Default".equals(ranges.getFirst().name())) {
            RangeDims dims = parseRange(ranges.getFirst().prices());
            if (dims == null) return Optional.empty();
            return build(dims.base(), dims.peak(), List.of());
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
                priced(base.cacheWrite()), priced(base.output()), thinking, tierInputs, List.of()));
    }

    /** 输入单向：仅接受单一标准价目段（range_name=Default 或仅 standard band）且含 input_token，其余场景返回 empty。 */
    private static Optional<ProviderPriceInput> mapInputOnly(JsonNode pricesRaw) {
        if (pricesRaw == null || !pricesRaw.isArray() || pricesRaw.size() != 1) {
            return Optional.empty();
        }
        JsonNode range = pricesRaw.get(0);
        if (!range.isObject()) return Optional.empty();
        JsonNode rangeName = range.path("range_name");
        JsonNode prices = range.path("prices");
        if (!rangeName.isTextual() || !prices.isArray() || prices.isEmpty()) return Optional.empty();
        BigDecimal input = null;
        for (JsonNode entry : prices) {
            if (!entry.isObject()) return Optional.empty();
            JsonNode typeNode = entry.path("type");
            JsonNode unitNode = entry.path("price_unit");
            if (!typeNode.isTextual() || !unitNode.isTextual()) return Optional.empty();
            String band = normalizeBand(entry.path("time_band"));
            if (!"standard".equals(band)) return Optional.empty();
            boolean inputToken = INPUT_TOKEN.equals(typeNode.asText());
            if (!PRICE_UNIT.equals(unitNode.asText())) {
                if (inputToken) return Optional.empty();
                continue;
            }
            BigDecimal value = price(entry.path("price"));
            if (value == null) return Optional.empty();
            if (inputToken) {
                input = input == null ? value : max(input, value);
            }
        }
        if (input == null) return Optional.empty();
        DimensionInput declaredFree = new DimensionInput(PriceDimensionState.DECLARED_FREE, null);
        return Optional.of(new ProviderPriceInput(CURRENCY, PRICE_UNIT,
                priced(input), declaredFree, declaredFree, declaredFree, null, List.of(), List.of()));
    }

    private static Optional<ProviderPriceInput> build(Dims base, Dims peak, List<TierInput> tiers) {
        if (peak != null && base.thinkingOutput() != null && peak.thinkingOutput() != null
                && base.thinkingOutput().compareTo(peak.thinkingOutput()) != 0) {
            // 思考模式输出价无法按忙闲时段分别承载，交运营补齐
            return Optional.empty();
        }
        BigDecimal thinking = base.thinkingOutput() != null ? base.thinkingOutput() : peak == null ? null : peak.thinkingOutput();
        List<TimeBandInput> bands = new ArrayList<>();
        if (peak != null) {
            bands.add(new TimeBandInput("忙时（上午）", MORNING_START, MORNING_END, PEAK_WEEKDAYS,
                    peak.inputUncached(), peak.cacheRead(), peak.cacheWrite(), peak.output()));
            bands.add(new TimeBandInput("忙时（下午）", AFTERNOON_START, AFTERNOON_END, PEAK_WEEKDAYS,
                    peak.inputUncached(), peak.cacheRead(), peak.cacheWrite(), peak.output()));
        }
        return Optional.of(new ProviderPriceInput(CURRENCY, PRICE_UNIT,
                priced(base.inputUncached()), priced(base.cacheRead()),
                priced(base.cacheWrite()), priced(base.output()), thinking, tiers, bands));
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
                    .merge(typeNode.asText(), price, UpstreamPriceMapper::max);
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
