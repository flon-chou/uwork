package com.uwork.server.commerce.pricing.service;

import com.uwork.server.commerce.pricing.dao.ExchangeRatioRepository;
import com.uwork.server.commerce.pricing.dao.PriceModelRepository;
import com.uwork.server.commerce.pricing.model.ModelPriceVersionDO;
import com.uwork.server.commerce.pricing.model.ProviderPriceTierDO;
import com.uwork.server.commerce.pricing.model.ProviderPriceTimeBandDO;
import com.uwork.server.commerce.pricing.model.ProviderPriceVersionDO;
import com.uwork.server.common.BillingProfile;
import com.uwork.server.common.ModelDescriptorPort;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.ShortId;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 平台价版本管理。
 * 模型系数必填、无缺省值/全局默认；兑换比例取自平台级设置（system_exchange_ratio 当前版本）并冻结进价格版本，
 * 未设置时拒绝发布（EXCHANGE_RATIO_UNSET）；平台价只由原价 × 兑换比例 × 系数（积分/百万 token）推导，无手工录入入口；
 * 改原价（新原价版本）或改系数均生成新 rate_version，立即或指定时间生效，旧版本封口可回放。
 */
@Service
public class ModelPriceAdminService {

    private final PriceModelRepository repository;
    private final ExchangeRatioRepository exchangeRatios;
    private final ModelDescriptorPort descriptors;

    public ModelPriceAdminService(
            PriceModelRepository repository, ExchangeRatioRepository exchangeRatios,
            ModelDescriptorPort descriptors) {
        this.repository = repository;
        this.exchangeRatios = exchangeRatios;
        this.descriptors = descriptors;
    }

    /** 平台价版本必须携带模型描述的 billing_profile；unknown 拒绝发布（fail-closed）。 */
    private BillingProfile requireProfile(String modelId) {
        BillingProfile profile = descriptors.billingProfileOf(modelId);
        if (profile == null || profile == BillingProfile.UNKNOWN) {
            throw new ApiException(ApiError.MODEL_NOT_READY, HttpStatus.CONFLICT,
                    "模型计价形态未知（模型描述 purpose/billing_profile 未确定）：" + modelId);
        }
        return profile;
    }

    /**
     * 基于当前最新原价版本发布新平台价版本：兑换比例读取平台当前版本并冻结进新版本。
     * effectiveFrom 显式传入（立即生效传当前时刻，指定时间传未来时刻）。
     */
    @Transactional
    public ModelPriceVersionDO publish(String modelId, BigDecimal coefficient,
            BigDecimal minChargeCredits, Instant effectiveFrom) {
        BigDecimal exchangeRatio = exchangeRatios.findLatest()
                .map(row -> row.ratio())
                .orElseThrow(() -> new ApiException(
                        ApiError.EXCHANGE_RATIO_UNSET,
                        HttpStatus.CONFLICT,
                        "平台兑换比例未设置，请先在系统设置「计费设置」维护"));
        return publishWithRatio(modelId, coefficient, exchangeRatio, minChargeCredits, effectiveFrom);
    }

