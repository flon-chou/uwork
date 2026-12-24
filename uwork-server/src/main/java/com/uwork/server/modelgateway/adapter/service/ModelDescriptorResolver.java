package com.uwork.server.modelgateway.adapter.service;

import com.uwork.server.common.BillingProfile;
import com.uwork.server.common.ModelDescriptorPort;
import com.uwork.server.common.ModelPurpose;
import com.uwork.server.modelgateway.adapter.model.CatalogEntry;
import com.uwork.server.modelgateway.adapter.model.DescriptorSource;
import com.uwork.server.modelgateway.adapter.model.ModelDescriptor;
import com.uwork.server.modelgateway.adapter.model.ModelMetadataRegistry;
import com.uwork.server.modelgateway.adapter.model.PriceTypeBinding;
import com.uwork.server.modelgateway.channel.dao.ChannelRepository;
import com.uwork.server.modelgateway.channel.dao.ModelSyncRepository;
import com.uwork.server.modelgateway.channel.model.ChannelDO;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeSet;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 规范化模型描述解析器（§6.5.7）：读取渠道目录、快照 operator_overrides 与供应商元数据登记，
 * 按「运营覆盖 > 登记 > unknown」生成 ModelDescriptor。
 * capabilities 只用于展示与筛选，不参与用途、计价形态、维度、就绪、路由或默认模型选择。
 */
@Service
public class ModelDescriptorResolver implements ModelDescriptorPort {

    private final ChannelRepository channels;
    private final ModelSyncRepository snapshots;
    private final ModelMetadataRegistry registry;
    private final ObjectMapper mapper;

    public ModelDescriptorResolver(
            ChannelRepository channels,
            ModelSyncRepository snapshots,
            ModelMetadataRegistry registry,
            ObjectMapper mapper) {
        this.channels = channels;
        this.snapshots = snapshots;
        this.registry = registry;
        this.mapper = mapper;
    }

    /** 按平台模型 ID 解析：渠道目录条目（若存在）＋快照覆盖＋登记。 */
    public ModelDescriptor resolve(String modelId) {
        String provider = providerOf(modelId);
        CatalogEntry entry = null;
        String upstream = upstreamOf(modelId);
        for (ChannelDO channel : channels.list()) {
            for (CatalogEntry candidate : ChannelJson.readCatalog(channel.modelCatalogJson(), mapper)) {
                if (modelId != null && modelId.equals(candidate.modelId())) {
                    entry = candidate;
                    provider = channel.provider();
                    upstream = candidate.upstreamModelId();
                    break;
                }
            }
            if (entry != null) break;
        }
        JsonNode snapshot = modelId == null ? null : snapshots.find(modelId).orElse(null);
        return resolve(provider, modelId, upstream, entry, snapshot);
    }

    @Override
    public ModelPurpose purposeOf(String modelId) {
        return resolve(modelId).purpose();
    }

    @Override
    public BillingProfile billingProfileOf(String modelId) {
        return resolve(modelId).billingProfile();
    }

    /** 直接按渠道目录条目与快照解析（批量目录视图复用，不逐模型重复查库）。 */
    public ModelDescriptor resolve(String provider, CatalogEntry entry, JsonNode snapshot) {
        return resolve(provider, entry.modelId(), entry.upstreamModelId(), entry, snapshot);
    }

