package com.uwork.server.catalog.service;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 旧智能体定义转换（US-PLT-13；§1.8/§4.2；REQ-MIGRATION-04）：三要素映射＝
 * 人设（identity 结构化分节）→persona、能力绑定（skills/tools）→bindings、团队配置（scope=team）→team_config。
 * 取证基线＝旧仓 agentcore DigitalEmployee 导出结构（api/digitalEmployee.ts，2026-11-20 只读取证）；
 * 无法完全取证映射的段（sopFlows/knowledgeBases/agentTasks/triggers/executionKernel/memoryConfig）
 * 按缺件标记处理，不臆造映射。
 */
@Component
public class LegacyDefinitionConverter {

    public record Converted(
            String displayName,
            String summary,
            String persona,
            List<Map<String, Object>> bindings,
            String teamConfigJson,
            List<Map<String, Object>> unmappedSections) {}

    private final ObjectMapper mapper;

    public LegacyDefinitionConverter(ObjectMapper mapper) {
        this.mapper = mapper;
    }

    /** 解析旧导出文件（单对象或数组逐个转换）。畸形文件抛 IllegalArgumentException，不半建。 */
    public List<Converted> convert(byte[] exportFile) {
        JsonNode root;
        try {
            root = mapper.readTree(new String(exportFile, java.nio.charset.StandardCharsets.UTF_8));
        } catch (Exception e) {
            throw new IllegalArgumentException("旧定义文件不是合法 JSON：" + e.getMessage());
        }
        List<JsonNode> items = new ArrayList<>();
        if (root.isArray()) {
            root.forEach(items::add);
        } else if (root.isObject()) {
            items.add(root);
        } else {
            throw new IllegalArgumentException("旧定义文件须为 JSON 对象或数组");
        }
        if (items.isEmpty()) {
            throw new IllegalArgumentException("旧定义文件为空");
        }
        return items.stream().map(this::convertOne).toList();
    }

    private Converted convertOne(JsonNode de) {
        if (!de.path("displayName").isTextual() || de.path("displayName").asString().isBlank()) {
            throw new IllegalArgumentException("旧定义缺 displayName，无法导入");
        }
        // ① 人设：identity 结构化分节 → persona 正文（分节拼接，保留原结构语义）
        JsonNode identity = de.path("identity");
        if (!identity.isObject() || identity.isEmpty()) {
            throw new IllegalArgumentException("旧定义缺 identity（人设）节，无法映射 persona");
        }
        StringBuilder persona = new StringBuilder();
        appendSection(persona, "角色定位", identity.path("roleStatement").asString(null));
        appendList(persona, "职责", identity.path("responsibilities"));
        JsonNode workStyle = identity.path("workStyle");
        if (workStyle.isObject()) {
            appendList(persona, "工作风格", workStyle.path("style"));
            appendList(persona, "沟通方式", workStyle.path("communication"));
            appendList(persona, "反模式", workStyle.path("antiPatterns"));
        }
        JsonNode boundaries = identity.path("boundaries");
        if (boundaries.isObject()) {
            appendList(persona, "边界规则", boundaries.path("rules"));
            appendSection(persona, "升级路径", boundaries.path("escalation").asString(null));
        }
        // ② 能力绑定：skills→skill、tools→connector；其余段缺件标记
        List<Map<String, Object>> bindings = new ArrayList<>();
        JsonNode oldBindings = de.path("bindings");
        if (oldBindings.path("skills").isArray()) {
            oldBindings.path("skills").forEach(ref -> bindings.add(binding(
                    ref.path("skillId").asString(null), "skill", ref.path("skillVersion").asString(null))));
        }
        if (oldBindings.path("tools").isArray()) {
            oldBindings.path("tools").forEach(ref -> bindings.add(binding(
                    ref.path("toolId").asString(null), "connector", null)));
        }
        // ③ 团队配置：旧 scope=team 承接为 team_config（成员/编排细节无法取证→不臆造）
        String teamConfig = null;
        if ("team".equals(de.path("scope").asString(null))) {
            Map<String, Object> team = new LinkedHashMap<>();
            team.put("source", "legacy_scope_team");
            team.put("note", "旧仓 team 作用域承接；成员编排细节旧导出未含，待运营补齐");
            teamConfig = toJson(team);
        }
        List<Map<String, Object>> unmapped = new ArrayList<>();
        for (String section : List.of("sopFlows", "knowledgeBases", "agentTasks", "triggers",
                "executionKernel", "memoryConfig", "starterQuestions")) {
            JsonNode node = de.path(section);
            if (!node.isMissingNode() && !node.isNull() && !isEmptyContainer(node)) {
                Map<String, Object> note = new LinkedHashMap<>();
                note.put("section", section);
                note.put("reason", "旧段无对应新平台映射（不臆造），需运营在发布前补齐或确认放弃");
                unmapped.add(note);
            }
        }
        return new Converted(
                de.path("displayName").asString(),
                "旧智能体定义导入（" + de.path("id").asString("unknown") + "）",
                persona.toString(),
                bindings,
                teamConfig,
                unmapped);
    }

    private static boolean isEmptyContainer(JsonNode node) {
        return (node.isArray() && node.isEmpty()) || (node.isObject() && node.isEmpty());
    }

    private static Map<String, Object> binding(String capabilityId, String kind, String versionRange) {
        Map<String, Object> binding = new LinkedHashMap<>();
        binding.put("capability_id", capabilityId);
        binding.put("kind", kind);
        if (versionRange != null && !versionRange.isBlank()) {
            binding.put("version_range", versionRange);
        }
        return binding;
    }

    private static void appendSection(StringBuilder sb, String title, String text) {
        if (text == null || text.isBlank()) {
            return;
        }
        if (sb.length() > 0) {
            sb.append('\n');
        }
        sb.append("## ").append(title).append('\n').append(text);
    }

    private static void appendList(StringBuilder sb, String title, JsonNode list) {
        if (!list.isArray() || list.isEmpty()) {
            return;
        }
        StringBuilder items = new StringBuilder();
        list.forEach(item -> items.append("- ").append(item.asText()).append('\n'));
        appendSection(sb, title, items.toString().stripTrailing());
    }

    private String toJson(Map<String, Object> value) {
        try {
            return mapper.writeValueAsString(value);
        } catch (Exception e) {
            return "{}";
        }
    }
}
