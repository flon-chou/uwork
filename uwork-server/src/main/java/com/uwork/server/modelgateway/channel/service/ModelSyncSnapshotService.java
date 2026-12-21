package com.uwork.server.modelgateway.channel.service;

import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.AuditPort;
import com.uwork.server.modelgateway.adapter.model.CatalogEntry;
import com.uwork.server.modelgateway.adapter.service.ChannelJson;
import com.uwork.server.modelgateway.channel.dao.ChannelRepository;
import com.uwork.server.modelgateway.channel.dao.ModelSyncRepository;
import com.uwork.server.modelgateway.channel.model.ChannelDO;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

@Service
public class ModelSyncSnapshotService {
    private static final List<String> DIFF_FIELDS = List.of("capabilities", "context_window", "max_input_tokens",
            "max_output_tokens", "max_reasoning_tokens", "reasoning_max_input_tokens", "reasoning_max_output_tokens",
            "name", "description", "provider", "inference_provider", "request_modality", "response_modality",
            "features", "published_time", "equivalent_snapshot", "offline_info");
    private final ModelSyncRepository repository;
    private final ChannelRepository channels;
    private final ChannelAdminService admin;
    private final ObjectMapper mapper;
    private final AuditPort audit;

    public ModelSyncSnapshotService(ModelSyncRepository repository, ChannelRepository channels,
            ChannelAdminService admin, ObjectMapper mapper, AuditPort audit) {
        this.repository = repository;
        this.channels = channels;
        this.admin = admin;
        this.mapper = mapper;
        this.audit = audit;
    }

    public ObjectNode upstream(String modelId) {
        return repository.find(modelId).orElseGet(() -> missing(modelId));
    }

    /** 普通模型目录用：只并入已登记的业务字段（能力标签、上下文窗口、最大输出），不带管理信息。 */
    public java.util.function.BiFunction<String, Object, ObjectNode> catalogEnricher() {
        return enricher(false);
    }

    /** 管理端模型列表用：业务字段之外另带原始能力、同步时间、运营维护值与字段来源。 */
    public java.util.function.BiFunction<String, Object, ObjectNode> adminEnricher() {
        return enricher(true);
    }

    /** 渠道目录与快照各读一次，再逐模型组装展示值。 */
    private java.util.function.BiFunction<String, Object, ObjectNode> enricher(boolean management) {
        java.util.Map<String, CatalogEntry> entries = new java.util.HashMap<>();
        channels.list().forEach(c -> ChannelJson.readCatalog(c.modelCatalogJson(), mapper)
                .forEach(e -> entries.putIfAbsent(e.modelId(), e)));
        java.util.Map<String, ObjectNode> sources = repository.findAll();
        return (modelId, view) -> {
            ObjectNode result = mapper.valueToTree(view);
            result.setAll(display(modelId, entries.get(modelId),
                    sources.containsKey(modelId) ? sources.get(modelId) : missing(modelId), management));
            return result;
        };
    }

    private ObjectNode missing(String modelId) {
        ObjectNode result = NativeModelCatalogService.empty(mapper, "");
        result.put("model_id", modelId);
        result.putNull("synced_at");
        return result;
    }

    private ObjectNode display(String modelId, CatalogEntry entry, ObjectNode source, boolean management) {
        ObjectNode result = mapper.createObjectNode();
        ObjectNode origins = mapper.createObjectNode();
        boolean capabilitiesOverridden = entry != null && !entry.capabilities().isEmpty();
        result.set("capabilities", capabilitiesOverridden ? mapper.valueToTree(entry.capabilities())
                : source.path("capabilities_norm"));
        origins.put("capabilities", capabilitiesOverridden ? "operator"
                : source.path("capabilities_norm").isNull() ? "unknown" : "upstream");
        for (String field : List.of("context_window", "max_output_tokens")) {
            JsonNode override = source.path("operator_overrides").path(field);
            boolean maintained = !override.isMissingNode() && !override.isNull();
            result.set(field, maintained ? override : source.path(field));
            origins.put(field, maintained ? "operator" : source.path(field).isNull() ? "unknown" : "upstream");
        }
        if (management) {
            result.set("capabilities_raw", source.path("capabilities_raw"));
            result.set("synced_at", source.path("synced_at"));
            result.set("operator_overrides", source.path("operator_overrides"));
            result.set("field_sources", origins);
        }
        return result;
    }

    /** 管理端单模型视图（与 {@link #adminEnricher} 同口径）。 */
    public ObjectNode adminEnrich(String modelId, Object view) {
        CatalogEntry entry = channels.list().stream()
                .flatMap(c -> ChannelJson.readCatalog(c.modelCatalogJson(), mapper).stream())
                .filter(e -> modelId.equals(e.modelId())).findFirst().orElse(null);
        ObjectNode result = mapper.valueToTree(view);
        result.setAll(display(modelId, entry, upstream(modelId), true));
        return result;
    }

    public void add(String modelId, String upstreamId, ObjectNode candidate) {
        ObjectNode value = candidate == null ? NativeModelCatalogService.empty(mapper, upstreamId) : candidate.deepCopy();
        value.put("model_id", modelId);
        value.put("synced_at", Instant.now().toString());
        repository.save(value);
    }

    /** 调用方已持有渠道行锁；快照以当前读取得，避免覆盖同一渠道锁下先提交的确认结果。 */
    public void patchWindows(String modelId, String upstreamId, JsonNode patch) {
        ObjectNode value = repository.findForUpdate(modelId).orElseGet(() -> missing(modelId));
        value.put("upstream_model_id", upstreamId);
        if (value.path("synced_at").isNull()) value.put("synced_at", Instant.now().toString());
        ObjectNode overrides = (ObjectNode) value.path("operator_overrides");
        for (String field : List.of("context_window", "max_output_tokens")) {
            if (!patch.has(field)) continue;
            if (patch.get(field).isNull()) overrides.remove(field);
            else overrides.set(field, patch.get(field));
        }
        repository.save(value);
    }

