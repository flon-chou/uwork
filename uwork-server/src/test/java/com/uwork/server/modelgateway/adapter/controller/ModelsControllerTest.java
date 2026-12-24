package com.uwork.server.modelgateway.adapter.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.uwork.server.commerce.pricing.service.PriceModelQueryService;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.SessionPrincipal;
import com.uwork.server.common.SessionResolver;
import com.uwork.server.modelgateway.adapter.controller.ModelsController;
import com.uwork.server.modelgateway.adapter.dto.ModelView;
import com.uwork.server.modelgateway.adapter.service.ModelCatalogService;
import com.uwork.server.modelgateway.adapter.service.ModelCatalogService.ModelSnapshot;
import com.uwork.server.modelgateway.adapter.service.ProviderIconService;
import com.uwork.server.modelgateway.channel.model.OverlayDO;
import java.time.Clock;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;

class ModelsControllerTest {

    @Test
    void 模型目录返回供应商品牌图标且未知供应商回退为空() {
        ModelCatalogService models = mock(ModelCatalogService.class);
        PriceModelQueryService prices = mock(PriceModelQueryService.class);
        SessionResolver auth = mock(SessionResolver.class);
        when(auth.resolve(anyString())).thenReturn(new SessionPrincipal("acct", "s", "d", 1));
        var chatDescriptor = new com.uwork.server.modelgateway.adapter.model.ModelDescriptor(
                "deepseek-chat", "deepseek-chat",
                com.uwork.server.common.ModelPurpose.CHAT,
                com.uwork.server.common.BillingProfile.CHAT_TOKEN,
                List.of("text"), List.of(), null, null, java.util.Map.of(),
                com.uwork.server.modelgateway.adapter.model.DescriptorSource.UNKNOWN);
        when(models.snapshots()).thenReturn(List.of(
                new ModelSnapshot("deepseek-chat", new OverlayDO("deepseek-chat", true, "medium", null, null),
                        "ready", null, "ready", null, "deepseek", List.of("ch1"), 0, chatDescriptor),
                new ModelSnapshot("private-model", new OverlayDO("private-model", true, "medium", null, null),
                        "ready", null, "ready", null, "company-private", List.of("ch2"), 1, chatDescriptor)));
        when(prices.listEffective(org.mockito.ArgumentMatchers.any())).thenReturn(List.of());
        ModelsController controller = new ModelsController(
                models, prices, ClockHolder.system(), auth, new ProviderIconService(),
                new com.uwork.server.modelgateway.channel.service.ModelSyncSnapshotService(
                        mock(com.uwork.server.modelgateway.channel.dao.ModelSyncRepository.class),
                        mock(com.uwork.server.modelgateway.channel.dao.ChannelRepository.class),
                        mock(com.uwork.server.modelgateway.channel.service.ChannelAdminService.class),
                        new tools.jackson.databind.ObjectMapper(), mock(com.uwork.server.common.AuditPort.class),
                        mock(com.uwork.server.modelgateway.channel.service.UpstreamPriceSyncService.class)));
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.setScheme("https");
        request.setServerName("console.example.com");
        request.setServerPort(443);
        request.setRequestURI("/api/v1/models");

        var views = controller.listModels("Bearer t", request);

        assertThat(views.getFirst().path("icon_url").asText())
                .isEqualTo("https://console.example.com/model-icons/deepseek.svg");
        assertThat(views.get(1).path("icon_url").isNull()).isTrue();
        assertThat(views.getFirst().path("capabilities").isNull()).isTrue();
        assertThat(views.getFirst().path("context_window").isNull()).isTrue();
        // 普通目录只透出已登记业务字段，管理信息只在管理端模型列表出现
        assertThat(views.getFirst().has("operator_overrides")).isFalse();
        assertThat(views.getFirst().has("field_sources")).isFalse();
        assertThat(views.getFirst().has("capabilities_raw")).isFalse();
        assertThat(views.getFirst().has("synced_at")).isFalse();
    }
}
