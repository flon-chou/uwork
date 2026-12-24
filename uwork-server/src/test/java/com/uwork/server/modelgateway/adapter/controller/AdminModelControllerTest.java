package adapter.controller;

import com.uwork.server.commerce.pricing.model.ModelPriceVersionDO;
import com.uwork.server.commerce.pricing.model.PriceDimensionState;
import com.uwork.server.commerce.pricing.model.ProviderPriceVersionDO;
import com.uwork.server.commerce.pricing.service.PriceModelQueryService;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.modelgateway.adapter.controller.AdminModelController;
import com.uwork.server.modelgateway.adapter.service.ModelCatalogService;
import com.uwork.server.modelgateway.adapter.service.ProviderIconService;
import com.uwork.server.modelgateway.channel.model.OverlayDO;
import com.uwork.server.modelgateway.channel.service.OverlayAdminService;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.uwork.server.modelgateway.adapter.service.ModelCatalogService.ModelSnapshot;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 管理模型视图只保留运营配置、供应商原价、模型系数与平台价（参考价已删除）。 */
class AdminModelControllerTest {

    private final ObjectMapper mapper = new ObjectMapper();

    @Test
    void viewExposesProviderPriceCoefficientAndPlatformPriceWithoutReferencePrice() {
        Instant now = Instant.parse("2026-11-30T00:00:00Z");
        ModelCatalogService models = mock(ModelCatalogService.class);
        PriceModelQueryService prices = mock(PriceModelQueryService.class);
        OverlayDO overlay = new OverlayDO("model-a", true, "low", null, null);
        when(models.snapshots()).thenReturn(List.of(new ModelSnapshot(
                "model-a", overlay, "ready", null, "ready", null, "deepseek", List.of("ch1"), 0,
                new com.uwork.server.modelgateway.adapter.model.ModelDescriptor(
                        "model-a", "model-a",
                        com.uwork.server.common.ModelPurpose.CHAT,
                        com.uwork.server.common.BillingProfile.CHAT_TOKEN,
                        List.of("text"), List.of(), null, null, java.util.Map.of(),
                        com.uwork.server.modelgateway.adapter.model.DescriptorSource.REGISTRY))));
        ModelPriceVersionDO price = new ModelPriceVersionDO(
                "price-1", "model-a", 1, new BigDecimal("2"), new BigDecimal("7"),
                new BigDecimal("0.84"), new BigDecimal("0.084"), new BigDecimal("0.084"),
                new BigDecimal("2.52"), null, BigDecimal.ZERO, now.minusSeconds(60), null);
        ProviderPriceVersionDO provider = new ProviderPriceVersionDO(
                "prov-1", "model-a", 1, "USD", "每百万tokens",
                PriceDimensionState.PRICED, new BigDecimal("3"),
                PriceDimensionState.PRICED, new BigDecimal("0.3"),
                PriceDimensionState.DECLARED_FREE, null,
                PriceDimensionState.PRICED, new BigDecimal("9"), null);
        when(prices.findEffectiveModelPrice("model-a", now)).thenReturn(Optional.of(price));
        when(prices.findLatestProviderPrice("model-a")).thenReturn(Optional.of(provider));
        when(prices.tiers("model-a", 1)).thenReturn(List.of());
        when(prices.timeBands("model-a", 1)).thenReturn(List.of());
        when(prices.findNextUpcoming("model-a", now)).thenReturn(Optional.empty());
        AdminModelController controller = new AdminModelController(
                models, mock(OverlayAdminService.class), prices,
                new ClockHolder(Clock.fixed(now, Clock.systemUTC().getZone())), new ProviderIconService(),
                new com.uwork.server.modelgateway.channel.service.ModelSyncSnapshotService(
                        mock(com.uwork.server.modelgateway.channel.dao.ModelSyncRepository.class),
                        mock(com.uwork.server.modelgateway.channel.dao.ChannelRepository.class),
                        mock(com.uwork.server.modelgateway.channel.service.ChannelAdminService.class),
                        mapper, mock(com.uwork.server.common.AuditPort.class),
                        mock(com.uwork.server.modelgateway.channel.service.UpstreamPriceSyncService.class)));
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.setScheme("https");
        request.setServerName("console.example.com");
        request.setServerPort(443);
        request.setRequestURI("/api/v1/admin/models");

        JsonNode view = mapper.valueToTree(controller.list(request).getFirst());

        assertThat(view.path("label").asText()).isEqualTo("Model-A");
        assertThat(view.path("icon_url").asText())
                .isEqualTo("https://console.example.com/model-icons/deepseek.svg");
        assertThat(view.path("display_name").isNull()).isTrue();
        assertThat(view.path("coefficient").decimalValue()).isEqualByComparingTo("2");
        assertThat(view.path("output_credits_per_mtok").decimalValue()).isEqualByComparingTo("2.52");
        assertThat(view.path("provider_price").path("currency").asText()).isEqualTo("USD");
        assertThat(view.path("provider_price").path("input_uncached_price").decimalValue())
                .isEqualByComparingTo("3");
        assertThat(view.path("provider_price").path("cache_write_state").asText()).isEqualTo("declared_free");
        assertThat(view.has("reference_price_credits_per_mtok")).isFalse();
        assertThat(view.has("context_size")).isFalse();
        assertThat(view.has("supported_levels")).isFalse();
        assertThat(view.has("default_window_tokens")).isFalse();
        assertThat(view.has("system_default_level")).isFalse();
        assertThat(view.has("level_map")).isFalse();
        assertThat(view.has("thinking_ineffective_risk")).isFalse();
    }
}
