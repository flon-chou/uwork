package com.uwork.server.modelgateway.channel.service;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;
import tools.jackson.databind.JsonNode;

/**
 * 平台五档思考档位（§9.9 唯一权威表）：档位来源与默认档回落只在此实现。
 * 强弱顺序 low &lt; medium &lt; high &lt; xhigh &lt; max；仅供应商官方文档有档位时按供应商与模型族预置。
 */
public final class ThinkingLevelPolicy {

    public static final List<String> LEVELS = List.of("low", "medium", "high", "xhigh", "max");
    private static final Pattern SNAPSHOT_SUFFIX = Pattern.compile("-\\d{4}$");

    private ThinkingLevelPolicy() {}

    public record Preset(List<String> levels, String defaultLevel, boolean familyInferred) {}

    /** 上游档位字段与平台五档取交集（按平台顺序、去重）；非数组返回 null（未知），空数组返回 []（明确无档位）。 */
    public static List<String> intersect(JsonNode raw) {
        if (raw == null || raw.isMissingNode() || raw.isNull()) return null;
        if (!raw.isArray()) return null;
        List<String> present = new ArrayList<>();
        for (JsonNode value : raw) {
            if (value.isTextual() && LEVELS.contains(value.asText()) && !present.contains(value.asText())) {
                present.add(value.asText());
            }
        }
        return LEVELS.stream().filter(present::contains).toList();
    }

    /**
     * 默认档回落：给定默认档属于支持档位则用之；否则支持档位含 high 取 high；
     * 不含 high 取比 high 强的最近一档（xhigh 优先于 max）；没有更强的取支持档位里最强的一档。
     */
    public static String resolveDefault(List<String> supported, String requested) {
        if (supported == null || supported.isEmpty()) return null;
        if (requested != null && supported.contains(requested)) return requested;
        if (supported.contains("high")) return "high";
        if (supported.contains("xhigh")) return "xhigh";
        if (supported.contains("max")) return "max";
        for (int i = supported.size() - 1; i >= 0; i--) {
            if (LEVELS.contains(supported.get(i))) return supported.get(i);
        }
        return null;
    }

    /**
     * 接口不返回档位、官方文档有档位时的按模型族预置；无登记返回 null（未知）。
     * 百炼渠道聚合多方模型，按上游模型族套用对应官方文档口径（2026-12-22 百炼 OpenAI 兼容-Chat 文档）。
     */
    public static Preset docPreset(String provider, String upstreamModelId) {
        if (provider == null || upstreamModelId == null) return null;
        String id = upstreamModelId.toLowerCase(Locale.ROOT);
        return switch (provider) {
            case "dashscope" -> dashscopePreset(id);
            case "minimax" -> minimaxPreset(id);
            case "moonshot" -> id.contains("kimi-k3") ? new Preset(List.of("low", "high", "max"), "max", false) : null;
            default -> null;
        };
    }

    private static Preset dashscopePreset(String id) {
        if (id.contains("qwen4-")) {
            return new Preset(List.of("low", "high", "xhigh"), "high", false);
        }
        if (id.contains("qwen3.8")) {
            return new Preset(List.of("low", "medium", "xhigh"), "xhigh", false);
        }
        if (id.contains("deepseek-v4.1-flash")) {
            return new Preset(List.of("low", "high", "max"), "high",
                    SNAPSHOT_SUFFIX.matcher(id).find());
        }
        if (id.contains("deepseek-v4-flash-0731") || id.contains("deepseek-v4-pro-0813")) {
            return new Preset(List.of("low", "high", "max"), "high", false);
        }
        if (id.contains("deepseek-v4-pro")) {
            return new Preset(List.of("high", "max"), "high", false);
        }
        if (id.contains("kimi-k3.1-pro")) {
            return new Preset(List.of("low", "medium", "high", "max"), "max", false);
        }
        if (id.contains("kimi-k3")) {
            return new Preset(List.of("low", "high", "max"), "max", false);
        }
        return minimaxPreset(id);
    }

    private static Preset minimaxPreset(String id) {
        if (id.contains("minimax-m4") || id.contains("minimax-m3.1")) {
            return new Preset(LEVELS, "max", false);
        }
        if (id.contains("minimax-m3")) {
            return new Preset(List.of(), null, false);
        }
        return null;
    }

    /** 运营配置提示：文档只点名基础名、快照按同族预置属推断，不表述为已证实。 */
    public static String familyInferenceHint(String provider, String upstreamModelId) {
        Preset preset = docPreset(provider, upstreamModelId);
        if (preset == null || !preset.familyInferred()) return null;
        return "官方文档仅点名基础名 deepseek-v4.1-flash（low/high/max、默认 high）；该快照按同族推断预置，是否生效未取证";
    }
}