    public ObjectNode createDiff(CatalogEntry entry, ObjectNode candidate, String actor) {
        ObjectNode before = upstream(entry.modelId());
        ArrayNode items = mapper.createArrayNode();
        for (String field : DIFF_FIELDS) {
            JsonNode previous = diffValue(before, field);
            JsonNode next = diffValue(candidate, field);
            if (sameValue(previous, next)) continue;
            ObjectNode item = items.addObject();
            item.put("field", field);
            item.set("before", previous);
            item.set("after", next);
            item.put("operator_maintained", "capabilities".equals(field) ? !entry.capabilities().isEmpty()
                    : before.path("operator_overrides").has(field));
        }
        String id = com.uwork.server.common.ShortId.next();
        ObjectNode proposed = candidate.deepCopy();
        proposed.put("model_id", entry.modelId());
        repository.createDiff(id, entry.modelId(), proposed, items, actor);
        ObjectNode result = mapper.createObjectNode();
        result.put("id", id);
        result.put("model_id", entry.modelId());
        result.put("status", "pending");
        result.set("items", items);
        audit.write("admin.channel.models.sync", "model_channel", entry.modelId(), null,
                Map.of("diff_id", id, "difference_count", items.size()));
        return result;
    }

    /**
     * 锁顺序与其他目录写入一致：渠道 → 差异 → 快照。锁前的普通读只用于找到所在渠道；
     * 可重复读下这些普通读会固定事务视图，故持锁后差异与快照一律改用当前读，不复用锁前对象。
     */
    @Transactional
    public ObjectNode confirm(String id, List<String> fields, String actor) {
        if (fields == null || fields.stream().anyMatch(f -> f == null || !DIFF_FIELDS.contains(f))) {
            throw rejected("确认字段无效");
        }
        String modelId = repository.diff(id).orElseThrow(() -> rejected("同步差异不存在")).path("model_id").asText();
        ChannelDO located = channels.list().stream()
                .filter(c -> ChannelJson.readCatalog(c.modelCatalogJson(), mapper).stream()
                        .anyMatch(e -> modelId.equals(e.modelId())))
                .findFirst().orElseThrow(() -> rejected("渠道模型已移除"));
        ChannelDO channel = admin.findForUpdate(located.id());
        ObjectNode diff = repository.diffForUpdate(id).orElseThrow(() -> rejected("同步差异不存在"));
        if (!"pending".equals(diff.path("status").asText())) throw rejected("同步差异已处理，请重新同步");
        CatalogEntry entry = ChannelJson.readCatalog(channel.modelCatalogJson(), mapper).stream()
                .filter(e -> modelId.equals(e.modelId())).findFirst().orElseThrow(() -> rejected("渠道模型已移除"));
        JsonNode candidate = diff.path("candidate_snapshot");
        if (!entry.upstreamModelId().equals(candidate.path("upstream_model_id").asText())) {
            throw rejected("上游模型 ID 已修改，请重新同步");
        }
        java.util.Optional<ObjectNode> locked = repository.findForUpdate(modelId);
        ObjectNode current = locked.orElseGet(() -> missing(modelId));
        ObjectNode applied = mapper.createObjectNode();
        List<String> columns = new java.util.ArrayList<>();
        for (String field : fields) {
            JsonNode item = java.util.stream.StreamSupport.stream(diff.path("items").spliterator(), false)
                    .filter(i -> field.equals(i.path("field").asText())).findFirst()
                    .orElseThrow(() -> rejected("确认字段不在差异列表中"));
            if (!sameValue(diffValue(current, field), item.path("before"))) {
                throw rejected("快照已变化，请重新同步");
            }
            for (String column : "capabilities".equals(field)
                    ? List.of("capabilities_raw", "capabilities_norm") : List.of(field)) {
                if (!columns.contains(column)) columns.add(column);
                applied.set(column, candidate.path(column));
            }
        }
        if (!repository.decide(id, !fields.isEmpty(), actor)) throw rejected("同步差异已处理，请重新同步");
        if (!fields.isEmpty()) {
            applied.put("upstream_model_id", entry.upstreamModelId());
            applied.put("synced_at", Instant.now().toString());
            if (locked.isPresent()) {
                repository.applyUpstream(modelId, columns, applied);
            } else {
                current.setAll(applied);
                repository.save(current);
            }
        }
        audit.write("admin.channel.models.updated", "model_channel", channel.id(), null,
                Map.of("diff_id", id, "confirmed_fields", fields));
        ObjectNode result = mapper.createObjectNode();
        result.put("id", id);
        result.put("status", fields.isEmpty() ? "discarded" : "applied");
        return result;
    }

    private boolean sameValue(JsonNode left, JsonNode right) {
        // JDBC BIGINT 与 JSON 小整数的节点类型不同，比较前统一为 JSON 类型。
        return mapper.readTree(left.toString()).equals(mapper.readTree(right.toString()));
    }

    private JsonNode diffValue(JsonNode snapshot, String field) {
        if (!"capabilities".equals(field)) return snapshot.path(field);
        ObjectNode result = mapper.createObjectNode();
        result.set("raw", snapshot.path("capabilities_raw"));
        result.set("norm", snapshot.path("capabilities_norm"));
        return result;
    }

    public void remove(String modelId) {
        repository.remove(modelId);
    }

    private static ApiException rejected(String detail) {
        return new ApiException(ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST, detail);
    }
}
