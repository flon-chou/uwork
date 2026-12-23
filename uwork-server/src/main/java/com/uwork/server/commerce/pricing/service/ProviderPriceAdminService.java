package com.uwork.server.commerce.pricing.service;

import com.uwork.server.commerce.model.ModelClassificationPort;
import com.uwork.server.commerce.model.PricingScheme;
import com.uwork.server.commerce.pricing.dao.PriceModelRepository;
import com.uwork.server.commerce.pricing.dto.ProviderPriceInput;
import com.uwork.server.commerce.pricing.model.PriceDimensionState;
import com.uwork.server.commerce.pricing.model.ProviderPriceTierDO;
import com.uwork.server.commerce.pricing.model.ProviderPriceTimeBandDO;
import com.uwork.server.commerce.pricing.model.ProviderPriceVersionDO;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.ShortId;
import java.math.BigDecimal;
import java.time.LocalTime;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 供应商原价版本管理：录入/更新即生成新原价版本，
 * 原价不记录来源；0 只表示真免费，missing 未提供不得视作免费，declared_free 显式声明不收费随版本落库。
 */
@Service
public class ProviderPriceAdminService {

    /** 受控原价单位唯一真源（§5.4.1）：平台价推导按每百万 token 口径，其它单位拒绝发布。 */
    public static final String SUPPORTED_PRICE_UNIT = "每百万tokens";

    private final PriceModelRepository repository;
    private final ModelClassificationPort classification;

    public ProviderPriceAdminService(PriceModelRepository repository, ModelClassificationPort classification) {
        this.repository = repository;
        this.classification = classification;
    }

    /** 录入或更新供应商原价版本：分配新的共享 rate_version（原价版本与平台价版本成对固化）。 */
    @Transactional
    public ProviderPriceVersionDO publish(String modelId, ProviderPriceInput input) {
        PricingScheme scheme = classification.classify(modelId).pricingScheme();
        ProviderPriceInput normalized = scheme == PricingScheme.INPUT_TOKEN_ONLY
                ? normalizeInputOnly(input)
                : input;
        validate(modelId, normalized);
        int rateVersion = repository.nextSharedRateVersion(modelId);
        ProviderPriceVersionDO row = toVersion(modelId, rateVersion, normalized);
        repository.insertProviderPrice(row);
        for (ProviderPriceInput.TierInput tier : safe(normalized.tiers())) {
            repository.insertTier(toTier(modelId, rateVersion, tier));
        }
        for (ProviderPriceInput.TimeBandInput band : safe(normalized.timeBands())) {
            repository.insertTimeBand(toBand(modelId, rateVersion, band));
        }
        return row;
    }

    /**
     * 输入单向模型（向量、重排）原价归一：仅输入维必填；缓存读/写、输出缺省或 declared_free 归一为
     * declared_free；思考输出价、阶梯与忙闲时段不适用，出现即拒绝。
     */
    public static ProviderPriceInput normalizeInputOnly(ProviderPriceInput input) {
        if (input == null) {
            return null;
        }
        if (input.thinkingOutputPrice() != null) {
            throw inputOnlyRejected("该模型按输入 tokens 计价，思考模式输出价不适用");
        }
        if (input.tiers() != null && !input.tiers().isEmpty()) {
            throw inputOnlyRejected("该模型按输入 tokens 计价，不支持阶梯价格");
        }
        if (input.timeBands() != null && !input.timeBands().isEmpty()) {
            throw inputOnlyRejected("该模型按输入 tokens 计价，不支持忙闲时段价格");
        }
        return new ProviderPriceInput(
                input.currency(),
                input.priceUnit(),
                input.inputUncached(),
                declaredFreeOrReject(input.cacheRead()),
                declaredFreeOrReject(input.cacheWrite()),
                declaredFreeOrReject(input.output()),
                null,
                List.of(),
                List.of());
    }

    private static ProviderPriceInput.DimensionInput declaredFreeOrReject(
            ProviderPriceInput.DimensionInput dimension) {
        if (dimension == null) {
            return new ProviderPriceInput.DimensionInput(PriceDimensionState.DECLARED_FREE, null);
        }
        if (dimension.state() == PriceDimensionState.DECLARED_FREE && dimension.price() == null) {
            return dimension;
        }
        throw inputOnlyRejected("该模型按输入 tokens 计价，不接受缓存/输出价格");
    }

    private static ApiException inputOnlyRejected(String detail) {
        return new ApiException(ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST, detail);
    }

    static ProviderPriceVersionDO toVersion(String modelId, int rateVersion, ProviderPriceInput input) {
        return new ProviderPriceVersionDO(ShortId.next(), modelId, rateVersion,
                input.currency().trim(), input.priceUnit().trim(),
                input.inputUncached().state(), input.inputUncached().price(),
                input.cacheRead().state(), input.cacheRead().price(),
                input.cacheWrite().state(), input.cacheWrite().price(),
                input.output().state(), input.output().price(),
                input.thinkingOutputPrice());
    }

    static ProviderPriceTierDO toTier(String modelId, int rateVersion, ProviderPriceInput.TierInput tier) {
        return new ProviderPriceTierDO(ShortId.next(), modelId, rateVersion, tier.upToInputTokens(),
                tier.inputUncachedPrice(), tier.cacheReadPrice(), tier.cacheWritePrice(), tier.outputPrice());
    }

    static ProviderPriceTimeBandDO toBand(String modelId, int rateVersion, ProviderPriceInput.TimeBandInput band) {
        return new ProviderPriceTimeBandDO(ShortId.next(), modelId, rateVersion, band.bandName().trim(),
                band.bandStart(), band.bandEnd(), List.copyOf(band.weekdays()),
                band.inputUncachedPrice(), band.cacheReadPrice(), band.cacheWritePrice(), band.outputPrice());
    }

