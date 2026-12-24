package com.uwork.server.modelgateway.channel.service;

import com.uwork.server.commerce.pricing.dao.ExchangeRatioRepository;
import com.uwork.server.commerce.pricing.dao.PriceModelRepository;
import com.uwork.server.commerce.pricing.dto.ProviderPriceInput;
import com.uwork.server.commerce.pricing.dto.ProviderPriceInput.DimensionInput;
import com.uwork.server.commerce.pricing.dto.ProviderPriceInput.TierInput;
import com.uwork.server.commerce.pricing.dto.ProviderPriceInput.TimeBandInput;
import com.uwork.server.commerce.pricing.model.ModelPriceVersionDO;
import com.uwork.server.commerce.pricing.model.ProviderPriceVersionDO;
import com.uwork.server.commerce.pricing.service.ModelPriceAdminService;
import com.uwork.server.commerce.pricing.service.PriceModelQueryService;
import com.uwork.server.commerce.pricing.service.ProviderPriceAdminService;
import com.uwork.server.common.BillingProfile;
import com.uwork.server.modelgateway.adapter.service.ModelDescriptorResolver;
import com.uwork.server.common.AuditPort;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.ClockHolder;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * 上游原价同步：添加模型时按快照 prices_raw 自动发布供应商原价版本；
 * 重新同步差异按「运营维护过的维度不被覆盖」合并（与最近一次上游映射比对推出运营改动，不记录来源）；
 * 确认后生成新原价版本，版本化与生效区间沿用现有价格版本体系。
 */
@Service
public class UpstreamPriceSyncService {

    private final PriceModelRepository repository;
    private final ExchangeRatioRepository exchangeRatios;
    private final ProviderPriceAdminService providerPrices;
    private final PriceModelQueryService priceQuery;
    private final ModelPriceAdminService modelPrices;
    private final ClockHolder clock;
    private final ObjectMapper mapper;
    private final ProviderPriceAdapter priceAdapter;
    private final ModelDescriptorResolver descriptors;
    private final AuditPort audit;

    @Autowired
    public UpstreamPriceSyncService(PriceModelRepository repository,
            ExchangeRatioRepository exchangeRatios,
            ProviderPriceAdminService providerPrices,
            PriceModelQueryService priceQuery, ModelPriceAdminService modelPrices, ClockHolder clock,
            ObjectMapper mapper, ProviderPriceAdapter priceAdapter,
            ModelDescriptorResolver descriptors, AuditPort audit) {
        this.repository = repository;
        this.exchangeRatios = exchangeRatios;
        this.providerPrices = providerPrices;
        this.priceQuery = priceQuery;
        this.modelPrices = modelPrices;
        this.clock = clock;
        this.mapper = mapper;
        this.priceAdapter = priceAdapter;
        this.descriptors = descriptors;
        this.audit = audit;
    }

    /** 重新同步价格差异（before 为当前最新原价摘要或 null，after 为合并后的新原价摘要；含未接入/未知类型报告）。 */
    public record PriceChange(boolean changed, boolean operatorMaintained, JsonNode before, JsonNode after,
            List<String> unsupportedPriceTypes, List<String> batchUnsupportedTypes) {}

    private BillingProfile profileOf(String modelId) {
        return descriptors.resolve(modelId).billingProfile();
    }

    /** 未知价格 type 显式失败并列出未知项，不发布价格版本。 */
    private void requireNoUnknownTypes(String modelId, JsonNode pricesRaw, BillingProfile profile) {
        List<String> unknown = priceAdapter.unknownTypes(pricesRaw, profile);
        if (!unknown.isEmpty()) {
            throw new ApiException(ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST,
                    "模型 " + modelId + " 上游价目含未登记价格类型：" + String.join(",", unknown))
                    .withProperty("model_id", modelId)
                    .withProperty("unknown_price_types", unknown);
        }
    }

    private Optional<ProviderPriceInput> mapPrices(JsonNode pricesRaw, BillingProfile profile) {
        if (profile == BillingProfile.UNKNOWN) return Optional.empty();
        return priceAdapter.map(pricesRaw, profile);
    }

    private void recordSyncReport(String modelId, String stage, JsonNode pricesRaw, BillingProfile profile) {
        if (audit == null || profile == BillingProfile.UNKNOWN) return;
        List<String> unsupported = priceAdapter.unsupportedTypes(pricesRaw, profile);
        List<String> batch = priceAdapter.batchUnsupportedTypes(pricesRaw, profile);
        if (unsupported.isEmpty() && batch.isEmpty()) return;
        audit.write("admin.channel.models.price_sync", "model_channel", modelId, null,
                Map.of("stage", stage,
                        "unsupported_price_types", unsupported,
                        "batch_unsupported", batch));
    }

