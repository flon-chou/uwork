package com.uwork.server.modelgateway.channel.service;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;

/** 平台五档思考档位：上游交集、默认档回落各分支、文档预置与快照推断提示（§9.9）。 */
class ThinkingLevelPolicyTest {
    private final ObjectMapper json = new ObjectMapper();

    @Test
    void intersectKeepsPlatformOrderAndDistinguishesUnknownFromExplicitNone() throws Exception {
        assertThat(ThinkingLevelPolicy.LEVELS).containsExactly("low", "medium", "high", "xhigh", "max");
        assertThat(ThinkingLevelPolicy.intersect(json.readTree("[\"max\",\"minimal\",\"low\",\"low\",\"high\"]")))
                .containsExactly("low", "high", "max");
        assertThat(ThinkingLevelPolicy.intersect(json.readTree("[]"))).isEmpty();
        assertThat(ThinkingLevelPolicy.intersect(json.readTree("null"))).isNull();
        assertThat(ThinkingLevelPolicy.intersect(null)).isNull();
        assertThat(ThinkingLevelPolicy.intersect(json.readTree("[\"none\",\"minimal\"]"))).isEmpty();
    }

    @Test
    void defaultLevelFallbackBranches() {
        assertThat(ThinkingLevelPolicy.resolveDefault(List.of("low", "high", "max"), "low")).isEqualTo("low");
        assertThat(ThinkingLevelPolicy.resolveDefault(List.of("low", "high", "max"), null)).isEqualTo("high");
        assertThat(ThinkingLevelPolicy.resolveDefault(List.of("low", "high", "max"), "minimal")).isEqualTo("high");
        assertThat(ThinkingLevelPolicy.resolveDefault(List.of("low", "xhigh", "max"), null)).isEqualTo("xhigh");
        assertThat(ThinkingLevelPolicy.resolveDefault(List.of("low", "max"), "high")).isEqualTo("max");
        assertThat(ThinkingLevelPolicy.resolveDefault(List.of("low", "medium"), null)).isEqualTo("medium");
        assertThat(ThinkingLevelPolicy.resolveDefault(List.of("low", "medium"), "xhigh")).isEqualTo("medium");
        assertThat(ThinkingLevelPolicy.resolveDefault(List.of(), "high")).isNull();
        assertThat(ThinkingLevelPolicy.resolveDefault(null, "high")).isNull();
    }

    @Test
    void docPresetsFollowProviderAndModelFamilyWithoutGlobalDefault() {
        var deepseek = ThinkingLevelPolicy.docPreset("dashscope", "deepseek-v4.1-flash");
        assertThat(deepseek.levels()).containsExactly("low", "high", "max");
        assertThat(deepseek.defaultLevel()).isEqualTo("high");
        assertThat(deepseek.familyInferred()).isFalse();

        var qwen = ThinkingLevelPolicy.docPreset("dashscope", "qwen3.8-flash");
        assertThat(qwen.levels()).containsExactly("low", "medium", "xhigh");
        assertThat(qwen.defaultLevel()).isEqualTo("xhigh");

        var qwen4 = ThinkingLevelPolicy.docPreset("dashscope", "qwen4-max");
        assertThat(qwen4.levels()).containsExactly("low", "high", "xhigh");
        assertThat(qwen4.defaultLevel()).isEqualTo("high");

        // 百炼聚合渠道上的 Kimi / MiniMax 模型按模型族套用各自官方文档口径
        var dashscopeKimi = ThinkingLevelPolicy.docPreset("dashscope", "kimi-k3.1-pro");
        assertThat(dashscopeKimi.levels()).containsExactly("low", "medium", "high", "max");
        assertThat(dashscopeKimi.defaultLevel()).isEqualTo("max");
        var dashscopeM4 = ThinkingLevelPolicy.docPreset("dashscope", "MiniMax/MiniMax-M4");
        assertThat(dashscopeM4.levels()).containsExactly("low", "medium", "high", "xhigh", "max");
        assertThat(dashscopeM4.defaultLevel()).isEqualTo("max");
        var dashscopeM31 = ThinkingLevelPolicy.docPreset("dashscope", "MiniMax/MiniMax-M3.1-Flash");
        assertThat(dashscopeM31.levels()).containsExactly("low", "medium", "high", "xhigh", "max");
        assertThat(dashscopeM31.defaultLevel()).isEqualTo("max");

        var m4 = ThinkingLevelPolicy.docPreset("minimax", "MiniMax-M4");
        assertThat(m4.levels()).containsExactly("low", "medium", "high", "xhigh", "max");
        assertThat(m4.defaultLevel()).isEqualTo("max");
        var m3 = ThinkingLevelPolicy.docPreset("minimax", "MiniMax-M3");
        assertThat(m3.levels()).isEmpty();
        assertThat(m3.defaultLevel()).isNull();

        var kimi = ThinkingLevelPolicy.docPreset("moonshot", "kimi-k3.1-pro");
        assertThat(kimi.levels()).containsExactly("low", "high", "max");
        assertThat(kimi.defaultLevel()).isEqualTo("max");

        assertThat(ThinkingLevelPolicy.docPreset("openai", "gpt-x")).isNull();
        assertThat(ThinkingLevelPolicy.docPreset("dashscope", "qwen-max")).isNull();
    }

    @Test
    void deepseekSnapshotsAreHintedAsFamilyInferenceOnly() {
        var snapshot = ThinkingLevelPolicy.docPreset("dashscope", "deepseek-v4.1-flash-1017");
        assertThat(snapshot.familyInferred()).isTrue();
        assertThat(ThinkingLevelPolicy.familyInferenceHint("dashscope", "deepseek-v4.1-flash-1017"))
                .contains("仅点名基础名").contains("未取证").doesNotContain("已证实");
        assertThat(ThinkingLevelPolicy.familyInferenceHint("dashscope", "deepseek-v4.1-flash-1214")).isNotNull();
        assertThat(ThinkingLevelPolicy.familyInferenceHint("dashscope", "deepseek-v4.1-flash")).isNull();
        assertThat(ThinkingLevelPolicy.familyInferenceHint("dashscope", "qwen3.8-flash")).isNull();
    }
}
