package com.uwork.server.commerce.pricing.service;

import com.uwork.server.commerce.pricing.dao.PriceModelRepository;
import com.uwork.server.commerce.pricing.dao.UsageProfileRepository;
import com.uwork.server.commerce.pricing.model.ModelPriceVersionDO;
import com.uwork.server.commerce.pricing.model.ProviderPriceTierDO;
import com.uwork.server.commerce.pricing.model.ProviderPriceTimeBandDO;
import com.uwork.server.commerce.pricing.model.ProviderPriceVersionDO;
import com.uwork.server.commerce.pricing.model.UsageProfile;
import com.uwork.server.commerce.pricing.model.UsageProfileView;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.springframework.stereotype.Service;

/** 价格读取服务：按模型与时刻取生效原价/平台价版本（含阶梯、时段）、预告与列表查询。 */
@Service
public class PriceModelQueryService {

    private final PriceModelRepository repository;
    private final UsageProfileRepository usageProfiles;

    public PriceModelQueryService(
            PriceModelRepository repository, UsageProfileRepository usageProfiles) {
        this.repository = repository;
        this.usageProfiles = usageProfiles;
    }

    /** 当前生效平台用量画像（公共价格接口下发相对消耗参考用；无行返回空，由调用方容错）。 */
    public Optional<UsageProfile> latestUsageProfile() {
        return usageProfiles.latest().map(UsageProfileView::profile);
    }

    /** 生效价格视图：同 rate_version 的平台价版本、原价版本、阶梯与忙闲时段；任一侧缺失时为空。 */
    public record EffectivePrice(
            ModelPriceVersionDO platformPrice,
            ProviderPriceVersionDO providerPrice,
            List<ProviderPriceTierDO> tiers,
            List<ProviderPriceTimeBandDO> timeBands) {}

    public Optional<EffectivePrice> effectiveAt(String modelId, Instant at) {
        Optional<ModelPriceVersionDO> platform = repository.findEffectiveModelPrice(modelId, at);
        if (platform.isEmpty()) return Optional.empty();
        int rateVersion = platform.get().rateVersion();
        return repository.findProviderPrice(modelId, rateVersion)
                .map(provider -> new EffectivePrice(platform.get(), provider,
                        repository.findTiers(modelId, rateVersion), repository.findTimeBands(modelId, rateVersion)));
    }

    public List<ModelPriceVersionDO> listEffective(Instant at) {
        return repository.listEffectiveModelPrices(at);
    }

    public Optional<ModelPriceVersionDO> findEffectiveModelPrice(String modelId, Instant at) {
        return repository.findEffectiveModelPrice(modelId, at);
    }

    public Optional<ModelPriceVersionDO> findLatestModelPrice(String modelId) {
        return repository.findLatestModelPrice(modelId);
    }

    public Optional<Instant> findMaxModelPriceEffectiveFrom(String modelId) {
        return repository.findMaxModelPriceEffectiveFrom(modelId);
    }

    public Optional<ModelPriceVersionDO> findNextUpcoming(String modelId, Instant at) {
        return repository.findNextUpcomingModelPrice(modelId, at);
    }

    public List<ModelPriceVersionDO> upcoming(String modelId, Instant fromExclusive, Instant toInclusive) {
        return repository.listUpcomingModelPrices(fromExclusive, toInclusive).stream()
                .filter(row -> row.modelId().equals(modelId)).toList();
    }

    public List<ModelPriceVersionDO> listUpcoming(Instant fromExclusive, Instant toInclusive) {
        return repository.listUpcomingModelPrices(fromExclusive, toInclusive);
    }

    public Optional<ProviderPriceVersionDO> providerPriceAt(String modelId, Instant at) {
        return repository.findEffectiveModelPrice(modelId, at)
                .flatMap(row -> repository.findProviderPrice(modelId, row.rateVersion()));
    }

    public Optional<ProviderPriceVersionDO> findLatestProviderPrice(String modelId) {
        return repository.findLatestProviderPrice(modelId);
    }

    public Optional<ProviderPriceVersionDO> findProviderPrice(String modelId, int rateVersion) {
        return repository.findProviderPrice(modelId, rateVersion);
    }

    public List<ProviderPriceTierDO> tiers(String modelId, int rateVersion) {
        return repository.findTiers(modelId, rateVersion);
    }

    public List<ProviderPriceTimeBandDO> timeBands(String modelId, int rateVersion) {
        return repository.findTimeBands(modelId, rateVersion);
    }

    public List<String> listModelIds() {
        return repository.listModelIds();
    }
}
