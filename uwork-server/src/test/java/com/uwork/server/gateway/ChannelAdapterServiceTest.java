package com.uwork.server.gateway;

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
        assertThat(adapters.resolve("deepseek", null, null).baseUrl())
                .isEqualTo("https://api.deepseek.com/v1");
        assertThat(adapters.list()).hasSize(6);
    }

    @Test
    void customChannelUsesUniformDefaults() {
        ChannelRuntimeConfig config = adapters.resolveCustom(
                "https://upstream.invalid/v1", ParamMapping.ANTHROPIC);

        assertThat(config.protocol()).isEqualTo("anthropic");
        assertThat(config.maxRetries()).isEqualTo(1);
        assertThat(config.timeoutMs()).isEqualTo(120_000);
        assertThat(config.paramMapping().protocol()).isEqualTo("anthropic");
    }

    @Test
    void unknownProviderAndInvalidCustomProtocolAreRejected() {
        assertThatThrownBy(() -> adapters.resolve("missing", null, null))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> adapters.resolveCustom("https://upstream.invalid/v1", "OPENAI"))
                .isInstanceOf(IllegalArgumentException.class);
    }
}