    public ModelDescriptor resolve(
            String provider, String modelId, String upstreamModelId, CatalogEntry entry, JsonNode snapshot) {
        String safeUpstream = upstreamModelId == null || upstreamModelId.isBlank()
                ? (entry == null ? modelId : entry.upstreamModelId()) : upstreamModelId;
        Optional<ModelMetadataRegistry.Entry> registered =
                registry.find(provider, safeUpstream);
        JsonNode overrides = snapshot == null ? null : snapshot.path("operator_overrides");
        boolean overridesObject = overrides != null && overrides.isObject();

        OverridePurpose overridePurpose = parsePurposeOverride(overridesObject ? overrides : null);
        OverrideProfile overrideProfile = parseProfileOverride(overridesObject ? overrides : null);
        boolean purposeOrProfileOverridden = overridePurpose.present || overrideProfile.present;

        ModelPurpose purpose;
        BillingProfile profile;
        boolean operatorUsed = purposeOrProfileOverridden;
        boolean registryUsed = false;
        if (purposeOrProfileOverridden) {
            if (overridePurpose.invalid || overrideProfile.invalid) {
                purpose = ModelPurpose.UNKNOWN;
                profile = BillingProfile.UNKNOWN;
            } else if (overridePurpose.present && overrideProfile.present) {
                if (modelProfileMatches(overridePurpose.value, overrideProfile.value)) {
                    purpose = overridePurpose.value;
                    profile = overrideProfile.value;
                } else {
                    purpose = ModelPurpose.UNKNOWN;
                    profile = BillingProfile.UNKNOWN;
                }
            } else if (overridePurpose.present) {
                purpose = overridePurpose.value;
                profile = ModelMetadataRegistry.profileFor(purpose);
            } else {
                profile = overrideProfile.value;
                purpose = ModelMetadataRegistry.purposeFor(profile);
            }
        } else if (registered.isPresent()) {
            purpose = registered.get().purpose();
            profile = registered.get().billingProfile();
            registryUsed = true;
        } else {
            purpose = ModelPurpose.UNKNOWN;
            profile = BillingProfile.UNKNOWN;
        }

        // 维度规格：仅向量模型解析；未知模型没有登记且无运营补齐时保持空规格（不可用）。
        List<Integer> options = List.of();
        Integer dimensionDefault = null;
        Integer effectiveDimension = null;
        boolean dimensionOverrideApplied = false;
        if (purpose == ModelPurpose.EMBEDDING) {
            List<Integer> registryOptions = registryUsed || registered.isPresent()
                    ? registered.map(ModelMetadataRegistry.Entry::dimensionOptions).orElse(List.of())
                    : List.of();
            Integer registryDefault = registered.map(ModelMetadataRegistry.Entry::dimensionDefault).orElse(null);
            OverrideInts ovOptions = parseIntsOverride(overridesObject ? overrides : null,
                    "embedding_dimension_options");
            OverrideInt ovDefault = parseIntOverride(overridesObject ? overrides : null,
                    "embedding_dimension_default");
            OverrideInt ovEffective = parseIntOverride(overridesObject ? overrides : null,
                    "embedding_dimensions");
            if (ovOptions.present || ovDefault.present || ovEffective.present) {
                dimensionOverrideApplied = true;
                operatorUsed = true;
            }
            if (ovOptions.invalid || ovDefault.invalid || ovEffective.invalid) {
                options = List.of();
                dimensionDefault = null;
                effectiveDimension = null;
            } else {
                options = ovOptions.present ? ovOptions.values : registryOptions;
                Integer candidateDefault = ovDefault.present ? ovDefault.value : registryDefault;
                if (candidateDefault != null && !options.contains(candidateDefault)) {
                    candidateDefault = null;
                }
                dimensionDefault = candidateDefault;
                Integer candidateEffective = ovEffective.present ? ovEffective.value : candidateDefault;
                effectiveDimension = candidateEffective != null && options.contains(candidateEffective)
                        ? candidateEffective : null;
            }
        }

        // 展示能力：目录运营覆盖（非空）> 快照归一；登记仅在与解析用途一致时补展示能力（重排补 rerank）。
        List<String> capabilities = resolveCapabilities(entry, snapshot, registered, purpose);

        Map<String, PriceTypeBinding> bindings = Map.of();
        if (registered.isPresent() && registered.get().purpose() == purpose
                && registered.get().billingProfile() == profile) {
            bindings = registered.get().priceTypeBindings();
        }

        DescriptorSource source;
        if (operatorUsed) {
            source = DescriptorSource.OPERATOR;
        } else if (registryUsed) {
            source = DescriptorSource.REGISTRY;
        } else if (!dimensionOverrideApplied && purpose == ModelPurpose.UNKNOWN) {
            source = DescriptorSource.UNKNOWN;
        } else {
            source = DescriptorSource.UNKNOWN;
        }
        return new ModelDescriptor(
                modelId, safeUpstream, purpose, profile, capabilities,
                options, dimensionDefault, effectiveDimension, bindings, source);
    }

    private static boolean modelProfileMatches(ModelPurpose purpose, BillingProfile profile) {
        return ModelMetadataRegistry.profileFor(purpose) == profile;
    }

