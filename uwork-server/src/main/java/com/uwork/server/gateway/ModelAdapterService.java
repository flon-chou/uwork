package com.uwork.server.gateway;

import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import com.uwork.server.pricing.PriceRepository;
import com.uwork.server.shared.ClockHolder;
import java.io.IOException;
import java.io.InputStream;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeSet;
import java.util.stream.Collectors;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.io.ClassPathResource;
import org.springframework.core.io.Resource;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 模型适配元数据代码资产与商业就绪状态推导。 */
@Service
public class ModelAdapterService {

    private static final Resource SEEDS = new ClassPathResource("db/model_adapter_seeds.json");
    private static final Set<String> LEVELS = Set.of("off", "low", "medium", "high", "max");
    private static final BigDecimal MIN_WINDOW_RATIO = new BigDecimal("0.30");
    private static final BigDecimal MAX_WINDOW_RATIO = new BigDecimal("0.90");
    private static final Set<String> GATEWAY_REQUEST_FIELDS = Arrays
            .stream(GatewayChatRequest.class.getRecordComponents())
            .map(component -> component.getName())
            .collect(Collectors.toUnmodifiableSet());

    private final ObjectMapper mapper;
    private final OverlayRepository overlays;
    private final ChannelRepository channels;
    private final PriceRepository prices;
    private final ClockHolder clock;
    private final ChannelAdapterService channelAdapters;
    private final Map<String, ModelAdapterMetadata> metadata;
    private final List<String> metadataOrder;

    @Autowired
    public ModelAdapterService(
            ObjectMapper mapper,
            OverlayRepository overlays,
            ChannelRepository channels,
            PriceRepository prices,
            ClockHolder clock,
            ChannelAdapterService channelAdapters) {
        this(SEEDS, mapper, overlays, channels, prices, clock, channelAdapters);
    }

    ModelAdapterService(
            Resource seeds,
            ObjectMapper mapper,
            OverlayRepository overlays,
            ChannelRepository channels,
            PriceRepository prices,
            ClockHolder clock,
            ChannelAdapterService channelAdapters) {
        this.mapper = mapper;
        this.overlays = overlays;
        this.channels = channels;
        this.prices = prices;
        this.clock = clock;
        this.channelAdapters = channelAdapters;
        Map<String, ModelAdapterMetadata> loaded = new LinkedHashMap<>();
        JsonNode root;
        try (InputStream input = seeds.getInputStream()) {
            root = mapper.readTree(input);
        } catch (IOException e) {
            throw new IllegalStateException("模型适配元数据资源加载失败", e);
        }
        JsonNode models = root == null ? null : root.path("models");
        if (models == null || !models.isArray()) {
            throw new IllegalStateException("模型适配元数据资源缺少 models 数组");
        }
        for (JsonNode model : models) {
            ModelAdapterMetadata value = parse(model);
            if (loaded.put(value.modelId(), value) != null) {
                throw new IllegalStateException("模型适配元数据 model_id 重复：" + value.modelId());
            }
        }
        metadata = Collections.unmodifiableMap(loaded);
        metadataOrder = List.copyOf(loaded.keySet());
    }

    public List<ModelAdapterMetadata> list() {
        return List.copyOf(metadata.values());
    }

    public Optional<ModelAdapterMetadata> metadata(String modelId) {
        return Optional.ofNullable(metadata.get(modelId));
    }

    public int sortOrder(String modelId) {
        int index = metadataOrder.indexOf(modelId);
        return index < 0 ? Integer.MAX_VALUE : index;
    }

    public List<ModelSnapshot> snapshots() {
        Map<String, OverlayRepository.OverlayRow> overlayByModel = new LinkedHashMap<>();
        for (OverlayRepository.OverlayRow row : overlays.list()) {
            overlayByModel.put(row.modelId(), row);
        }
        List<ChannelRepository.ChannelRow> allChannels = channels.list();
        List<ChannelRepository.ChannelRow> activeChannels = allChannels.stream()
                .filter(channel -> "active".equals(channel.status()))
                .toList();
        // 目录只收录已部署模型（覆盖层／渠道目录／价格），元数据种子仅作能力查询
        Set<String> deployed = new TreeSet<>(overlayByModel.keySet());
        for (ChannelRepository.ChannelRow channel : allChannels) {
            for (CatalogEntry entry : ChannelJson.readCatalog(channel.modelCatalogJson(), mapper)) {
                deployed.add(entry.modelId());
            }
        }
        deployed.addAll(prices.listModelIds());

        List<String> ordered = deployed.stream()
                .sorted(java.util.Comparator.comparingInt(this::sortOrder))
                .collect(Collectors.toList());
        Instant now = clock.now();
        List<ModelSnapshot> result = new ArrayList<>();
        for (int i = 0; i < ordered.size(); i++) {
            result.add(snapshot(
                    ordered.get(i), i, overlayByModel.get(ordered.get(i)), allChannels, activeChannels, now));
        }
        return List.copyOf(result);
    }

