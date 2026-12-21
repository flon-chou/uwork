package adapter.controller;

import com.uwork.server.commerce.pricing.dao.PriceRepository;
import com.uwork.server.commerce.pricing.model.PriceDO;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.modelgateway.adapter.controller.AdminModelController;
import com.uwork.server.modelgateway.adapter.service.ModelCatalogService;
import com.uwork.server.modelgateway.adapter.service.ProviderIconService;
import com.uwork.server.modelgateway.channel.dao.OverlayRepository;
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

/** 管理模型视图只保留运营配置、价格与渠道。 */
class AdminModelControllerTest {

    private final ObjectMapper mapper = new ObjectMapper();

    @Test
    void viewNoLongerExposesCapabilityMetadata() {
        Instant now = Instant.parse("2026-11-30T00:00:00Z");
        ModelCatalogService models = mock(ModelCatalogService.class);
        com.uwork.server.commerce.pricing.service.PriceQueryService prices =
                mock(com.uwork.server.commerce.pricing.service.PriceQueryService.class);
        OverlayDO overlay = new OverlayDO("model-a", true, "low", null, null);
        when(models.snapshots()).thenReturn(List.of(new ModelSnapshot(
                "model-a", overlay, "ready", null, "deepseek", List.of("ch1"), 0)));
        PriceDO price = new PriceDO(
                "price-1", "model-a", "deepseek", false, 1,
                BigDecimal.ONE, BigDecimal.TWO, new BigDecimal("0.1"), BigDecimal.ONE,
                BigDecimal.ZERO, now.minusSeconds(60), null);
        when(prices.findEffective("model-a", now)).thenReturn(Optional.of(price));
        when(prices.findNextUpcoming("model-a", now)).thenReturn(Optional.empty());
        when(prices.listCurrentAndUpcomingProviderPrices("model-a", now)).thenReturn(List.of());
        AdminModelController controller = new AdminModelController(
                models, mock(OverlayAdminService.class), prices,
                new ClockHolder(Clock.fixed(now, Clock.systemUTC().getZone())), new ProviderIconService(),
                new com.uwork.server.modelgateway.channel.service.ModelSyncSnapshotService(
                        mock(com.uwork.server.modelgateway.channel.dao.ModelSyncRepository.class),
                        mock(com.uwork.server.modelgateway.channel.dao.ChannelRepository.class),
                        mock(com.uwork.server.modelgateway.channel.service.ChannelAdminService.class),
                        mapper, mock(com.uwork.server.common.AuditPort.class)));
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
        assertThat(view.path("reference_price_credits_per_ktok").decimalValue().doubleValue())
                .isEqualTo(1.25);
        assertThat(view.has("context_size")).isFalse();
        assertThat(view.has("supported_levels")).isFalse();
        assertThat(view.has("default_window_tokens")).isFalse();
        assertThat(view.has("system_default_level")).isFalse();
        assertThat(view.has("level_map")).isFalse();
        assertThat(view.has("thinking_ineffective_risk")).isFalse();
    }
}
