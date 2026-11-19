package com.uwork.server.gateway;

import com.uwork.server.gateway.ChannelJson.CatalogEntry;
import com.uwork.server.gateway.dto.ModelView;
import com.uwork.server.gateway.dto.ModelView.EffectivePrice;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * 模型目录消费面（GET /api/v1/models；§6.9 登记、登录态——鉴权随 Task 5 SessionAuth 接入）。
 * 视图＝覆盖层（§9.2）＋生效价格指针；官方能力卡字段由客户端合并，本接口不伪造。
 * 登录态门自 Task 5 起接入（SessionAuth，§6.9 登记「登录态」）。
 */
@RestController
public class ModelsController {

    private final ChannelAdminService channelAdmin;
    private final OverlayRepository overlays;
    private final JdbcTemplate jdbc;
    private final tools.jackson.databind.ObjectMapper mapper;
    private final com.uwork.server.auth.SessionAuth sessionAuth;

    public ModelsController(
            ChannelAdminService channelAdmin,
            OverlayRepository overlays,
            JdbcTemplate jdbc,
            tools.jackson.databind.ObjectMapper mapper,
            com.uwork.server.auth.SessionAuth sessionAuth) {
        this.channelAdmin = channelAdmin;
        this.overlays = overlays;
        this.jdbc = jdbc;
        this.mapper = mapper;
        this.sessionAuth = sessionAuth;
    }

    @GetMapping("/api/v1/models")
    List<ModelView> listModels(
            @org.springframework.web.bind.annotation.RequestHeader(
                            value = "Authorization",
                            required = false)
                    String authorization) {
        sessionAuth.resolve(authorization);
        Map<String, OverlayRepository.OverlayRow> overlayByModel = new LinkedHashMap<>();
        for (OverlayRepository.OverlayRow row : overlays.list()) {
            overlayByModel.put(row.modelId(), row);
        }
        Map<String, EffectivePrice> priceByModel = effectivePrices(overlayByModel.keySet());

        Map<String, ModelView> views = new LinkedHashMap<>();
        for (OverlayRepository.OverlayRow row : overlayByModel.values()) {
            views.put(row.modelId(), toView(row, priceByModel.get(row.modelId())));
        }
        // 渠道目录承载的平台统一模型（P-3）纳入视图；无覆盖行按平台默认展示
        for (ChannelRepository.ChannelRow channel : channelAdmin.listActive()) {
            for (CatalogEntry entry : ChannelJson.readCatalog(channel.modelCatalogJson(), mapper)) {
                views.computeIfAbsent(entry.modelId(), id -> defaultView(id, priceByModel.get(id)));
            }
        }
        return new ArrayList<>(views.values());
    }

    private ModelView toView(OverlayRepository.OverlayRow row, EffectivePrice price) {
        return new ModelView(
                row.modelId(),
                row.isAvailable(),
                row.displayGroup(),
                row.sortOrder(),
                row.defaultLevel(),
                row.defaultWindowRatio(),
                readTree(row.levelMapJson()),
                row.thinkingIneffectiveRisk(),
                price);
    }

    private ModelView defaultView(String modelId, EffectivePrice price) {
        return new ModelView(
                modelId, true, null, 0, "medium", new BigDecimal("0.50"), Map.of(), false, price);
    }

    /** 当前生效的模型价（effective_from <= now < effective_to，取最高 rate_version；§5.4.1）。 */
    private Map<String, EffectivePrice> effectivePrices(java.util.Set<String> modelIds) {
        Map<String, EffectivePrice> result = new LinkedHashMap<>();
        if (modelIds.isEmpty()) {
            return result;
        }
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT model_id, rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok, min_charge_credits,"
                        + " cache_in_prompt_tokens FROM business_model_price"
                        + " WHERE effective_from <= NOW(6) AND (effective_to IS NULL OR effective_to > NOW(6))");
        for (Map<String, Object> row : rows) {
            String modelId = (String) row.get("model_id");
            EffectivePrice candidate = new EffectivePrice(
                    intOf(row.get("rate_version")),
                    (BigDecimal) row.get("input_credits_per_ktok"),
                    (BigDecimal) row.get("output_credits_per_ktok"),
                    (BigDecimal) row.get("cache_read_credits_per_ktok"),
                    (BigDecimal) row.get("cache_write_credits_per_ktok"),
                    (BigDecimal) row.get("min_charge_credits"),
                    intOf(row.get("cache_in_prompt_tokens")) == 1);
            EffectivePrice existing = result.get(modelId);
            if (existing == null || candidate.rate_version() > existing.rate_version()) {
                result.put(modelId, candidate);
            }
        }
        return result;
    }

    /** MySQL TINYINT(1) 经 queryForList 返回 Boolean，统一转 int。 */
    private static int intOf(Object value) {
        if (value instanceof Boolean b) {
            return b ? 1 : 0;
        }
        return ((Number) value).intValue();
    }

    private Object readTree(String json) {
        try {
            return mapper.readTree(json);
        } catch (Exception e) {
            return Map.of();
        }
    }
}
