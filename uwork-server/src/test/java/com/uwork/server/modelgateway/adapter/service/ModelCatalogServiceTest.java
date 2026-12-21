package adapter.service;

import com.uwork.server.commerce.pricing.service.PriceModelQueryService;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.modelgateway.adapter.service.ModelCatalogService;
import com.uwork.server.modelgateway.channel.dao.ChannelRepository;
import com.uwork.server.modelgateway.channel.dao.OverlayRepository;
import com.uwork.server.modelgateway.channel.model.ChannelDO;
import com.uwork.server.modelgateway.channel.model.OverlayDO;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;

class ModelCatalogServiceTest {

    @Test
    void deployedModelDoesNotRequireAdapterMetadata() {
        ObjectMapper mapper = new ObjectMapper();
        OverlayRepository overlays = mock(OverlayRepository.class);
        ChannelRepository channels = mock(ChannelRepository.class);
        PriceModelQueryService prices = mock(PriceModelQueryService.class);
        ChannelDO channel = new ChannelDO(
                "ch1", "测试渠道", "deepseek", null, null,
                "cipher".getBytes(StandardCharsets.UTF_8),
                "[{\"model_id\":\"model-a\",\"upstream_model_id\":\"model-a\"}]",
                "active", null, null, null, null, null);
        when(overlays.list()).thenReturn(List.of(new OverlayDO("model-a", true, "medium", null, null)));
        when(channels.list()).thenReturn(List.of(channel));
        when(prices.listModelIds()).thenReturn(List.of("model-a"));
        when(prices.findEffectiveModelPrice(anyString(), any())).thenReturn(Optional.empty());
        when(prices.findLatestProviderPrice(anyString())).thenReturn(Optional.empty());

        ModelCatalogService service = new ModelCatalogService(
                mapper, overlays, channels, prices, ClockHolder.system());

        assertThat(service.snapshots())
                .extracting(ModelCatalogService.ModelSnapshot::modelId)
                .containsExactly("model-a");
        assertThat(service.snapshots().getFirst().state()).isEqualTo("missing_price");
    }
}
