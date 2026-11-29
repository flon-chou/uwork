package com.uwork.server.catalog.controller;

import cn.hutool.core.collection.CollUtil;
import cn.hutool.json.JSONUtil;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.SessionResolver;
import com.uwork.server.common.SessionPrincipal;
import java.util.ArrayList;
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
 * 账号级能力启停偏好端点（§3.11.1；计划 T-c01；落位=catalog 域 P-6）：
 * GET/PUT /api/v1/me/capability-preferences，本人登录态。PUT 全量替换 enabled_capability_ids 数组、
 * pref_version+1 后写胜出无 CAS——与模型偏好端点〔§9.10〕同契约同型；无行空态 GET 返回
 * pref_version=0＋空数组（版本计已保存写次数，与模型偏好端点同型）。
 * 策略外能力启用云端拒=三层拒绝第①层（§3.11/§5.3；治理类例外：成员账号全域强制）：
 * 账号存在 active 组织成员关系且该组织 allowed_capability_ids 非空时，提交数组须为其子集，
 * 越界项拒 403 CAPABILITY_POLICY_DENIED（扩展成员 rejected_capability_ids）；无组织上下文或
 * 白名单未配置时跳过判定（个人账号无组织=全部可启用）。
 */
@RestController
public class CapabilityPreferenceController {

    private static final ObjectMapper JSON = new ObjectMapper();

    private final SessionResolver sessionAuth;
    private final JdbcTemplate jdbc;

    public CapabilityPreferenceController(SessionResolver sessionAuth, JdbcTemplate jdbc) {
        this.sessionAuth = sessionAuth;
        this.jdbc = jdbc;
    }

    @GetMapping("/api/v1/me/capability-preferences")
    public Map<String, Object> get(
            @RequestHeader(value = "Authorization", required = false) String authorization) {
        return currentView(sessionAuth.resolve(authorization));
    }

    @PutMapping("/api/v1/me/capability-preferences")
    public Map<String, Object> put(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @RequestBody JsonNode body) {
        SessionPrincipal me = sessionAuth.resolve(authorization);
        List<String> enabled = parseEnabledIds(body);
        requireWithinOrgPolicy(me, enabled);
        // 后写胜出无 CAS：按到达顺序 upsert 全量替换，pref_version 恒为当前值 +1（拒绝路径不落此句）
        jdbc.update(
                "INSERT INTO business_capability_preference (account_id, enabled_capability_ids,"
                        + " pref_version) VALUES (?, ?, 1)"
                        + " ON DUPLICATE KEY UPDATE enabled_capability_ids ="
                        + " VALUES(enabled_capability_ids), pref_version = pref_version + 1",
                me.accountId(),
                JSONUtil.toJsonStr(enabled));
        return currentView(me);
    }

    private Map<String, Object> currentView(SessionPrincipal me) {
        List<Map<String, Object>> rows =
                jdbc.queryForList(
                        "SELECT enabled_capability_ids, pref_version FROM"
                                + " business_capability_preference WHERE account_id = ?",
                        me.accountId());
        Map<String, Object> view = new LinkedHashMap<>();
        if (rows.isEmpty()) {
            view.put("pref_version", 0);
            view.put("enabled_capability_ids", List.of());
            return view;
        }
        Map<String, Object> row = rows.get(0);
        view.put("pref_version", ((Number) row.get("pref_version")).intValue());
        view.put("enabled_capability_ids", parseStoredIds(String.valueOf(row.get("enabled_capability_ids"))));
        return view;
    }

    /** PUT 载荷校验：enabled_capability_ids 必填、字符串数组、元素字符集同 P-10/F-11 口径；去重保序。 */
    private List<String> parseEnabledIds(JsonNode body) {
        JsonNode node = body == null ? null : body.path("enabled_capability_ids");
        if (node == null || node.isMissingNode() || !node.isArray()) {
            throw invalid("enabled_capability_ids 必填且须为字符串数组（全量替换）");
        }
        List<String> values = new ArrayList<>();
        for (JsonNode entry : node) {
            if (!entry.isTextual()) {
                throw invalid("enabled_capability_ids 数组元素须为字符串");
            }
            String element = entry.asString();
            for (int i = 0; i < element.length(); i++) {
                char c = element.charAt(i);
                if (c == '"' || Character.isISOControl(c) || c == 0x7F) {
                    throw invalid("enabled_capability_ids 元素含非法字符（引号/控制字符）");
                }
            }
            values.add(element);
        }
        return CollUtil.distinct(values);
    }

    /** 策略外启用判定（§3.11 三层拒绝第①层）：active 归属组织白名单非空时提交数组须为其子集。 */
    private void requireWithinOrgPolicy(SessionPrincipal me, List<String> enabled) {
        List<String> allowed = allowedCapabilityIds(me.accountId());
        if (allowed == null) {
            return; // 无组织上下文或白名单未配置：跳过判定（个人账号无组织=全部可启用）
        }
        List<String> rejected = new ArrayList<>(CollUtil.subtract(enabled, allowed));
        if (!rejected.isEmpty()) {
            throw new ApiException(
                    ApiError.CAPABILITY_POLICY_DENIED,
                    HttpStatus.FORBIDDEN,
                    "组织策略外能力不可启用（三层拒绝第①层，§3.11/§5.3）")
                    .withProperty("rejected_capability_ids", rejected);
        }
    }

    /** 成员账号全域强制（OQ-09）：按账号 active 成员关系取所属组织的能力白名单；未配置返回 null。 */
    private List<String> allowedCapabilityIds(String accountId) {
        List<String> rows =
                jdbc.query(
                        "SELECT p.allowed_capability_ids FROM business_membership m"
                                + " JOIN business_organization o ON o.id = m.organization_id"
                                + " LEFT JOIN business_organization_policy p ON p.organization_id = o.id"
                                + " WHERE m.account_id = ? AND m.status = 'active'"
                                + " AND o.status <> 'dissolved'",
                        (rs, i) -> rs.getString(1),
                        accountId);
        if (rows.isEmpty() || rows.get(0) == null) {
            return null;
        }
        try {
            JsonNode node = JSON.readTree(rows.get(0));
            if (!node.isArray()) {
                return null;
            }
            List<String> allowed = new ArrayList<>();
            for (JsonNode entry : node) {
                allowed.add(entry.asString());
            }
            return allowed;
        } catch (Exception e) {
            throw new IllegalStateException("组织能力白名单 JSON 解析失败", e);
        }
    }

    private List<String> parseStoredIds(String json) {
        try {
            JsonNode node = JSON.readTree(json);
            List<String> values = new ArrayList<>();
            if (node.isArray()) {
                for (JsonNode entry : node) {
                    values.add(entry.asString());
                }
            }
            return values;
        } catch (Exception e) {
            throw new IllegalStateException("能力偏好存量 JSON 解析失败", e);
        }
    }

    private ApiException invalid(String message) {
        return new ApiException(ApiError.PREFERENCE_INVALID, HttpStatus.BAD_REQUEST, message);
    }
}
