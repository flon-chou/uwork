package adapter.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.uwork.server.modelgateway.adapter.service.ProviderIconService;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;

class ProviderIconServiceTest {

    private final ProviderIconService icons = new ProviderIconService();

    @Test
    void 九个供应商都返回可用的品牌图标地址() {
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.setScheme("https");
        request.setServerName("console.example.com");
        request.setServerPort(443);
        request.setRequestURI("/api/v1/models");

        assertThat(icons.iconUrl("dashscope", request))
                .isEqualTo("https://console.example.com/model-icons/dashscope.svg");
        assertThat(icons.iconUrl("deepseek", request))
                .isEqualTo("https://console.example.com/model-icons/deepseek.svg");
        assertThat(icons.iconUrl("moonshot", request))
                .isEqualTo("https://console.example.com/model-icons/moonshot.svg");
        assertThat(icons.iconUrl("zhipu", request))
                .isEqualTo("https://console.example.com/model-icons/zhipu.svg");
        assertThat(icons.iconUrl("minimax", request))
                .isEqualTo("https://console.example.com/model-icons/minimax.svg");
        assertThat(icons.iconUrl("volcengine", request))
                .isEqualTo("https://console.example.com/model-icons/volcengine.svg");
        assertThat(icons.iconUrl("openai", request))
                .isEqualTo("https://console.example.com/model-icons/openai.png");
        assertThat(icons.iconUrl("openrouter", request))
                .isEqualTo("https://console.example.com/model-icons/openrouter.svg");
        assertThat(icons.iconUrl("anthropic", request))
                .isEqualTo("https://console.example.com/model-icons/anthropic.svg");
    }

    @Test
    void 未知供应商没有品牌图标地址() {
        assertThat(icons.iconUrl("company-private", new MockHttpServletRequest())).isNull();
        assertThat(icons.iconUrl("", new MockHttpServletRequest())).isNull();
        assertThat(icons.iconUrl(null, new MockHttpServletRequest())).isNull();
    }

    @Test
    void 每个映射资产都存在于类路径() {
        for (String provider : List.of("dashscope", "deepseek", "moonshot", "zhipu", "minimax",
                "volcengine", "openai", "openrouter", "anthropic")) {
            assertThat(icons.asset(provider))
                    .as("供应商 %s 的图标资产", provider)
                    .isNotBlank();
            assertThat(ProviderIconService.class.getClassLoader()
                    .getResource("static/model-icons/" + icons.asset(provider)))
                    .as("供应商 %s 的图标文件", provider)
                    .isNotNull();
        }
    }
}