    /** 添加模型时自动发布原价：已有原价版本（手工维护或历史残留）不覆盖；未知 type 显式失败；无法映射返回 false。 */
    public boolean publishFromSnapshot(String modelId, JsonNode pricesRaw) {
        BillingProfile profile = profileOf(modelId);
        if (profile == BillingProfile.UNKNOWN) {
            return false; // 未知模型不得回退 chat 或猜测计价形态
        }
        requireNoUnknownTypes(modelId, pricesRaw, profile);
        if (repository.findLatestProviderPrice(modelId).isPresent()) {
            return false;
        }
        Optional<ProviderPriceInput> mapped = mapPrices(pricesRaw, profile);
        if (mapped.isEmpty()) {
            return false;
        }
        ProviderPriceAdminService.validate(modelId, mapped.get());
        providerPrices.publish(modelId, mapped.get());
        recordSyncReport(modelId, "add", pricesRaw, profile);
        return true;
    }

    /** 计算重新同步的价格差异；未知 type 显式失败；候选人价目无法映射时不生成价格差异。 */
    public Optional<PriceChange> change(String modelId, JsonNode currentSnapshotPricesRaw,
            JsonNode candidatePricesRaw) {
        BillingProfile profile = profileOf(modelId);
        if (profile == BillingProfile.UNKNOWN) {
            return Optional.empty();
        }
        requireNoUnknownTypes(modelId, candidatePricesRaw, profile);
        Optional<ProviderPriceInput> next = mapPrices(candidatePricesRaw, profile);
        if (next.isEmpty()) {
            return Optional.empty();
        }
        ProviderPriceInput current = currentInput(modelId, profile);
        ProviderPriceInput lastMapped = mapPrices(currentSnapshotPricesRaw, profile).orElse(null);
        Merge merge = merge(next.get(), current, lastMapped);
        JsonNode before = current == null ? mapper.nullNode() : summary(current);
        JsonNode after = summary(merge.input());
        List<String> unsupported = priceAdapter.unsupportedTypes(candidatePricesRaw, profile);
        List<String> batch = priceAdapter.batchUnsupportedTypes(candidatePricesRaw, profile);
        recordSyncReport(modelId, "resync_diff", candidatePricesRaw, profile);
        return Optional.of(new PriceChange(!sameValue(before, after), merge.operatorMaintained(),
                before, after, unsupported, batch));
    }

    /** 当前最新原价摘要（无原价版本时为 null 节点）；确认前作差异过期校验。 */
    public JsonNode currentSummary(String modelId) {
        BillingProfile profile = profileOf(modelId);
        ProviderPriceInput current = currentInput(modelId, profile);
        return current == null ? mapper.nullNode() : summary(current);
    }

    /**
     * 确认应用：按当前库状态重算合并（运营维护维度保留）并发布新原价版本；
     * 若模型已有平台价版本，同步按原系数/当前平台兑换比例/最低计费发布新平台价版本（价格变化生效于后续调用）；
     * 平台兑换比例未设置时整体拒绝且不写入（EXCHANGE_RATIO_UNSET）。
     */
    public void publishConfirmed(String modelId, JsonNode currentSnapshotPricesRaw, JsonNode candidatePricesRaw) {
        BillingProfile profile = profileOf(modelId);
        if (profile == BillingProfile.UNKNOWN) {
            throw new ApiException(ApiError.MODEL_NOT_READY, HttpStatus.CONFLICT,
                    "模型计价形态未知（模型描述 purpose/billing_profile 未确定）：" + modelId);
        }
        requireNoUnknownTypes(modelId, candidatePricesRaw, profile);
        Optional<ProviderPriceInput> next = mapPrices(candidatePricesRaw, profile);
        if (next.isEmpty()) {
            throw new IllegalArgumentException("上游原价无法映射：" + modelId);
        }
        ProviderPriceInput current = currentInput(modelId, profile);
        ProviderPriceInput lastMapped = mapPrices(currentSnapshotPricesRaw, profile).orElse(null);
        Merge merge = merge(next.get(), current, lastMapped);
        ProviderPriceAdminService.validate(modelId, merge.input());
        Optional<ModelPriceVersionDO> platform = priceQuery.findLatestModelPrice(modelId);
        BigDecimal exchangeRatio = null;
        if (platform.isPresent()) {
            exchangeRatio = exchangeRatios.findLatest()
                    .map(row -> row.ratio())
                    .orElseThrow(() -> new ApiException(
                            ApiError.EXCHANGE_RATIO_UNSET,
                            HttpStatus.CONFLICT,
                            "平台兑换比例未设置，请先在系统设置「计费设置」维护"));
        }
        providerPrices.publish(modelId, merge.input());
        recordSyncReport(modelId, "confirm", candidatePricesRaw, profile);
        if (platform.isPresent()) {
            ModelPriceVersionDO existing = platform.get();
            Instant effectiveFrom = clock.now();
            Optional<Instant> maxEffectiveFrom = repository.findMaxModelPriceEffectiveFrom(modelId);
            if (maxEffectiveFrom.isPresent() && !effectiveFrom.isAfter(maxEffectiveFrom.get())) {
                effectiveFrom = maxEffectiveFrom.get().plusMillis(1);
            }
            modelPrices.publishWithRatio(modelId, existing.coefficient(), exchangeRatio,
                    existing.minChargeCredits() == null ? BigDecimal.ZERO : existing.minChargeCredits(),
                    effectiveFrom);
        }
    }