    /** 供应商原价版本校验（不触碰数据库）：三态与 0、币种/单位、阶梯、忙闲时段。 */
    public static void validate(String modelId, ProviderPriceInput input) {
        if (modelId == null || modelId.isBlank()) throw new IllegalArgumentException("model_id 必须是非空字符串");
        if (input == null) throw new IllegalArgumentException("原价录入不能为空");
        String currency = input.currency();
        if (currency == null || !currency.trim().matches("[A-Z]{3}")) {
            throw new IllegalArgumentException("currency 必须是三位大写真实币种代码");
        }
        if (!SUPPORTED_PRICE_UNIT.equals(input.priceUnit())) {
            throw new ApiException(
                    ApiError.GATEWAY_PARAM_REJECTED,
                    HttpStatus.BAD_REQUEST,
                    "price_unit 当前仅支持 " + SUPPORTED_PRICE_UNIT);
        }
        validateDimension("input_uncached", input.inputUncached());
        validateDimension("cache_read", input.cacheRead());
        validateDimension("cache_write", input.cacheWrite());
        validateDimension("output", input.output());
        if (input.thinkingOutputPrice() != null && input.thinkingOutputPrice().signum() < 0) {
            throw new IllegalArgumentException("思考模式输出价不能为负");
        }
        Set<Long> limits = new HashSet<>();
        for (ProviderPriceInput.TierInput tier : safe(input.tiers())) {
            if (tier == null || tier.upToInputTokens() <= 0) throw new IllegalArgumentException("阶梯 up_to_input_tokens 必须为正");
            if (!limits.add(tier.upToInputTokens())) throw new IllegalArgumentException("阶梯 up_to_input_tokens 不得重复");
            requireNonNegative("阶梯原价", tier.inputUncachedPrice());
            requireNonNegative("阶梯原价", tier.cacheReadPrice());
            requireNonNegative("阶梯原价", tier.cacheWritePrice());
            requireNonNegative("阶梯原价", tier.outputPrice());
        }
        List<ProviderPriceInput.TimeBandInput> bands = safe(input.timeBands());
        for (ProviderPriceInput.TimeBandInput band : bands) {
            if (band == null || band.bandName() == null || band.bandName().isBlank()) {
                throw new IllegalArgumentException("忙闲时段 band_name 必填");
            }
            if (band.bandStart() == null || band.bandEnd() == null) throw new IllegalArgumentException("忙闲时段起止必填");
            if (band.bandStart().equals(band.bandEnd())) {
                throw new IllegalArgumentException("忙闲时段起止不能相同（不按全天处理）");
            }
            if (band.weekdays() == null || band.weekdays().stream().anyMatch(d -> d == null || d < 1 || d > 7)
                    || new HashSet<>(band.weekdays()).size() != band.weekdays().size()) {
                throw new IllegalArgumentException("忙闲时段 weekdays 仅允许 1..7 且不重复");
            }
            requireNonNegative("时段原价", band.inputUncachedPrice());
            requireNonNegative("时段原价", band.cacheReadPrice());
            requireNonNegative("时段原价", band.cacheWritePrice());
            requireNonNegative("时段原价", band.outputPrice());
        }
        assertNoOverlap(bands);
    }

    private static void validateDimension(String name, ProviderPriceInput.DimensionInput dimension) {
        if (dimension == null || dimension.state() == null) {
            throw new IllegalArgumentException(name + " 维度状态必填（priced/missing/declared_free）");
        }
        PriceDimensionState state = dimension.state();
        if (state == PriceDimensionState.PRICED) {
            if (dimension.price() == null || dimension.price().signum() < 0) {
                throw new IllegalArgumentException(name + " 有价维度必须提供非负原价（0 仅表示真免费）");
            }
        } else if (dimension.price() != null) {
            throw new IllegalArgumentException(name + " 未提供或显式不收费时不得提供单价");
        }
    }

    private static void requireNonNegative(String label, BigDecimal value) {
        if (value == null || value.signum() < 0) throw new IllegalArgumentException(label + " 必须是非负数值");
    }

    /** 忙闲时段不得重叠（按北京时间时刻展平到分钟；weekdays 空按每天；起止相同已在录入校验拒绝，不按全天处理）。 */
    private static void assertNoOverlap(List<ProviderPriceInput.TimeBandInput> bands) {
        List<int[]> slots = new ArrayList<>();
        for (ProviderPriceInput.TimeBandInput band : bands) {
            List<Integer> days = band.weekdays().isEmpty() ? List.of(1, 2, 3, 4, 5, 6, 7) : band.weekdays();
            for (int[] piece : expand(band.bandStart(), band.bandEnd())) {
                for (int day : days) {
                    for (int j = 0; j < slots.size(); j++) {
                        int[] other = slots.get(j);
                        if (other[0] == day && piece[0] < other[2] && other[1] < piece[1]) {
                            throw new IllegalArgumentException("忙闲时段重叠：" + band.bandName());
                        }
                    }
                    slots.add(new int[]{day, piece[0], piece[1]});
                }
            }
        }
    }

    private static List<int[]> expand(LocalTime start, LocalTime end) {
        int s = start.getHour() * 60 + start.getMinute();
        int e = end.getHour() * 60 + end.getMinute();
        if (s == e) throw new IllegalArgumentException("忙闲时段起止不能相同（不按全天处理）");
        if (s < e) return List.of(new int[]{s, e});
        List<int[]> pieces = new ArrayList<>();
        pieces.add(new int[]{s, 1440});
        if (e > 0) pieces.add(new int[]{0, e});
        return pieces;
    }

    private static <T> List<T> safe(List<T> values) {
        return values == null ? List.of() : values;
    }
}
