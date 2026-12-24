package com.uwork.server.modelgateway.adapter.service;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** 模型 ID 自动显示名规则。 */
class ModelDisplayNameTest {

    @Test
    void capitalizesEachSegmentWithoutChangingSeparatorsDotsOrDigits() {
        assertThat(ModelDisplayName.of("qwen3.8-flash")).isEqualTo("Qwen3.8-Flash");
        assertThat(ModelDisplayName.of("deepseek-chat")).isEqualTo("Deepseek-Chat");
        assertThat(ModelDisplayName.of("gpt-4o-mini")).isEqualTo("Gpt-4o-Mini");
        assertThat(ModelDisplayName.of("custom_model")).isEqualTo("Custom_Model");
        assertThat(ModelDisplayName.of("  gPT__4.1 mini\tTURBO  "))
                .isEqualTo("Gpt__4.1 Mini\tturbo");
    }

    @Test
    void onlyConvertsAsciiLettersAndOnlyAsciiSpaceSeparatesSegments() {
        assertThat(ModelDisplayName.of("ß-model")).isEqualTo("ß-Model");
        assertThat(ModelDisplayName.of("straße-model")).isEqualTo("Straße-Model");
        assertThat(ModelDisplayName.of("MODEL\u00a0NAME")).isEqualTo("Model\u00a0name");
        assertThat(ModelDisplayName.of("\u00a0gPT\u00a0")).isEqualTo("\u00a0gpt\u00a0");
        assertThat(ModelDisplayName.of("\tgPT\t")).isEqualTo("Gpt");
    }

    @Test
    void dropsProviderPrefixOfPlatformModelId() {
        assertThat(ModelDisplayName.of("dashscope/deepseek-v4.1-flash-1214"))
                .isEqualTo("Deepseek-V4.1-Flash-1214");
        assertThat(ModelDisplayName.of("openrouter/anthropic/claude-sonnet"))
                .isEqualTo("Anthropic/claude-Sonnet");
        assertThat(ModelDisplayName.of("dashscope/")).isEqualTo("dashscope/");
    }

    @Test
    void fallsBackToOriginalIdentifierForNullOrBlankInput() {
        assertThat(ModelDisplayName.of(null)).isNull();
        assertThat(ModelDisplayName.of("")).isEmpty();
        assertThat(ModelDisplayName.of("   ")).isEqualTo("   ");
    }
}