    private record Merge(ProviderPriceInput input, boolean operatorMaintained) {}

    private Merge merge(ProviderPriceInput next, ProviderPriceInput current, ProviderPriceInput lastMapped) {
        if (current == null) {
            return new Merge(next, false);
        }
        if (lastMapped == null) {
            return new Merge(current, true);
        }
        boolean[] maintained = {false};
        DimensionInput inputUncached = mergeDim(
                next.inputUncached(), current.inputUncached(), lastMapped.inputUncached(), maintained);
        DimensionInput cacheRead = mergeDim(
                next.cacheRead(), current.cacheRead(), lastMapped.cacheRead(), maintained);
        DimensionInput cacheWrite = mergeDim(
                next.cacheWrite(), current.cacheWrite(), lastMapped.cacheWrite(), maintained);
        DimensionInput output = mergeDim(
                next.output(), current.output(), lastMapped.output(), maintained);
        BigDecimal thinking = mergeScalar(next.thinkingOutputPrice(), current.thinkingOutputPrice(),
                lastMapped.thinkingOutputPrice(), maintained);
        boolean tiersMaintained = !sameTiers(current.tiers(), lastMapped.tiers());
        if (tiersMaintained) maintained[0] = true;
        boolean bandsMaintained = !sameBands(current.timeBands(), lastMapped.timeBands());
        if (bandsMaintained) maintained[0] = true;
        ProviderPriceInput merged = new ProviderPriceInput(next.currency(), next.priceUnit(),
                inputUncached, cacheRead, cacheWrite, output, thinking,
                tiersMaintained ? current.tiers() : next.tiers(),
                bandsMaintained ? current.timeBands() : next.timeBands(),
                next.billingProfile());
        return new Merge(merged, maintained[0]);
    }

    private static DimensionInput mergeDim(DimensionInput next, DimensionInput current, DimensionInput lastMapped,
            boolean[] maintained) {
        if (!sameDim(current, lastMapped)) {
            maintained[0] = true;
            return current;
        }
        return next;
    }

    private static BigDecimal mergeScalar(BigDecimal next, BigDecimal current, BigDecimal lastMapped,
            boolean[] maintained) {
        if (!samePrice(current, lastMapped)) {
            maintained[0] = true;
            return current;
        }
        return next;
    }

    private static boolean sameDim(DimensionInput left, DimensionInput right) {
        return left.state() == right.state() && samePrice(left.price(), right.price());
    }

    private static boolean samePrice(BigDecimal left, BigDecimal right) {
        if (left == null || right == null) {
            return left == right;
        }
        return left.compareTo(right) == 0;
    }

    private static boolean sameTiers(List<TierInput> left, List<TierInput> right) {
        if (left.size() != right.size()) return false;
        for (int i = 0; i < left.size(); i++) {
            TierInput a = left.get(i);
            TierInput b = right.get(i);
            if (a.upToInputTokens() != b.upToInputTokens()
                    || !samePrice(a.inputUncachedPrice(), b.inputUncachedPrice())
                    || !samePrice(a.cacheReadPrice(), b.cacheReadPrice())
                    || !samePrice(a.cacheWritePrice(), b.cacheWritePrice())
                    || !samePrice(a.outputPrice(), b.outputPrice())) {
                return false;
            }
        }
        return true;
    }

