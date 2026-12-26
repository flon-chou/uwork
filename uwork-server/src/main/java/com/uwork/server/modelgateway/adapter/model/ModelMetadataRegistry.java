package com.uwork.server.modelgateway.adapter.model;

import com.uwork.server.common.BillingProfile;
import com.uwork.server.common.ModelPurpose;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeSet;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 供应商模型元数据代码资产（db/model_metadata_registry.json）。
 * 按 provider + upstream_model_id 登记已知模型；未登记返回 empty（由解析器得出 unknown，禁止回退 chat）。
 */
@Component
public class ModelMetadataRegistry {

    public static final String RESOURCE = "db/model_metadata_registry.json";
    private static final Set<String> PLATFORM_DIMENSIONS =
            Set.of("input_uncached", "cache_read", "cache_write", "output", "thinking_output");

    /** 单条登记：用途、计价形态、展示能力、维度规格与供应商价格 type 绑定。 */
    public record Entry(
            String provider,
            String upstreamModelId,
            ModelPurpose purpose,
            BillingProfile billingProfile,
            List<String> capabilities,
            List<Integer> dimensionOptions,
            Integer dimensionDefault,
            Map<String, PriceTypeBinding> priceTypeBindings) {

        public Entry {
            capabilities = capabilities == null ? List.of() : List.copyOf(capabilities);
            dimensionOptions = dimensionOptions == null ? List.of() : List.copyOf(dimensionOptions);
            priceTypeBindings = priceTypeBindings == null ? Map.of() : Map.copyOf(priceTypeBindings);
        }
    }

    private final Map<String, Entry> entries;

    @Autowired
    public ModelMetadataRegistry(ObjectMapper mapper) {
        this(loadTree(mapper));
    }

    /** 供加载校验测试注入任意登记树；正常运行时由类路径资源解析。 */
    ModelMetadataRegistry(JsonNode root) {
        this.entries = load(root);
    }

    private static JsonNode loadTree(ObjectMapper mapper) {
        ClassPathResource resource = new ClassPathResource(RESOURCE);
        try (InputStream input = resource.getInputStream()) {
            return mapper.readTree(input);
        } catch (IOException e) {
            throw new IllegalStateException("模型元数据登记资源加载失败", e);
        }
    }

    private static Map<String, Entry> load(JsonNode root) {
        JsonNode providers = root == null ? null : root.path("providers");
        if (providers == null || !providers.isObject() || providers.isEmpty()) {
            throw new IllegalStateException("模型元数据登记缺少 providers 对象");
        }
        Map<String, Entry> loaded = new LinkedHashMap<>();
        for (String provider : providers.propertyNames()) {
            JsonNode models = providers.path(provider).path("models");
            if (!models.isObject() || models.isEmpty()) {
                throw new IllegalStateException("模型元数据登记缺少 models 对象：" + provider);
            }
            for (String upstreamId : models.propertyNames()) {
                String key = key(provider, upstreamId);
                if (loaded.containsKey(key)) {
                    throw new IllegalStateException("模型元数据登记重复：" + key);
                }
                loaded.put(key, parseEntry(provider, upstreamId, models.path(upstreamId)));
            }
        }
        return Map.copyOf(loaded);
    }

