package com.uwork.server.modelgateway.channel.service;

import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.AuditPort;
import com.uwork.server.common.BillingProfile;
import com.uwork.server.modelgateway.adapter.model.CatalogEntry;
import com.uwork.server.modelgateway.adapter.model.ModelDescriptor;
import com.uwork.server.modelgateway.adapter.model.ModelMetadataRegistry;
import com.uwork.server.common.ModelPurpose;
import com.uwork.server.modelgateway.adapter.service.ChannelJson;
import com.uwork.server.modelgateway.adapter.service.ModelDescriptorResolver;
import com.uwork.server.modelgateway.channel.dao.ChannelRepository;
import com.uwork.server.modelgateway.channel.dao.ModelSyncRepository;
import com.uwork.server.modelgateway.channel.model.ChannelDO;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

@Service
public class ModelSyncSnapshotService {
    private static final List<String> DIFF_FIELDS = List.of("capabilities", "thinking_levels",
            "context_window", "max_input_tokens",
            "max_output_tokens", "embedding_dimensions", "max_reasoning_tokens",
            "reasoning_max_input_tokens", "reasoning_max_output_tokens",
            "name", "description", "provider", "inference_provider", "request_modality", "response_modality",
            "features", "published_time", "equivalent_snapshot", "offline_info");
    private final ModelSyncRepository repository;
    private final ChannelRepository channels;
    private final ChannelAdminService admin;
    private final ObjectMapper mapper;
    private final AuditPort audit;
    private final UpstreamPriceSyncService priceSync;
    private final ModelMetadataRegistry registry;
    private final ModelDescriptorResolver descriptors;

    public ModelSyncSnapshotService(ModelSyncRepository repository, ChannelRepository channels,
            ChannelAdminService admin, ObjectMapper mapper, AuditPort audit,
            UpstreamPriceSyncService priceSync) {
        this(repository, channels, admin, mapper, audit, priceSync, new ModelMetadataRegistry(mapper),
                new ModelDescriptorResolver(channels, repository, new ModelMetadataRegistry(mapper), mapper));
    }

    @org.springframework.beans.factory.annotation.Autowired
    public ModelSyncSnapshotService(ModelSyncRepository repository, ChannelRepository channels,
            ChannelAdminService admin, ObjectMapper mapper, AuditPort audit,
            UpstreamPriceSyncService priceSync, ModelMetadataRegistry registry,
            ModelDescriptorResolver descriptors) {
        this.repository = repository;
        this.channels = channels;
        this.admin = admin;
        this.mapper = mapper;
        this.audit = audit;
        this.priceSync = priceSync;
        this.registry = registry;
        this.descriptors = descriptors;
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
        java.util.Map<String, String> modelProviders = new java.util.HashMap<>();
        channels.list().forEach(c -> ChannelJson.readCatalog(c.modelCatalogJson(), mapper).forEach(e -> {
            if (entries.putIfAbsent(e.modelId(), e) == null) modelProviders.put(e.modelId(), c.provider());
        }));
        java.util.Map<String, ObjectNode> sources = repository.findAll();
        return (modelId, view) -> {
            ObjectNode result = mapper.valueToTree(view);
            JsonNode overlayDefault = result.path("default_level");
            result.setAll(display(modelId, entries.get(modelId),
                    sources.containsKey(modelId) ? sources.get(modelId) : missing(modelId), management,
                    modelProviders.get(modelId), overlayDefault));
            return result;
        };
    }

    private ObjectNode missing(String modelId) {
        ObjectNode result = NativeModelCatalogService.empty(mapper, "");
        result.put("model_id", modelId);
        result.putNull("synced_at");
        return result;
    }

