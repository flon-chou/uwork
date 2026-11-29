package com.uwork.server.commerce.pricing.service;

import com.uwork.server.commerce.pricing.dao.PriceRepository;
import com.uwork.server.commerce.pricing.service.TimeBandAdminService;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.uwork.server.platform.audit.OperatorAuditWriter;
import com.uwork.server.commerce.pricing.dao.PriceRepository.BandRow;
import com.uwork.server.commerce.pricing.dao.PriceRepository.PriceRow;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalTime;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.Test;

/** 分时价必须绑定生效时刻对应的价格版本，星期使用 ISO 1..7。 */
class TimeBandAdminServiceTest {

    private final PriceRepository prices = mock(PriceRepository.class);
    private final OperatorAuditWriter audit = mock(OperatorAuditWriter.class);
    private final TimeBandAdminService service =
            new TimeBandAdminService(prices, audit);

    @Test
    void resolvesFuturePriceVersionAndAcceptsSunday() {
        Instant effectiveFrom = Instant.parse("2026-12-06T00:00:00Z");
        when(prices.findEffective("model-a", effectiveFrom)).thenReturn(Optional.of(price(2, effectiveFrom)));

        BandRow row = service.publish(
                "model-a", LocalTime.of(9, 0), LocalTime.of(10, 0), List.of(7),
                "multiplier", new BigDecimal("0.8"), null, null, null, null,
                null, effectiveFrom, null);

        assertThat(row.rateVersion()).isEqualTo(2);
        assertThat(row.weekdays()).containsExactly(7);
        verify(prices).insertBand(row);
    }

    @Test
    void rejectsExplicitVersionThatIsNotEffectiveAtBandStart() {
        Instant effectiveFrom = Instant.parse("2026-12-06T00:00:00Z");
        when(prices.findEffective("model-a", effectiveFrom)).thenReturn(Optional.of(price(2, effectiveFrom)));

        assertThatThrownBy(() -> service.publish(
                "model-a", LocalTime.of(9, 0), LocalTime.of(10, 0), List.of(1),
                "multiplier", new BigDecimal("0.8"), null, null, null, null,
                1, effectiveFrom, null))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("rate_version");
    }

    private static PriceRow price(int version, Instant effectiveFrom) {
        return new PriceRow(
                "price-" + version, "model-a", "deepseek", false, version,
                BigDecimal.ONE, BigDecimal.TWO, BigDecimal.ZERO, BigDecimal.ZERO,
                BigDecimal.ZERO, effectiveFrom, null);
    }
}