    /**
     * 按指定兑换比例发布平台价版本（比例变更平台级重估与上游原价同步确认复用）：
     * 最新原价版本尚无对应平台价版本时沿用其版本号；已有则复制原价版本/阶梯/时段到新共享版本（改系数场景）。
     */
    @Transactional
    public ModelPriceVersionDO publishWithRatio(String modelId, BigDecimal coefficient, BigDecimal exchangeRatio,
            BigDecimal minChargeCredits, Instant effectiveFrom) {
        if (modelId == null || modelId.isBlank()) throw new IllegalArgumentException("model_id 必须是非空字符串");
        PriceModelCalculator.requireCoefficient(coefficient);
        PriceModelCalculator.requireExchangeRatio(exchangeRatio);
        if (effectiveFrom == null) throw new IllegalArgumentException("生效时间必须显式指定（立即或指定时间）");
        Optional<Instant> maxEffectiveFrom = repository.findMaxModelPriceEffectiveFrom(modelId);
        if (maxEffectiveFrom.isPresent() && !effectiveFrom.isAfter(maxEffectiveFrom.get())) {
            throw new IllegalArgumentException(
                    "新生效时间必须严格晚于现有最新价格版本的生效时间：" + maxEffectiveFrom.get());
        }
        BigDecimal minCharge = minChargeCredits == null ? BigDecimal.ZERO : minChargeCredits;
        if (minCharge.signum() < 0) throw new IllegalArgumentException("最低计费不能为负");

        BillingProfile profile = requireProfile(modelId);
        ProviderPriceVersionDO provider = repository.findLatestProviderPrice(modelId)
                .orElseThrow(() -> new IllegalArgumentException("模型尚未录入供应商原价：" + modelId));
        if (provider.billingProfile() != BillingProfile.UNKNOWN && provider.billingProfile() != profile) {
            throw new ApiException(ApiError.MODEL_NOT_READY, HttpStatus.CONFLICT,
                    "供应商原价计价形态与模型描述不一致，请按当前描述重新发布原价：" + modelId);
        }
        int providerVersion = provider.rateVersion();
        boolean paired = repository.findModelPrice(modelId, providerVersion).isPresent();
        if (paired || provider.billingProfile() == BillingProfile.UNKNOWN) {
            // 改系数（原价版本已发布过平台价）：原价版本/阶梯/时段复制到新共享版本，再按新系数推导平台价；
            // 历史 NULL 形态原价版本不得进入生效价格对，同样复制到新共享版本并按当前描述固化形态
            List<ProviderPriceTierDO> tiers = repository.findTiers(modelId, providerVersion);
            List<ProviderPriceTimeBandDO> bands = repository.findTimeBands(modelId, providerVersion);
            int newVersion = repository.nextSharedRateVersion(modelId);
            ProviderPriceVersionDO copiedProvider = new ProviderPriceVersionDO(ShortId.next(), modelId, newVersion,
                    provider.currency(), provider.priceUnit(), profile,
                    provider.inputUncachedState(), provider.inputUncachedPrice(),
                    provider.cacheReadState(), provider.cacheReadPrice(),
                    provider.cacheWriteState(), provider.cacheWritePrice(),
                    provider.outputState(), provider.outputPrice(), provider.thinkingOutputPrice());
            repository.insertProviderPrice(copiedProvider);
            for (ProviderPriceTierDO tier : tiers) {
                repository.insertTier(new ProviderPriceTierDO(ShortId.next(), modelId, newVersion, tier.upToInputTokens(),
                        tier.inputUncachedPrice(), tier.cacheReadPrice(), tier.cacheWritePrice(), tier.outputPrice()));
            }
            for (ProviderPriceTimeBandDO band : bands) {
                repository.insertTimeBand(new ProviderPriceTimeBandDO(ShortId.next(), modelId, newVersion,
                        band.bandName(), band.bandStart(), band.bandEnd(), band.weekdays(),
                        band.inputUncachedPrice(), band.cacheReadPrice(), band.cacheWritePrice(), band.outputPrice()));
            }
            return insertVersion(modelId, copiedProvider, newVersion, profile, coefficient, exchangeRatio,
                    minCharge, effectiveFrom);
        }
        return insertVersion(modelId, provider, providerVersion, profile, coefficient, exchangeRatio,
                minCharge, effectiveFrom);
    }

    private ModelPriceVersionDO insertVersion(String modelId, ProviderPriceVersionDO provider, int rateVersion,
            BillingProfile profile, BigDecimal coefficient, BigDecimal exchangeRatio, BigDecimal minCharge,
            Instant effectiveFrom) {
        PriceModelCalculator.PlatformPrices platform =
                PriceModelCalculator.derivePlatformPrices(provider, profile, exchangeRatio, coefficient);
        repository.closeOpenModelVersions(modelId, effectiveFrom);
        ModelPriceVersionDO row = new ModelPriceVersionDO(ShortId.next(), modelId, rateVersion, profile,
                coefficient, exchangeRatio, platform.inputUncached(), platform.cacheRead(), platform.cacheWrite(),
                platform.output(), platform.thinkingOutput(), minCharge, effectiveFrom, null);
        repository.insertModelPrice(row);
        return row;
    }
}