    private List<String> resolveCapabilities(
            CatalogEntry entry, JsonNode snapshot, Optional<ModelMetadataRegistry.Entry> registered,
            ModelPurpose purpose) {
        Set<String> labels = new LinkedHashSet<>();
        if (entry != null && !entry.capabilities().isEmpty()) {
            labels.addAll(entry.capabilities());
        } else if (snapshot != null) {
            JsonNode normalized = snapshot.path("capabilities_norm");
            if (normalized.isArray()) {
                for (JsonNode item : normalized) {
                    if (item.isTextual()) labels.add(item.asText());
                }
            }
        }
        if (registered.isPresent() && registered.get().purpose() == purpose) {
            labels.addAll(registered.get().capabilities());
        }
        List<String> ordered = new ArrayList<>();
        for (String label : CatalogEntry.CAPABILITY_ORDER) {
            if (labels.contains(label)) ordered.add(label);
        }
        return List.copyOf(ordered);
    }

    private record OverridePurpose(boolean present, boolean invalid, ModelPurpose value) {}

    private static OverridePurpose parsePurposeOverride(JsonNode overrides) {
        if (overrides == null || !overrides.has("model_purpose") || overrides.get("model_purpose").isNull()) {
            return new OverridePurpose(false, false, null);
        }
        JsonNode value = overrides.get("model_purpose");
        if (!value.isTextual()) {
            return new OverridePurpose(true, true, null);
        }
        ModelPurpose parsed = ModelPurpose.ofCode(value.asText());
        if (parsed == null || parsed == ModelPurpose.UNKNOWN) {
            return new OverridePurpose(true, true, null);
        }
        return new OverridePurpose(true, false, parsed);
    }

    private record OverrideProfile(boolean present, boolean invalid, BillingProfile value) {}

    private static OverrideProfile parseProfileOverride(JsonNode overrides) {
        if (overrides == null || !overrides.has("billing_profile") || overrides.get("billing_profile").isNull()) {
            return new OverrideProfile(false, false, null);
        }
        JsonNode value = overrides.get("billing_profile");
        if (!value.isTextual()) {
            return new OverrideProfile(true, true, null);
        }
        BillingProfile parsed = BillingProfile.ofCode(value.asText());
        if (parsed == null || parsed == BillingProfile.UNKNOWN) {
            return new OverrideProfile(true, true, null);
        }
        return new OverrideProfile(true, false, parsed);
    }

    private record OverrideInt(boolean present, boolean invalid, Integer value) {}

    private static OverrideInt parseIntOverride(JsonNode overrides, String field) {
        if (overrides == null || !overrides.has(field) || overrides.get(field).isNull()) {
            return new OverrideInt(false, false, null);
        }
        JsonNode value = overrides.get(field);
        if (!value.isIntegralNumber() || !value.canConvertToInt() || value.asInt() <= 0) {
            return new OverrideInt(true, true, null);
        }
        return new OverrideInt(true, false, value.asInt());
    }

    private record OverrideInts(boolean present, boolean invalid, List<Integer> values) {}

    private static OverrideInts parseIntsOverride(JsonNode overrides, String field) {
        if (overrides == null || !overrides.has(field) || overrides.get(field).isNull()) {
            return new OverrideInts(false, false, List.of());
        }
        JsonNode value = overrides.get(field);
        if (!value.isArray() || value.isEmpty()) {
            return new OverrideInts(true, true, List.of());
        }
        TreeSet<Integer> unique = new TreeSet<>();
        for (JsonNode item : value) {
            if (!item.isIntegralNumber() || !item.canConvertToInt() || item.asInt() <= 0) {
                return new OverrideInts(true, true, List.of());
            }
            if (!unique.add(item.asInt())) {
                return new OverrideInts(true, true, List.of());
            }
        }
        return new OverrideInts(true, false, List.copyOf(unique));
    }

    public static String providerOf(String modelId) {
        if (modelId == null) return "";
        int slash = modelId.indexOf('/');
        return slash > 0 ? modelId.substring(0, slash) : "";
    }

    public static String upstreamOf(String modelId) {
        if (modelId == null) return "";
        int slash = modelId.indexOf('/');
        return slash >= 0 ? modelId.substring(slash + 1) : modelId;
    }
}