    private static boolean sameBands(List<TimeBandInput> left, List<TimeBandInput> right) {
        if (left.size() != right.size()) return false;
        for (int i = 0; i < left.size(); i++) {
            TimeBandInput a = left.get(i);
            TimeBandInput b = right.get(i);
            if (!Objects.equals(a.bandName(), b.bandName())
                    || !Objects.equals(a.bandStart(), b.bandStart())
                    || !Objects.equals(a.bandEnd(), b.bandEnd())
                    || !Objects.equals(a.weekdays(), b.weekdays())
                    || !samePrice(a.inputUncachedPrice(), b.inputUncachedPrice())
                    || !samePrice(a.cacheReadPrice(), b.cacheReadPrice())
                    || !samePrice(a.cacheWritePrice(), b.cacheWritePrice())
                    || !samePrice(a.outputPrice(), b.outputPrice())) {
                return false;
            }
        }
        return true;
    }

    private ProviderPriceInput currentInput(String modelId, BillingProfile profile) {
        Optional<ProviderPriceVersionDO> latest = repository.findLatestProviderPrice(modelId);
        if (latest.isEmpty()) {
            return null;
        }
        ProviderPriceVersionDO version = latest.get();
        List<TierInput> tiers = repository.findTiers(modelId, version.rateVersion()).stream()
                .map(tier -> new TierInput(tier.upToInputTokens(), tier.inputUncachedPrice(),
                        tier.cacheReadPrice(), tier.cacheWritePrice(), tier.outputPrice()))
                .toList();
        List<TimeBandInput> bands = repository.findTimeBands(modelId, version.rateVersion()).stream()
                .map(band -> new TimeBandInput(band.bandName(), band.bandStart(), band.bandEnd(),
                        band.weekdays(), band.inputUncachedPrice(), band.cacheReadPrice(),
                        band.cacheWritePrice(), band.outputPrice()))
                .toList();
        return new ProviderPriceInput(version.currency(), version.priceUnit(),
                new DimensionInput(version.inputUncachedState(), version.inputUncachedPrice()),
                new DimensionInput(version.cacheReadState(), version.cacheReadPrice()),
                new DimensionInput(version.cacheWriteState(), version.cacheWritePrice()),
                new DimensionInput(version.outputState(), version.outputPrice()),
                version.thinkingOutputPrice(), tiers, bands,
                version.billingProfile() == BillingProfile.UNKNOWN ? profile : version.billingProfile());
    }

    /** 原价摘要（字符串化数值，避免 DECIMAL 标度差异导致相等性误判；供差异展示与过期校验）。 */
    public JsonNode summary(ProviderPriceInput input) {
        ObjectNode node = mapper.createObjectNode();
        node.put("currency", input.currency());
        node.put("price_unit", input.priceUnit());
        node.put("billing_profile", input.billingProfile().code());
        node.set("input_uncached", dimSummary(input.inputUncached()));
        node.set("cache_read", dimSummary(input.cacheRead()));
        node.set("cache_write", dimSummary(input.cacheWrite()));
        node.set("output", dimSummary(input.output()));
        if (input.thinkingOutputPrice() == null) {
            node.putNull("thinking_output_price");
        } else {
            node.put("thinking_output_price", plain(input.thinkingOutputPrice()));
        }
        ArrayNode tiers = node.putArray("tiers");
        for (TierInput tier : input.tiers()) {
            ObjectNode item = tiers.addObject();
            item.put("up_to_input_tokens", tier.upToInputTokens());
            item.put("input_uncached_price", plain(tier.inputUncachedPrice()));
            item.put("cache_read_price", plain(tier.cacheReadPrice()));
            item.put("cache_write_price", plain(tier.cacheWritePrice()));
            item.put("output_price", plain(tier.outputPrice()));
        }
        ArrayNode bands = node.putArray("time_bands");
        for (TimeBandInput band : input.timeBands()) {
            ObjectNode item = bands.addObject();
            item.put("band_name", band.bandName());
            item.put("band_start", band.bandStart().toString());
            item.put("band_end", band.bandEnd().toString());
            ArrayNode weekdays = item.putArray("weekdays");
            for (Integer day : band.weekdays()) weekdays.add(day);
            item.put("input_uncached_price", plain(band.inputUncachedPrice()));
            item.put("cache_read_price", plain(band.cacheReadPrice()));
            item.put("cache_write_price", plain(band.cacheWritePrice()));
            item.put("output_price", plain(band.outputPrice()));
        }
        return node;
    }

    private ObjectNode dimSummary(DimensionInput dimension) {
        ObjectNode node = mapper.createObjectNode();
        node.put("state", dimension.state().code());
        if (dimension.price() == null) {
            node.putNull("price");
        } else {
            node.put("price", plain(dimension.price()));
        }
        return node;
    }

    private static String plain(BigDecimal value) {
        return value.stripTrailingZeros().toPlainString();
    }

    private boolean sameValue(JsonNode left, JsonNode right) {
        return mapper.readTree(left.toString()).equals(mapper.readTree(right.toString()));
    }
}
