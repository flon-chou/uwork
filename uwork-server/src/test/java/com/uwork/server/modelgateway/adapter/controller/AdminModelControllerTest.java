package adapter.controller;

import com.uwork.server.modelgateway.adapter.controller.AdminModelController;
import com.uwork.server.modelgateway.adapter.model.ModelAdapterMetadata;
import com.uwork.server.modelgateway.adapter.service.ModelAdapterService;
import com.uwork.server.modelgateway.channel.dao.OverlayRepository;
import com.uwork.server.modelgateway.channel.service.OverlayAdminService;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.uwork.server.modelgateway.adapter.service.ModelAdapterService.ModelSnapshot;
import com.uwork.server.modelgateway.channel.model.OverlayDO;
import com.uwork.server.commerce.pricing.model.PriceDO;
import com.uwork.server.common.ClockHolder;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 管理模型视图保留计价口径，并区分当前覆盖值与系统默认值。 */
class AdminModelControllerTest {

    private final ObjectMapper mapper = new ObjectMapper();

    @Test
    void viewPreservesCacheFlagAndExposesSystemDefaults() {
        Instant now = Instant.parse("2026-11-26T00:00:00Z");
        ModelAdapterService models = mock(ModelAdapterService.class);
        com.uwork.server.commerce.pricing.service.PriceQueryService prices = mock(com.uwork.server.commerce.pricing.service.PriceQueryService.class);
        ModelAdapterMetadata metadata = new ModelAdapterMetadata(
                "model-a", "deepseek", 128_000,
                List.of("low", "high"), "high",
                Map.of("low", Map.of("reasoning_effort", "low"),
                        "high", Map.of("reasoning_effort", "high")),
                false);
        OverlayDO overlay = new OverlayDO("model-a", true, "low", null, null);
        when(models.snapshots()).thenReturn(List.of(new ModelSnapshot(
                "model-a", metadata, overlay, "ready", null, "deepseek", List.of("ch1"), 0)));
        PriceDO price = new PriceDO(
                "price-1", "model-a", "deepseek", false, 1,
                BigDecimal.ONE, BigDecimal.TWO, new BigDecimal("0.1"), BigDecimal.ONE,
                BigDecimal.ZERO, now.minusSeconds(60), null);
        when(prices.findEffective("model-a", now)).thenReturn(Optional.of(price));
        when(prices.findNextUpcoming("model-a", now)).thenReturn(Optional.empty());
        when(prices.listCurrentAndUpcomingProviderPrices("model-a", now)).thenReturn(List.of());
        AdminModelController controller = new AdminModelController(
                models, mock(OverlayAdminService.class), prices,
                new ClockHolder(Clock.fixed(now, Clock.systemUTC().getZone())));

        JsonNode view = mapper.valueToTree(controller.list().getFirst());

        assertThat(view.path("cache_in_prompt_tokens").asBoolean()).isFalse();
        assertThat(view.path("label").asText()).isEqualTo("Model-A");
        assertThat(view.path("display_name").isNull()).isTrue();
        assertThat(view.path("ratio").isMissingNode()).isTrue();
        assertThat(view.path("reference_price_credits_per_ktok").decimalValue().doubleValue())
                .isEqualTo(1.25);
        assertThat(view.path("default_level").asText()).isEqualTo("low");
        // 128K 模型默认窗口 = min(200000, floor(128000×0.90)) = 115200（§9.4）。
        assertThat(view.path("default_window_tokens").asInt()).isEqualTo(115_200);
        assertThat(view.path("system_default_level").asText()).isEqualTo("high");
        assertThat(view.path("system_default_window_ratio").isMissingNode()).isTrue();
    }
}
