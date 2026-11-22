package com.uwork.server.diagnostics;

import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import com.uwork.server.auth.SessionAuth;
import com.uwork.server.auth.dto.SessionPrincipal;
import com.uwork.server.gateway.DeviceRepository;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

/**
 * 端侧诊断事件上送（POST /api/v1/diagnostics/events；§9.5 2026-11-23 Q-5 裁定登记——D-1
 * 闭环）：登录态 Bearer＋设备一致校验（形制同 POST /api/v1/audit/events 但**不进审计哈希链**）；
 * body=批量 events[]；载荷白名单/结构校验失败**整批拒** DIAGNOSTIC_EVENT_INVALID——白名单＝
 * 事件类型枚举（param_ineffective/empty_output/thinking_risk，§9.5 防线）、模型/渠道、完成原因
 * 分型（timeout/interrupted/complete，不断言错因）、occurred_at、detail 元数据级键值
 * （error_code∈空正文两码/来源标记；无正文，REQ-QUALITY-04）。落库 business_diagnostic_event
 * （DDL §2.7.1），管理面聚合归 ModelIneffectivenessAdminController。
 */
@RestController
public class DiagnosticsIngestionController {

    /** §9.5 防线事件类型枚举。 */
    static final Set<String> EVENT_TYPES = Set.of("param_ineffective", "empty_output", "thinking_risk");
    /** 完成原因分型（超时/中断/完成；不断言错因）。 */
    static final Set<String> FINISH_REASONS = Set.of("timeout", "interrupted", "complete");
    /** 空正文两错误码（§9.5 防线三）。 */
    static final Set<String> EMPTY_OUTPUT_CODES =
            Set.of("EMPTY_ASSISTANT_OUTPUT", "UPSTREAM_EMPTY");
    /** detail 元数据级白名单键（无正文红线；值一律短字符串标量）。 */
    static final Set<String> DETAIL_KEYS = Set.of("error_code", "source");

    private final SessionAuth sessionAuth;
    private final DeviceRepository devices;
    private final JdbcTemplate jdbc;

    public DiagnosticsIngestionController(
            SessionAuth sessionAuth, DeviceRepository devices, JdbcTemplate jdbc) {
        this.sessionAuth = sessionAuth;
        this.devices = devices;
        this.jdbc = jdbc;
    }

    @PostMapping("/api/v1/diagnostics/events")
    Map<String, Object> ingest(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @RequestBody JsonNode body) {
        SessionPrincipal principal = sessionAuth.resolve(authorization);
        String deviceId = body.path("device_id").asString(null);
        if (deviceId == null || deviceId.isBlank()) {
            throw invalid("device_id 必填");
        }
        DeviceRepository.DeviceRow device =
                devices.findById(deviceId)
                        .filter(row -> principal.accountId().equals(row.accountId()))
                        .filter(row -> "active".equals(row.status()))
                        .orElseThrow(() -> invalid("设备与登录账号不一致"));
        if (principal.deviceId() != null && !principal.deviceId().equals(deviceId)) {
            throw invalid("设备与登录会话不一致");
        }
        List<JsonNode> events = new ArrayList<>();
        body.path("events").forEach(events::add);
        if (events.isEmpty()) {
            throw invalid("events 批次不可为空");
        }
        // 先全量校验后落库：任一事件白名单/结构不符 → 整批拒、零落库
        List<ValidatedEvent> validated = new ArrayList<>();
        for (JsonNode event : events) {
            validated.add(validate(event));
        }
        for (ValidatedEvent event : validated) {
            jdbc.update(
                    "INSERT INTO business_diagnostic_event (account_id, source_device,"
                            + " event_type, model_id, channel_id, finish_reason, detail_json,"
                            + " occurred_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    principal.accountId(),
                    deviceId,
                    event.eventType(),
                    event.modelId(),
                    event.channelId(),
                    event.finishReason(),
                    event.detailJson(),
                    Timestamp.from(event.occurredAt()));
        }
        return Map.of("accepted", validated.size());
    }

    private record ValidatedEvent(
            String eventType,
            String modelId,
            String channelId,
            String finishReason,
            String detailJson,
            Instant occurredAt) {}

    private ValidatedEvent validate(JsonNode event) {
        String eventType = scalar(event.path("event_type"), "event_type");
        if (!EVENT_TYPES.contains(eventType)) {
            throw invalid("event_type 枚举外：" + eventType);
        }
        String modelId = scalar(event.path("model_id"), "model_id");
        if (modelId.isBlank() || modelId.length() > 64) {
            throw invalid("model_id 须为 1~64 字符");
        }
        String channelId = scalar(event.path("channel_id"), "channel_id");
        if (channelId.isBlank() || channelId.length() > 32) {
            throw invalid("channel_id 须为 1~32 字符");
        }
        String finishReason = scalar(event.path("finish_reason"), "finish_reason");
        if (!FINISH_REASONS.contains(finishReason)) {
            throw invalid("finish_reason 分型枚举外：" + finishReason);
        }
        String occurredRaw = scalar(event.path("occurred_at"), "occurred_at");
        Instant occurredAt;
        try {
            occurredAt = Instant.parse(occurredRaw);
        } catch (DateTimeParseException e) {
            throw invalid("occurred_at 须为 ISO-8601 即时值");
        }
        Map<String, Object> detail = new LinkedHashMap<>();
        JsonNode detailNode = event.path("detail");
        if (!detailNode.isMissingNode()) {
            if (!detailNode.isObject()) {
                throw invalid("detail 须为 JSON 对象");
            }
            detailNode.propertyNames().forEach(key -> {
                if (!DETAIL_KEYS.contains(key)) {
                    // 红线：白名单外键（正文类字段等）一律拒，错误响应不回显键名内容
                    throw invalid("detail 含白名单外字段（仅元数据级，REQ-QUALITY-04）");
                }
                JsonNode value = detailNode.path(key);
                if (!value.isTextual()) {
                    throw invalid("detail." + key + " 须为字符串标量");
                }
                String text = value.asString();
                if (text.length() > 64 || hasControlChar(text)) {
                    throw invalid("detail." + key + " 长度/字符集非法");
                }
                detail.put(key, text);
            });
        }
        String errorCode = String.valueOf(detail.get("error_code"));
        if (detail.containsKey("error_code") && !EMPTY_OUTPUT_CODES.contains(errorCode)) {
            throw invalid("error_code 枚举外（空正文两码）");
        }
        String detailJson = cn.hutool.json.JSONUtil.toJsonStr(
                new cn.hutool.json.JSONObject(
                        detail, cn.hutool.json.JSONConfig.create().setOrder(true)));
        return new ValidatedEvent(
                eventType, modelId, channelId, finishReason, detailJson, occurredAt);
    }

    private String scalar(JsonNode node, String field) {
        if (!node.isTextual()) {
            throw invalid(field + " 须为字符串");
        }
        return node.asString();
    }

    private boolean hasControlChar(String value) {
        return value.chars().anyMatch(c -> Character.isISOControl(c) || c == 0x7F);
    }

    private static ApiException invalid(String reason) {
        return new ApiException(
                ApiError.DIAGNOSTIC_EVENT_INVALID, HttpStatus.BAD_REQUEST, reason);
    }
}
