package channel.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.uwork.server.modelgateway.adapter.service.ChannelAdapterService;
import com.uwork.server.modelgateway.adapter.service.ProviderIconService;
import com.uwork.server.modelgateway.channel.service.ChannelPresetService;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import tools.jackson.databind.ObjectMapper;

class ChannelPresetServiceTest {

    @Test
    void 六家供应商摘要返回品牌图标且不公开连接字段() {
        ObjectMapper mapper = new ObjectMapper();
        ChannelPresetService service = new ChannelPresetService(
                new ChannelAdapterService(mapper), new ProviderIconService());
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.setScheme("https");
        request.setServerName("console.example.com");
        request.setServerPort(443);
        request.setRequestURI("/api/v1/admin/channel-presets");

        assertThat(service.list(request))
                .hasSize(6)
                .allSatisfy(preset -> {
                    assertThat(preset.icon_url()).isEqualTo(
                            "https://console.example.com/model-icons/" + preset.provider()
                                    + (preset.provider().equals("openai") ? ".png" : ".svg"));
                    assertThat(preset.getClass().getRecordComponents())
                            .extracting(java.lang.reflect.RecordComponent::getName)
                            .containsExactlyInAnyOrder("provider", "label", "icon_url");
                });
    }
}