    private ObjectNode display(String modelId, CatalogEntry entry, ObjectNode source, boolean management, String provider,
            JsonNode overlayDefault) {
        ObjectNode result = mapper.createObjectNode();
        ObjectNode origins = mapper.createObjectNode();
        String resolvedProvider = provider == null ? ModelDescriptorResolver.providerOf(modelId) : provider;
        ModelDescriptor descriptor = entry != null
                ? descriptors.resolve(resolvedProvider, entry, source)
                : descriptors.resolve(resolvedProvider, modelId, ModelDescriptorResolver.upstreamOf(modelId),
                        null, source);
        boolean capabilitiesOverridden = entry != null && !entry.capabilities().isEmpty();
        result.set("capabilities", descriptor.capabilities().isEmpty()
                ? (capabilitiesOverridden ? mapper.valueToTree(entry.capabilities()) : source.path("capabilities_norm"))
                : mapper.valueToTree(descriptor.capabilities()));
        origins.put("capabilities", capabilitiesOverridden ? "operator"
                : source.path("capabilities_norm").isNull() ? "unknown" : "upstream");
        for (String field : List.of("context_window", "max_output_tokens")) {
            JsonNode override = source.path("operator_overrides").path(field);
            boolean maintained = !override.isMissingNode() && !override.isNull();
            result.set(field, maintained ? override : source.path(field));
            origins.put(field, maintained ? "operator" : source.path(field).isNull() ? "unknown" : "upstream");
        }
        JsonNode overridesNode = source.path("operator_overrides");
        boolean dimensionOperator = overridesNode.has("embedding_dimensions")
                || overridesNode.has("embedding_dimension_default")
                || overridesNode.has("embedding_dimension_options");
        Integer effectiveDimension = descriptor.effectiveDimension();
        if (descriptor.purpose() == ModelPurpose.EMBEDDING && effectiveDimension != null) {
            result.put("embedding_dimensions", effectiveDimension);
            origins.put("embedding_dimensions", dimensionOperator ? "operator"
                    : descriptor.source() == com.uwork.server.modelgateway.adapter.model.DescriptorSource.REGISTRY
                            ? "registry" : "unknown");
        } else {
            // 向量维度仅向量模型有效维度有值：非向量模型或未补齐恒 null，不外显未登记上游值
            result.putNull("embedding_dimensions");
            origins.put("embedding_dimensions", "unknown");
        }
        // 思考档位：运营覆盖（仅支持档位）优先，其次上游/文档预置
        // 生效默认档：覆盖层业务默认档（模型配置唯一入口，且须属支持档位）否则快照预置推导值（含回落规则）
        JsonNode overrides = source.path("operator_overrides");
        boolean levelsOverridden = overrides.has("thinking_levels") && !overrides.path("thinking_levels").isNull();
        JsonNode levelsNode = levelsOverridden ? overrides.path("thinking_levels") : source.path("thinking_levels");
        List<String> supported = levelsNode.isArray()
                ? ThinkingLevelPolicy.intersect(levelsNode) : null;
        result.set("thinking_levels", supported == null ? mapper.nullNode() : mapper.valueToTree(supported));
        origins.put("thinking_levels", levelsOverridden ? "operator"
                : source.path("thinking_levels").isNull() ? "unknown"
                        : "deepseek".equals(provider) ? "upstream" : "preset");
        String snapshotDefault = source.path("default_level").isTextual()
                ? source.path("default_level").asText() : null;
        boolean overlayText = overlayDefault != null && overlayDefault.isTextual();
        boolean overlayApplied = overlayText && supported != null && supported.contains(overlayDefault.asText());
        String effectiveDefault = ThinkingLevelPolicy.resolveDefault(supported,
                overlayApplied ? overlayDefault.asText() : snapshotDefault);
        if (effectiveDefault == null) result.putNull("default_level");
        else result.put("default_level", effectiveDefault);
        origins.put("default_level", overlayApplied ? "operator"
                : snapshotDefault == null ? "unknown"
                        : "deepseek".equals(provider) ? "upstream" : "preset");
        if (management) {
            result.set("capabilities_raw", source.path("capabilities_raw"));
            result.set("synced_at", source.path("synced_at"));
            // 读时过滤历史残留的 default_level 覆盖键（默认档只在模型配置设置，不接受快照层覆盖）
            ObjectNode shownOverrides = overrides.isObject()
                    ? (ObjectNode) overrides.deepCopy() : mapper.createObjectNode();
            shownOverrides.remove("default_level");
            result.set("operator_overrides", shownOverrides);
            result.set("field_sources", origins);
            // 覆盖层实际存储值（可空）：模型配置表单以此为准，不把生效值回写覆盖存储值
            if (overlayText) result.put("default_level_override", overlayDefault.asText());
            else result.putNull("default_level_override");
            String hint = entry == null || source.path("thinking_levels").isNull() ? null
                    : ThinkingLevelPolicy.familyInferenceHint(provider, entry.upstreamModelId());
            if (hint == null) result.putNull("thinking_levels_hint");
            else result.put("thinking_levels_hint", hint);
        }
        return result;
    }

    /** 管理端单模型视图（与 {@link #adminEnricher} 同口径）。 */
    public ObjectNode adminEnrich(String modelId, Object view) {
        ChannelDO owner = null;
        CatalogEntry entry = null;
        for (ChannelDO channel : channels.list()) {
            for (CatalogEntry candidate : ChannelJson.readCatalog(channel.modelCatalogJson(), mapper)) {
                if (modelId.equals(candidate.modelId())) {
                    owner = channel;
                    entry = candidate;
                    break;
                }
            }
            if (entry != null) break;
        }
        ObjectNode result = mapper.valueToTree(view);
        JsonNode overlayDefault = result.path("default_level");
        result.setAll(display(modelId, entry, upstream(modelId), true, owner == null ? null : owner.provider(), overlayDefault));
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
        patchWindows(modelId, ModelDescriptorResolver.providerOf(modelId), upstreamId, patch);
    }

