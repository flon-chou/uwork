package com.uwork.server.commerce.pricing.controller;

import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.SessionResolver;
import com.uwork.server.common.SessionPrincipal;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 账号级模型偏好端点（§9.10；计划 T-c01；落位=pricing 域 P-6）：GET/PUT /api/v1/me/model-preferences，
 * 本人登录态。PUT 全量替换 defaults/overrides、pref_version+1 后写胜出无 CAS（§3.11.1 缓存与写入
 * 契约同型，本地缓存落 system_preference_cache.payload_json.model 域——内核侧归 T-c02）。
 * 无行空态 GET 返回 pref_version=0＋空对象：版本计云端已保存写次数，空态与首写（=1）版本不碰撞。
 * defaults/overrides 内部结构由客户端自持（ADR-022 无契约层），云端仅校验为 JSON 对象。
 */
@RestController
public class PreferenceController {

    private static final ObjectMapper JSON = new ObjectMapper();

    private final SessionResolver sessionAuth;
    private final JdbcTemplate jdbc;

    public PreferenceController(SessionResolver sessionAuth, JdbcTemplate jdbc) {
        this.sessionAuth = sessionAuth;
        this.jdbc = jdbc;
    }

    @GetMapping("/api/v1/me/model-preferences")
    public Map<String, Object> get(
            @RequestHeader(value = "Authorization", required = false) String authorization) {
        return currentView(sessionAuth.resolve(authorization));
    }

    @PutMapping("/api/v1/me/model-preferences")
    public Map<String, Object> put(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @RequestBody JsonNode body) {
        SessionPrincipal me = sessionAuth.resolve(authorization);
        JsonNode defaults = requireObject(body, "defaults");
        JsonNode overrides = requireObject(body, "overrides");
        // 后写胜出无 CAS：按到达顺序 upsert 全量替换，pref_version 恒为当前值 +1（拒绝路径不落此句）
        jdbc.update(
                "INSERT INTO business_model_preference (account_id, defaults, overrides,"
                        + " pref_version) VALUES (?, ?, ?, 1)"
                        + " ON DUPLICATE KEY UPDATE defaults = VALUES(defaults),"
                        + " overrides = VALUES(overrides), pref_version = pref_version + 1",
                me.accountId(),
                defaults.toString(),
                overrides.toString());
        return currentView(me);
    }

    private Map<String, Object> currentView(SessionPrincipal me) {
        List<Map<String, Object>> rows =
                jdbc.queryForList(
                        "SELECT defaults, overrides, pref_version FROM business_model_preference"
                                + " WHERE account_id = ?",
                        me.accountId());
        Map<String, Object> view = new LinkedHashMap<>();
        if (rows.isEmpty()) {
            view.put("pref_version", 0);
            view.put("defaults", Map.of());
            view.put("overrides", Map.of());
            return view;
        }
        Map<String, Object> row = rows.get(0);
        view.put("pref_version", ((Number) row.get("pref_version")).intValue());
        view.put("defaults", parseObject(String.valueOf(row.get("defaults"))));
        view.put("overrides", parseObject(String.valueOf(row.get("overrides"))));
        return view;
    }

    private JsonNode parseObject(String json) {
        try {
            return JSON.readTree(json);
        } catch (Exception e) {
            throw new IllegalStateException("模型偏好存量 JSON 解析失败", e);
        }
    }

    private JsonNode requireObject(JsonNode body, String field) {
        JsonNode node = body == null ? null : body.path(field);
        if (node == null || node.isMissingNode() || !node.isObject()) {
            throw new ApiException(
                    ApiError.PREFERENCE_INVALID,
                    HttpStatus.BAD_REQUEST,
                    field + " 必填且须为 JSON 对象（全量替换；内部结构客户端自持）");
        }
        return node;
    }
}
