package com.uwork.server.commerce.pricing.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.uwork.server.commerce.pricing.dto.DimensionPrices;
import java.math.BigDecimal;
import org.junit.jupiter.api.Test;

/** 参考结构单价公式与零价边界。 */
class ReferencePriceMaterializerTest {

    @Test
    void 参考结构单价_三比一输入输出返回绝对单价() {
        DimensionPrices prices = new DimensionPrices(
                new BigDecimal("0.1"), new BigDecimal("0.05"), BigDecimal.ZERO, BigDecimal.ZERO);

        assertThat(ReferencePriceMaterializer.referencePrice(prices))
                .isEqualByComparingTo(new BigDecimal("0.0875"));
    }

    @Test
    void 参考结构单价_四维价全零返回零() {
        DimensionPrices prices = new DimensionPrices(
                BigDecimal.ZERO, BigDecimal.ZERO, BigDecimal.ZERO, BigDecimal.ZERO);

        assertThat(ReferencePriceMaterializer.referencePrice(prices)).isEqualByComparingTo(BigDecimal.ZERO);
    }
}