    public ModelSnapshot snapshot(String modelId) {
        return findSnapshot(modelId)
                .orElseThrow(() -> new ApiException(
                        ApiError.GATEWAY_MODEL_NOT_FOUND, HttpStatus.NOT_FOUND, "模型不在平台目录：" + modelId));
    }

    private Optional<ModelSnapshot> findSnapshot(String modelId) {
        OverlayRepository.OverlayRow overlay = overlays.find(modelId).orElse(null);
        List<ChannelRepository.ChannelRow> allChannels = channels.list();
        boolean inCatalog = allChannels.stream().anyMatch(channel -> containsModel(channel, modelId));
        boolean known = metadata.containsKey(modelId)
                || overlay != null
                || inCatalog
                || prices.listModelIds().contains(modelId);
        if (!known) {
            return Optional.empty();
        }
        List<ChannelRepository.ChannelRow> activeChannels = allChannels.stream()
                .filter(channel -> "active".equals(channel.status()))
                .toList();
        return Optional.of(snapshot(
                modelId, sortOrder(modelId), overlay, allChannels, activeChannels, clock.now()));
    }

    private ModelSnapshot snapshot(
            String modelId,
            int sortOrder,
            OverlayRepository.OverlayRow overlay,
            List<ChannelRepository.ChannelRow> allChannels,
            List<ChannelRepository.ChannelRow> activeChannels,
            Instant now) {
        ModelAdapterMetadata adapter = metadata.get(modelId);
        List<String> channelIds = new ArrayList<>();
        String provider = adapter == null ? null : adapter.provider();
        for (ChannelRepository.ChannelRow channel : allChannels) {
            if (containsModel(channel, modelId)) {
                if (provider == null) {
                    provider = channel.provider();
                }
                if ("active".equals(channel.status())) {
                    channelIds.add(channel.id());
                }
            }
        }
        if (provider == null) {
            provider = prices.findEffective(modelId, now).map(PriceRepository.PriceRow::provider).orElse("");
        }

        String state;
        String reason;
        if (overlay != null && !overlay.isAvailable()) {
            state = "disabled";
            reason = "模型已下架";
        } else if (overlay == null) {
            state = "pending_config";
            reason = "尚未配置业务默认值";
        } else if (adapter == null) {
            state = "missing_metadata";
            reason = "缺少平台模型适配元数据";
        } else if (channelIds.isEmpty()) {
            state = "missing_channel";
            reason = "没有包含该模型的启用渠道";
        } else if (prices.findEffective(modelId, now).isEmpty()) {
            state = "missing_price";
            reason = "模型无生效用户价格";
        } else {
            boolean costReady = activeChannels.stream()
                    .filter(channel -> containsModel(channel, modelId))
                    .anyMatch(channel -> prices.findEffectiveProvider(channel.provider(), modelId, now).isPresent());
            if (costReady) {
                state = "ready";
                reason = null;
            } else {
                state = "missing_price";
                reason = "候选渠道无生效供应商成本价";
            }
        }
        return new ModelSnapshot(
                modelId, adapter, overlay, state, reason, provider == null ? "" : provider,
                List.copyOf(channelIds), sortOrder);
    }

    private boolean containsModel(ChannelRepository.ChannelRow channel, String modelId) {
        return ChannelJson.readCatalog(channel.modelCatalogJson(), mapper).stream()
                .anyMatch(entry -> modelId.equals(entry.modelId()));
    }

    public void requireReady(String modelId) {
        requireReady(modelId, false);
    }

    public void requireGatewayReady(String modelId) {
        requireReady(modelId, true);
    }

