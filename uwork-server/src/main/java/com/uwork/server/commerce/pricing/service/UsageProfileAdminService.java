package com.uwork.server.commerce.pricing.service;

import com.uwork.server.commerce.pricing.dao.UsageProfileRepository;
import com.uwork.server.commerce.pricing.model.UsageProfile;
import com.uwork.server.commerce.pricing.model.UsageProfileView;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.AuditPort;
import java.math.BigDecimal;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * 平台用量画像管理（US-PLT-21 / §5.7.1）：版本化写入、可选 expected_version 乐观锁、写审计；
 * 只影响后续 GET /api/v1/pricing 的相对消耗参考下发，不重发平台价版本、不重算套餐积分。
 */
@Service
public class UsageProfileAdminService {

    private static final int MAX_WEIGHT_SCALE = 6;

    private final UsageProfileRepository profiles;
    private final AuditPort audit;

    public UsageProfileAdminService(UsageProfileRepository profiles, AuditPort audit) {
        this.profiles = profiles;
        this.audit = audit;
    }

    public Map<String, Object> view() {
        UsageProfileView latest = profiles.latest()
                .orElseThrow(() -> new IllegalStateException("平台用量画像缺失"));
        return toResponse(latest);
    }

    @Transactional
    public Map<String, Object> update(JsonNode body, String operatorId) {
        UsageProfile profile = parseProfile(body);
        Integer expectedVersion = body.path("expected_version").isNumber()
                ? body.path("expected_version").asInt() : null;
        UsageProfileView before = profiles.latest().orElse(null);
        int newVersion = profiles.insertNext(profile, operatorId, expectedVersion);
        UsageProfileView stored = profiles.latest()
                .orElseThrow(() -> new IllegalStateException("用量画像版本写入后未回读"));
        audit.write(
                "admin.usage-profile.updated",
                "usage_profile",
                String.valueOf(newVersion),
                auditSnapshot(before),
                auditSnapshot(stored));
        return toResponse(stored);
    }

    private static UsageProfile parseProfile(JsonNode body) {
        if (body == null || !body.isObject()) {
            throw invalidWeights();
        }
        try {
            return UsageProfile.of(
                    parseWeight(body.get("input_weight")),
                    parseWeight(body.get("output_weight")),
                    parseWeight(body.get("cache_read_weight")),
                    parseWeight(body.get("cache_write_weight")));
        } catch (IllegalArgumentException e) {
            throw invalidWeights();
        }
    }

    private static BigDecimal parseWeight(JsonNode value) {
        if (value == null || value.isNull()) {
            throw new IllegalArgumentException("画像权重缺失");
        }
        BigDecimal weight;
        if (value.isNumber()) {
            weight = value.decimalValue();
        } else if (value.isTextual()) {
            weight = new BigDecimal(value.asText().trim());
        } else {
            throw new IllegalArgumentException("画像权重须为数值");
        }
        // 列口径 DECIMAL(9,6)：超过 6 位有效小数写入时会被四舍五入，可能触发表 CHECK 约束
        if (weight.stripTrailingZeros().scale() > MAX_WEIGHT_SCALE) {
            throw new IllegalArgumentException("画像权重最多 6 位小数");
        }
        return weight;
    }

    private static ApiException invalidWeights() {
        return new ApiException(
                ApiError.GATEWAY_PARAM_REJECTED,
                HttpStatus.BAD_REQUEST,
                "画像权重最多 6 位小数且非负、和为 1");
    }

    private static Map<String, Object> toResponse(UsageProfileView view) {
        UsageProfile profile = view.profile();
        Map<String, Object> response = new LinkedHashMap<>();
        response.put("input_weight", profile.inputWeight());
        response.put("output_weight", profile.outputWeight());
        response.put("cache_read_weight", profile.cacheReadWeight());
        response.put("cache_write_weight", profile.cacheWriteWeight());
        response.put("version", view.version());
        response.put("updated_by", view.updatedBy());
        response.put("updated_at", view.createdAt());
        return response;
    }

    private static Map<String, Object> auditSnapshot(UsageProfileView view) {
        Map<String, Object> snapshot = new LinkedHashMap<>();
        if (view == null) {
            snapshot.put("input_weight", null);
            snapshot.put("output_weight", null);
            snapshot.put("cache_read_weight", null);
            snapshot.put("cache_write_weight", null);
            snapshot.put("version", 0);
            return snapshot;
        }
        UsageProfile profile = view.profile();
        snapshot.put("input_weight", profile.inputWeight());
        snapshot.put("output_weight", profile.outputWeight());
        snapshot.put("cache_read_weight", profile.cacheReadWeight());
        snapshot.put("cache_write_weight", profile.cacheWriteWeight());
        snapshot.put("version", view.version());
        return snapshot;
    }
}