    /**
     * 运营覆盖写入快照 operator_overrides（重新同步不冲掉）：
     * 窗口、向量维度与规格、模型用途、计价形态、思考档位；默认档只在覆盖层设置（读时清理残留键）。
     * 覆盖值必须通过枚举、非空正整数数组、正整数与维度允许值校验。
     */
    public void patchWindows(String modelId, String provider, String upstreamId, JsonNode patch) {
        ObjectNode value = repository.findForUpdate(modelId).orElseGet(() -> missing(modelId));
        value.put("upstream_model_id", upstreamId);
        if (value.path("synced_at").isNull()) value.put("synced_at", Instant.now().toString());
        ObjectNode overrides = value.path("operator_overrides").isObject()
                ? (ObjectNode) value.path("operator_overrides").deepCopy()
                : mapper.createObjectNode();
        for (String field : List.of("context_window", "max_output_tokens")) {
            if (!patch.has(field)) continue;
            JsonNode item = patch.get(field);
            if (item.isNull()) {
                overrides.remove(field);
            } else {
                if (!item.isIntegralNumber() || !item.canConvertToLong() || item.asLong() <= 0) {
                    throw new IllegalArgumentException(field + " 必须为正整数或 null");
                }
                overrides.set(field, item);
            }
        }
        if (patch.has("embedding_dimensions")) {
            JsonNode item = patch.get("embedding_dimensions");
            if (item.isNull()) {
                overrides.remove("embedding_dimensions");
            } else {
                if (!item.isIntegralNumber() || !item.canConvertToInt() || item.asInt() <= 0) {
                    throw new IllegalArgumentException("embedding_dimensions 必须为正整数或 null");
                }
                overrides.set("embedding_dimensions", item.deepCopy());
            }
        }
        if (patch.has("model_purpose")) {
            JsonNode item = patch.get("model_purpose");
            if (item.isNull()) {
                overrides.remove("model_purpose");
            } else {
                ModelPurpose purpose = item.isTextual() ? ModelPurpose.ofCode(item.asText()) : null;
                if (purpose == null || purpose == ModelPurpose.UNKNOWN) {
                    throw new IllegalArgumentException("model_purpose 必须是 chat/embedding/rerank/decision");
                }
                overrides.put("model_purpose", purpose.code());
            }
        }
        if (patch.has("billing_profile")) {
            JsonNode item = patch.get("billing_profile");
            if (item.isNull()) {
                overrides.remove("billing_profile");
            } else {
                BillingProfile profile = item.isTextual() ? BillingProfile.ofCode(item.asText()) : null;
                if (profile == null || profile == BillingProfile.UNKNOWN) {
                    throw new IllegalArgumentException("billing_profile 必须是已登记 profile");
                }
                overrides.put("billing_profile", profile.code());
            }
        }
        if (patch.has("embedding_dimension_options")) {
            JsonNode item = patch.get("embedding_dimension_options");
            if (item.isNull()) {
                overrides.remove("embedding_dimension_options");
            } else {
                if (!item.isArray() || item.isEmpty()) {
                    throw new IllegalArgumentException("embedding_dimension_options 不能为空");
                }
                java.util.TreeSet<Integer> unique = new java.util.TreeSet<>();
                for (JsonNode element : item) {
                    if (!element.isIntegralNumber() || !element.canConvertToInt() || element.asInt() <= 0) {
                        throw new IllegalArgumentException("embedding_dimension_options 元素必须为正整数");
                    }
                    if (!unique.add(element.asInt())) {
                        throw new IllegalArgumentException("embedding_dimension_options 不得重复");
                    }
                }
                overrides.set("embedding_dimension_options", mapper.valueToTree(java.util.List.copyOf(unique)));
            }
        }
        if (patch.has("embedding_dimension_default")) {
            JsonNode item = patch.get("embedding_dimension_default");
            if (item.isNull()) {
                overrides.remove("embedding_dimension_default");
            } else {
                if (!item.isIntegralNumber() || !item.canConvertToInt() || item.asInt() <= 0) {
                    throw new IllegalArgumentException("embedding_dimension_default 必须为正整数或 null");
                }
                overrides.set("embedding_dimension_default", item.deepCopy());
            }
        }
        if (patch.has("thinking_levels")) {
            JsonNode levels = patch.get("thinking_levels");
            if (levels.isNull()) {
                overrides.remove("thinking_levels");
            } else {
                if (!levels.isArray()) throw new IllegalArgumentException("thinking_levels 必须是档位数组或 null");
                java.util.List<String> present = new java.util.ArrayList<>();
                for (JsonNode item : levels) {
                    if (!item.isTextual() || !ThinkingLevelPolicy.LEVELS.contains(item.asText())) {
                        throw new IllegalArgumentException("thinking_levels 含未登记档位：" + item);
                    }
                    if (!present.contains(item.asText())) present.add(item.asText());
                }
                overrides.set("thinking_levels", mapper.valueToTree(
                        ThinkingLevelPolicy.LEVELS.stream().filter(present::contains).toList()));
            }
        }
        // 默认档只由模型配置（覆盖层 default_level）设置：快照不存运营默认档覆盖，清理历史残留键
        overrides.remove("default_level");
        if (patch.has("model_purpose") || patch.has("billing_profile")
                || patch.has("embedding_dimension_options") || patch.has("embedding_dimension_default")
                || patch.has("embedding_dimensions")) {
            validateDescriptorOverrides(modelId, provider, upstreamId, overrides);
        }
        value.set("operator_overrides", overrides);
        repository.save(value);
    }