    private void requireReady(String modelId, boolean gateway) {
        Optional<ModelSnapshot> found = findSnapshot(modelId);
        if (found.isPresent() && "ready".equals(found.get().state())) {
            return;
        }
        String reason = found.isPresent() ? found.get().reason() : "模型不在平台目录";
        String state = found.isPresent() ? found.get().state() : "missing_metadata";
        ApiException error = gateway
                ? new ApiException(
                        ApiError.GATEWAY_MODEL_NOT_FOUND,
                        HttpStatus.NOT_FOUND,
                        "模型不可用：" + reason)
                : new ApiException(
                        ApiError.MODEL_NOT_READY, HttpStatus.CONFLICT, "模型未就绪：" + reason);
        throw error.withProperty("reason", reason).withProperty("model_state", state);
    }

    private ModelAdapterMetadata parse(JsonNode node) {
        String modelId = requiredText(node, "model_id");
        String label = requiredText(node, "label");
        String provider = requiredText(node, "provider");
        JsonNode context = node.path("context_size");
        if ((!context.isInt() && !context.isLong()) || context.longValue() <= 0) {
            throw new IllegalStateException("模型适配元数据 context_size 必须为正整数：" + modelId);
        }
        JsonNode levels = node.path("supported_levels");
        if (!levels.isArray() || levels.isEmpty()) {
            throw new IllegalStateException("模型适配元数据 supported_levels 必须是非空数组：" + modelId);
        }
        List<String> supported = new ArrayList<>();
        Set<String> unique = new LinkedHashSet<>();
        for (JsonNode level : levels) {
            if (!level.isTextual() || !LEVELS.contains(level.asText()) || !unique.add(level.asText())) {
                throw new IllegalStateException("模型适配元数据档位非法或重复：" + modelId);
            }
            supported.add(level.asText());
        }
        String defaultLevel = requiredText(node, "default_level");
        if (!supported.contains(defaultLevel)) {
            throw new IllegalStateException("模型适配元数据默认档位不在支持档位内：" + modelId);
        }
        JsonNode ratio = node.path("default_window_ratio");
        if (!ratio.isNumber()) {
            throw new IllegalStateException("模型适配元数据 default_window_ratio 必须是数字：" + modelId);
        }
        BigDecimal windowRatio = ratio.decimalValue();
        if (windowRatio.compareTo(MIN_WINDOW_RATIO) < 0 || windowRatio.compareTo(MAX_WINDOW_RATIO) > 0) {
            throw new IllegalStateException("模型适配元数据窗口比例必须在 0.30～0.90：" + modelId);
        }
        JsonNode levelMap = node.path("level_map");
        if (!levelMap.isObject() || levelMap.size() != supported.size()) {
            throw new IllegalStateException("模型适配元数据 level_map 必须覆盖全部支持档位：" + modelId);
        }
        Set<String> providerFields = Set.copyOf(channelAdapters.find(provider)
                .orElseThrow(() -> new IllegalStateException("模型适配元数据供应商未登记：" + provider))
                .paramMapping().passthroughFields());
        Map<String, Object> mappings = new LinkedHashMap<>();
        for (String level : supported) {
            JsonNode mapping = levelMap.path(level);
            if (!mapping.isObject()) {
                throw new IllegalStateException("模型适配元数据 level_map 档位必须是对象：" + modelId + "/" + level);
            }
            for (String field : mapping.propertyNames()) {
                if (!GATEWAY_REQUEST_FIELDS.contains(field)) {
                    throw new IllegalStateException(
                            "模型适配元数据字段未在网关入口登记：" + modelId + "/" + level + "/" + field);
                }
                if (!providerFields.contains(field)) {
                    throw new IllegalStateException(
                            "模型适配元数据字段未在供应商白名单登记：" + modelId + "/" + level + "/" + field);
                }
            }
            mappings.put(level, mapper.convertValue(mapping, Object.class));
        }
        JsonNode risk = node.path("thinking_ineffective_risk");
        if (!risk.isBoolean()) {
            throw new IllegalStateException("模型适配元数据 thinking_ineffective_risk 必须是布尔值：" + modelId);
        }
        return new ModelAdapterMetadata(
                modelId, label, provider, context.longValue(), List.copyOf(supported), defaultLevel,
                windowRatio, Collections.unmodifiableMap(mappings), risk.asBoolean());
    }

    private static String requiredText(JsonNode node, String field) {
        JsonNode value = node.path(field);
        if (!value.isTextual() || value.asText().isBlank()) {
            throw new IllegalStateException("模型适配元数据缺少非空字段：" + field);
        }
        return value.asText();
    }

    public record ModelSnapshot(
            String modelId,
            ModelAdapterMetadata metadata,
            OverlayRepository.OverlayRow overlay,
            String state,
            String reason,
            String provider,
            List<String> channelIds,
            int sortOrder) {}
}
