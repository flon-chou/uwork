package com.uwork.server.commerce.pricing.service;

import com.uwork.server.commerce.pricing.dao.PriceRepository;
import com.uwork.server.commerce.pricing.model.PriceBandDO;
import com.uwork.server.commerce.pricing.model.PriceDO;
import com.uwork.server.commerce.pricing.model.ProviderPriceDO;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.springframework.stereotype.Service;

/**
 * 价格只读查询门面（包结构整改 T5：控制器不直用仓库）；转发生效价/分时带/预告价查询。
 */
@Service
public class PriceQueryService {

    private final PriceRepository prices;

    public PriceQueryService(PriceRepository prices) {
        this.prices = prices;
    }

    /** 模型生效价（无生效返回 empty）。 */
    public Optional<PriceDO> findEffective(String modelId, Instant at) {
        return prices.findEffective(modelId, at);
    }

    /** 全部生效价。 */
    public List<PriceDO> listEffective(Instant at) {
        return prices.listEffective(at);
    }

    /** 生效价命中的分时带。 */
    public List<PriceBandDO> listEffectiveBands(String modelId, int rateVersion, Instant at) {
        return prices.listEffectiveBands(modelId, rateVersion, at);
    }

    /** 下一档预告价（生效价时间轴）。 */
    public Optional<PriceDO> findNextUpcoming(String modelId, Instant at) {
        return prices.findNextUpcoming(modelId, at);
    }

    /** 现行与预告供应商成本价。 */
    public List<ProviderPriceDO> listCurrentAndUpcomingProviderPrices(String modelId, Instant at) {
        return prices.listCurrentAndUpcomingProviderPrices(modelId, at);
    }

    /** 预告窗口内价格（公开面预告视图）。 */
    public List<PriceDO> listUpcoming(Instant now, Instant until) {
        return prices.listUpcoming(now, until);
    }
}