    /** 覆盖值的一致性校验：用途/形态匹配、默认维度属于允许值、有效维度属于允许值。 */
    private void validateDescriptorOverrides(
            String modelId, String provider, String upstreamId, ObjectNode overrides) {
        ModelPurpose purpose = overrides.has("model_purpose") && overrides.get("model_purpose").isTextual()
                ? ModelPurpose.ofCode(overrides.get("model_purpose").asText()) : null;
        BillingProfile profile = overrides.has("billing_profile") && overrides.get("billing_profile").isTextual()
                ? BillingProfile.ofCode(overrides.get("billing_profile").asText()) : null;
        if (purpose != null && profile != null
                && ModelMetadataRegistry.profileFor(purpose) != profile) {
            throw new IllegalArgumentException("model_purpose 与 billing_profile 不匹配");
        }
        var registered = registry.find(provider, upstreamId);
        java.util.List<Integer> options = readPositiveIntList(overrides.get("embedding_dimension_options"));
        if (options == null) {
            options = registered
                    .filter(entry -> entry.purpose() == ModelPurpose.EMBEDDING)
                    .map(ModelMetadataRegistry.Entry::dimensionOptions)
                    .orElse(java.util.List.of());
        }
        JsonNode defaultNode = overrides.get("embedding_dimension_default");
        Integer dimensionDefault = defaultNode != null && defaultNode.isIntegralNumber()
                && defaultNode.canConvertToInt() && defaultNode.asInt() > 0 ? defaultNode.asInt() : null;
        if (dimensionDefault == null && registered.isPresent()
                && registered.get().purpose() == ModelPurpose.EMBEDDING) {
            dimensionDefault = registered.get().dimensionDefault();
        }
        if (dimensionDefault != null && !options.contains(dimensionDefault)) {
            throw new IllegalArgumentException("embedding_dimension_default 必须属于 embedding_dimension_options");
        }
        JsonNode effectiveNode = overrides.get("embedding_dimensions");
        if (effectiveNode != null && effectiveNode.isIntegralNumber()) {
            int effective = effectiveNode.asInt();
            if (options.isEmpty()) {
                throw new IllegalArgumentException("embedding_dimensions 缺少维度允许值（请先补齐 embedding_dimension_options）");
            }
            if (!options.contains(effective)) {
                throw new IllegalArgumentException("embedding_dimensions 必须属于 embedding_dimension_options");
            }
        }
    }

    private static java.util.List<Integer> readPositiveIntList(JsonNode node) {
        if (node == null || !node.isArray()) return null;
        java.util.List<Integer> values = new java.util.ArrayList<>();
        for (JsonNode item : node) {
            if (!item.isIntegralNumber() || !item.canConvertToInt() || item.asInt() <= 0) return null;
            values.add(item.asInt());
        }
        return values;
    }

    /** 有效能力标签：目录运营覆盖（非空）优先，否则上游快照映射；两者皆无返回 null。 */
    public static List<String> effectiveCapabilities(CatalogEntry entry, JsonNode source) {
        if (entry != null && !entry.capabilities().isEmpty()) {
            return entry.capabilities();
        }
        JsonNode norm = source == null ? null : source.path("capabilities_norm");
        if (norm == null || !norm.isArray()) {
            return null;
        }
        List<String> result = new java.util.ArrayList<>();
        for (JsonNode item : norm) {
            if (item.isTextual()) result.add(item.asText());
        }
        return result;
    }