    private static Entry parseEntry(String provider, String upstreamId, JsonNode node) {
        if (node == null || !node.isObject()) {
            throw new IllegalStateException("模型元数据登记条目格式无效：" + provider + "/" + upstreamId);
        }
        String purposeCode = requiredText(node, "purpose");
        ModelPurpose purpose = ModelPurpose.ofCode(purposeCode);
        if (purpose == null || purpose == ModelPurpose.UNKNOWN) {
            throw new IllegalStateException("模型元数据登记 purpose 非法：" + provider + "/" + upstreamId);
        }
        String profileCode = requiredText(node, "billing_profile");
        BillingProfile profile = BillingProfile.ofCode(profileCode);
        if (profile == null || profile == BillingProfile.UNKNOWN) {
            throw new IllegalStateException("模型元数据登记 billing_profile 非法：" + provider + "/" + upstreamId);
        }
        if (!profileFor(purpose).equals(profile)) {
            throw new IllegalStateException("模型元数据登记 purpose 与 billing_profile 不一致：" + provider + "/" + upstreamId);
        }
        List<String> capabilities = new ArrayList<>();
        JsonNode caps = node.path("capabilities");
        if (!caps.isMissingNode() && !caps.isNull()) {
            if (!caps.isArray()) {
                throw new IllegalStateException("模型元数据登记 capabilities 必须是数组");
            }
            Set<String> present = new TreeSet<>();
            for (JsonNode cap : caps) {
                if (!cap.isTextual() || !CatalogEntry.CAPABILITIES.contains(cap.asText())) {
                    throw new IllegalStateException("模型元数据登记含未登记能力标签：" + cap);
                }
                present.add(cap.asText());
            }
            for (String label : CatalogEntry.CAPABILITY_ORDER) {
                if (present.contains(label)) capabilities.add(label);
            }
        }
        List<Integer> options = List.of();
        Integer dimensionDefault = null;
        JsonNode optionsNode = node.path("dimension_options");
        if (!optionsNode.isMissingNode() && !optionsNode.isNull()) {
            options = parsePositiveInts(optionsNode, "dimension_options");
        }
        JsonNode defaultNode = node.path("dimension_default");
        if (!defaultNode.isMissingNode() && !defaultNode.isNull()) {
            if (!defaultNode.isIntegralNumber() || !defaultNode.canConvertToInt() || defaultNode.asInt() <= 0) {
                throw new IllegalStateException("模型元数据登记 dimension_default 必须为正整数");
            }
            dimensionDefault = defaultNode.asInt();
        }
        if (purpose == ModelPurpose.EMBEDDING) {
            if (options.isEmpty()) {
                throw new IllegalStateException("向量模型登记必须提供 dimension_options：" + provider + "/" + upstreamId);
            }
            if (dimensionDefault == null || !options.contains(dimensionDefault)) {
                throw new IllegalStateException("向量模型登记 dimension_default 必须属于 dimension_options："
                        + provider + "/" + upstreamId);
            }
        } else if (!options.isEmpty() || dimensionDefault != null) {
            throw new IllegalStateException("非向量模型不得登记向量维度规格：" + provider + "/" + upstreamId);
        }
        Map<String, PriceTypeBinding> bindings = new LinkedHashMap<>();
        JsonNode bindingsNode = node.path("price_type_bindings");
        if (!bindingsNode.isMissingNode() && !bindingsNode.isNull()) {
            if (!bindingsNode.isObject()) {
                throw new IllegalStateException("模型元数据登记 price_type_bindings 必须是对象");
            }
            for (String type : bindingsNode.propertyNames()) {
                JsonNode binding = bindingsNode.path(type);
                String modeCode = requiredText(binding, "mode");
                PriceCallMode mode = PriceCallMode.ofCode(modeCode);
                if (mode == null) {
                    throw new IllegalStateException("模型元数据登记价格调用模式非法：" + modeCode);
                }
                String dimension = requiredText(binding, "platform_dimension");
                if (!PLATFORM_DIMENSIONS.contains(dimension)) {
                    throw new IllegalStateException("模型元数据登记价格维度非法：" + dimension);
                }
                bindings.put(type, new PriceTypeBinding(mode, dimension));
            }
        }
        return new Entry(provider, upstreamId, purpose, profile, capabilities, options, dimensionDefault, bindings);
    }

    private static List<Integer> parsePositiveInts(JsonNode array, String field) {
        if (!array.isArray() || array.isEmpty()) {
            throw new IllegalStateException("模型元数据登记 " + field + " 必须是非空数组");
        }
        java.util.TreeSet<Integer> values = new java.util.TreeSet<>();
        for (JsonNode item : array) {
            if (!item.isIntegralNumber() || !item.canConvertToInt() || item.asInt() <= 0) {
                throw new IllegalStateException("模型元数据登记 " + field + " 元素必须为正整数");
            }
            if (!values.add(item.asInt())) {
                throw new IllegalStateException("模型元数据登记 " + field + " 不得重复");
            }
        }
        return List.copyOf(values);
    }

    private static String requiredText(JsonNode node, String field) {
        JsonNode value = node.path(field);
        if (!value.isTextual() || value.asText().isBlank()) {
            throw new IllegalStateException("模型元数据登记缺少非空字段：" + field);
        }
        return value.asText();
    }

    public static BillingProfile profileFor(ModelPurpose purpose) {
        return switch (purpose) {
            case CHAT -> BillingProfile.CHAT_TOKEN;
            case EMBEDDING -> BillingProfile.EMBEDDING_INPUT;
            case RERANK -> BillingProfile.RERANK_INPUT;
            case DECISION -> BillingProfile.DECISION_INPUT;
            case UNKNOWN -> BillingProfile.UNKNOWN;
        };
    }

    public static ModelPurpose purposeFor(BillingProfile profile) {
        return switch (profile) {
            case CHAT_TOKEN -> ModelPurpose.CHAT;
            case EMBEDDING_INPUT -> ModelPurpose.EMBEDDING;
            case RERANK_INPUT -> ModelPurpose.RERANK;
            case DECISION_INPUT -> ModelPurpose.DECISION;
            case UNKNOWN -> ModelPurpose.UNKNOWN;
        };
    }

    public Optional<Entry> find(String provider, String upstreamModelId) {
        if (provider == null || upstreamModelId == null) return Optional.empty();
        return Optional.ofNullable(entries.get(key(provider, upstreamModelId)));
    }

    private static String key(String provider, String upstreamModelId) {
        return provider + "\n" + upstreamModelId;
    }
}
