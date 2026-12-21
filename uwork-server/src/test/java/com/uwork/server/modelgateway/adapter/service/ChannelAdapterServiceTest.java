package adapter.service;

import com.uwork.server.modelgateway.adapter.service.ChannelAdapterService;
import com.uwork.server.modelgateway.channel.model.ChannelRuntimeConfig;
import com.uwork.server.modelgateway.relay.model.Protocol;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;

class ChannelAdapterServiceTest {

    private final ChannelAdapterService adapters = new ChannelAdapterService(new ObjectMapper());

    @Test
    void sixPresetsResolveWithoutDatabaseTechnicalFields() {
        assertThat(adapters.find("deepseek").orElseThrow().baseUrl())
                .isEqualTo("https://api.deepseek.com/v1");
        assertThat(adapters.find("minimax").orElseThrow().protocol()).isEqualTo("openai");
        assertThat(adapters.find("minimax").orElseThrow().nativeModelsUrl()).isNull();
        assertThat(adapters.find("dashscope").orElseThrow().nativeModelsUrl())
                .isEqualTo("https://dashscope.aliyuncs.com/api/v1/models");
        assertThat(adapters.find("deepseek").orElseThrow().nativeModelsUrl())
                .isEqualTo("https://api.deepseek.com/models");
        assertThat(adapters.find("moonshot").orElseThrow().nativeModelsUrl())
                .isEqualTo("https://api.moonshot.cn/v1/models");
        assertThat(adapters.resolve("deepseek", null, null).baseUrl())
                .isEqualTo("https://api.deepseek.com/v1");
        assertThat(adapters.list()).hasSize(6);
    }

    @Test
    void customChannelUsesUniformDefaults() {
        ChannelRuntimeConfig config = adapters.resolveCustom(
                "https://upstream.invalid/v1", Protocol.ANTHROPIC);

        assertThat(config.protocol()).isEqualTo("anthropic");
        assertThat(config.maxRetries()).isEqualTo(1);
        assertThat(config.timeoutMs()).isEqualTo(120_000);
        assertThat(config.protocol()).isEqualTo("anthropic");
    }

    @Test
    void unknownProviderAndInvalidCustomProtocolAreRejected() {
        assertThatThrownBy(() -> adapters.resolve("missing", null, null))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> adapters.resolveCustom("https://upstream.invalid/v1", "OPENAI"))
                .isInstanceOf(IllegalArgumentException.class);
    }

    /** 供应商标识是平台模型 ID 的前缀段：含「/」或空白会让 ID 无法按前缀拆分，超长则放不进渠道表列。 */
    @Test
    void providerIdentifierRejectsSlashWhitespaceAndOverlength() {
        adapters.list().forEach(preset ->
                ChannelAdapterService.requireProviderIdentifier(preset.provider()));
        ChannelAdapterService.requireProviderIdentifier("p".repeat(32));

        assertThatThrownBy(() -> ChannelAdapterService.requireProviderIdentifier(" "))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("供应商标识必须是非空字符串");
        for (String invalid : new String[] {"my/vendor", "my vendor", "my\tvendor", "p".repeat(33)}) {
            assertThatThrownBy(() -> ChannelAdapterService.requireProviderIdentifier(invalid))
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("不含 \"/\" 与空白");
        }
    }
}