    /** 向量模型判定：有效能力标签含 embedding。 */
    public static boolean isEmbeddingModel(CatalogEntry entry, JsonNode source) {
        List<String> capabilities = effectiveCapabilities(entry, source);
        return capabilities != null && capabilities.contains("embedding");
    }

    /** 有效向量维度：运营覆盖优先，否则上游快照列；缺失或非正整数返回 null。 */
    public static Integer effectiveEmbeddingDimensions(JsonNode source) {
        if (source == null) return null;
        JsonNode override = source.path("operator_overrides").path("embedding_dimensions");
        JsonNode value = !override.isMissingNode() && !override.isNull()
                ? override : source.path("embedding_dimensions");
        return value.isIntegralNumber() && value.canConvertToInt() && value.asInt() > 0
                ? value.asInt() : null;
    }

    /** 模型有效支持档位（运营维护的档位覆盖优先，否则上游/文档预置）；未知或无档位返回 null。 */
    public List<String> supportedLevels(String modelId) {
        ObjectNode source = repository.find(modelId).orElse(null);
        if (source == null) return null;
        JsonNode overrides = source.path("operator_overrides");
        JsonNode levels = overrides.has("thinking_levels") && !overrides.path("thinking_levels").isNull()
                ? overrides.path("thinking_levels") : source.path("thinking_levels");
        return levels.isArray() ? ThinkingLevelPolicy.intersect(levels) : null;
    }

    public Optional<ObjectNode> createDiff(CatalogEntry entry, ObjectNode candidate, String actor) {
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
        priceSync.change(entry.modelId(), before.path("prices_raw"), candidate.path("prices_raw"))
                .filter(UpstreamPriceSyncService.PriceChange::changed)
                .ifPresent(change -> {
                    ObjectNode item = items.addObject();
                    item.put("field", "prices");
                    item.set("before", change.before());
                    item.set("after", change.after());
                    item.put("operator_maintained", change.operatorMaintained());
                });
        if (items.isEmpty()) {
            return Optional.empty();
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
        return Optional.of(result);
    }

    /**
     * 锁顺序与其他目录写入一致：渠道 → 差异 → 快照。锁前的普通读只用于找到所在渠道；
     * 可重复读下这些普通读会固定事务视图，故持锁后差异与快照一律改用当前读，不复用锁前对象。
     */
    @Transactional
    public ObjectNode confirm(String id, List<String> fields, String actor) {
        if (fields == null || fields.stream().anyMatch(f -> f == null
                || (!"prices".equals(f) && !DIFF_FIELDS.contains(f)))) {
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
            if ("prices".equals(field)) {
                // 价格按当前库状态重算合并（运营维护维度保留）发布新原价版本，并同步快照 prices_raw
                if (!sameValue(priceSync.currentSummary(modelId), item.path("before"))) {
                    throw rejected("快照已变化，请重新同步");
                }
                priceSync.publishConfirmed(modelId, current.path("prices_raw"), candidate.path("prices_raw"));
                if (!columns.contains("prices_raw")) columns.add("prices_raw");
                applied.set("prices_raw", candidate.path("prices_raw"));
                continue;
            }
            if (!sameValue(diffValue(current, field), item.path("before"))) {
                throw rejected("快照已变化，请重新同步");
            }
            List<String> mapped = switch (field) {
                case "capabilities" -> List.of("capabilities_raw", "capabilities_norm");
                // 上游默认档随支持档位一并按候选快照的推导值更新，非独立可确认项
                case "thinking_levels" -> List.of("thinking_levels", "default_level");
                default -> List.of(field);
            };
            for (String column : mapped) {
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
        if ("capabilities".equals(field)) {
            ObjectNode result = mapper.createObjectNode();
            result.set("raw", snapshot.path("capabilities_raw"));
            result.set("norm", snapshot.path("capabilities_norm"));
            return result;
        }
        if ("thinking_levels".equals(field)) {
            // 默认档是支持档位的推导结果：并入档位差异判定，上游仅默认档变化也会生成待确认差异
            ObjectNode result = mapper.createObjectNode();
            result.set("levels", snapshot.path("thinking_levels"));
            result.set("default", snapshot.path("default_level"));
            return result;
        }
        return snapshot.path(field);
    }

    public void remove(String modelId) {
        repository.remove(modelId);
    }

    private static ApiException rejected(String detail) {
        return new ApiException(ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST, detail);
    }
}
