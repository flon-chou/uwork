package com.uwork.server.gateway;

import com.uwork.server.admin.AdminAuditWriter;
import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import com.uwork.server.shared.ShortId;
import java.sql.Timestamp;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 渠道管理服务（US-PLT-05 后端半边）：密钥信封加密落库、结构校验、operator 审计。 */
@Service
public class ChannelAdminService {

    private final ChannelRepository channels;
    private final ChannelKeyCipher cipher;
    private final AdminAuditWriter audit;
    private final ObjectMapper mapper;

    public ChannelAdminService(
            ChannelRepository channels,
            ChannelKeyCipher cipher,
            AdminAuditWriter audit,
            ObjectMapper mapper) {
        this.channels = channels;
        this.cipher = cipher;
        this.audit = audit;
        this.mapper = mapper;
    }

    public ChannelRepository.ChannelRow create(
            String name,
            String provider,
            String baseUrl,
            String apiKey,
            Integer priority,
            Integer weight,
            RetryPolicy retryPolicy,
            ParamMapping paramMapping,
            List<CatalogEntry> modelCatalog,
            String status) {
        ChannelUpstreamRequest.validateBaseUrl(baseUrl);
        ChannelUpstreamRequest.validateApiKey(apiKey);
        JsonNode retryPolicyJson = retryPolicy == null
                ? null
                : ChannelJson.writeRetryPolicy(retryPolicy.withDefaults(), mapper);
        if (retryPolicyJson != null) {
            ChannelJson.validateRetryPolicy(retryPolicyJson);
        }
        JsonNode paramMappingJson = ChannelJson.writeParamMapping(
                paramMapping == null ? null : paramMapping.withDefaults(), mapper);
        ChannelJson.validateParamMapping(paramMappingJson);
        JsonNode modelCatalogJson = ChannelJson.writeModelCatalog(modelCatalog, mapper);
        ChannelJson.validateModelCatalog(modelCatalogJson);
        ChannelRepository.ChannelRow row = new ChannelRepository.ChannelRow(
                ShortId.next(),
                name,
                provider,
                baseUrl,
                cipher.encrypt(apiKey),
                priority == null ? 0 : priority,
                weight == null ? 1 : weight,
                retryPolicyJson == null ? "{}" : retryPolicyJson.toString(),
                paramMappingJson.toString(),
                modelCatalogJson.toString(),
                status == null ? "active" : status,
                null);
        channels.insert(row);
        audit.write(
                "admin.channel.created",
                "model_channel",
                row.id(),
                null,
                Map.of("provider", provider, "base_url", baseUrl, "status", row.status()));
        return row;
    }

    public ChannelRepository.ChannelRow patch(
            String id,
            String name,
            String provider,
            String baseUrl,
            String apiKey,
            Integer priority,
            Integer weight,
            RetryPolicy retryPolicy,
            ParamMapping paramMapping,
            List<CatalogEntry> modelCatalog,
            String status) {
        if (status != null && !status.equals("active") && !status.equals("disabled")) {
            throw new IllegalArgumentException("status 仅允许 active/disabled");
        }
        ChannelRepository.ChannelRow before = channels.list().stream()
                .filter(row -> row.id().equals(id))
                .findFirst()
                .orElseThrow(() -> new IllegalArgumentException("渠道不存在：" + id));
        if (baseUrl != null) {
            ChannelUpstreamRequest.validateBaseUrl(baseUrl);
            if (!baseUrl.equals(before.baseUrl()) && (apiKey == null || apiKey.isBlank())) {
                throw new ApiException(
                        ApiError.GATEWAY_PARAM_REJECTED,
                        HttpStatus.BAD_REQUEST,
                        "修改 API 地址必须同时提供非空新密钥");
            }
        }
        if (apiKey != null) {
            ChannelUpstreamRequest.validateApiKey(apiKey);
        }
        JsonNode retryPolicyJson = retryPolicy == null
                ? null
                : ChannelJson.mergeRetryPolicy(before.retryPolicyJson(), retryPolicy, mapper);
        JsonNode paramMappingJson = paramMapping == null
                ? null
                : ChannelJson.mergeParamMapping(before.paramMappingJson(), paramMapping, mapper);
        JsonNode modelCatalogJson = modelCatalog == null
                ? null
                : ChannelJson.writeModelCatalog(modelCatalog, mapper);
        if (modelCatalogJson != null) {
            ChannelJson.validateModelCatalog(modelCatalogJson);
        }
        boolean updated = channels.patch(
                id,
                name,
                provider,
                baseUrl,
                apiKey == null ? null : cipher.encrypt(apiKey),
                priority,
                weight,
                retryPolicyJson == null ? null : retryPolicyJson.toString(),
                paramMappingJson == null ? null : paramMappingJson.toString(),
                modelCatalogJson == null ? null : modelCatalogJson.toString(),
                status);
        if (!updated) {
            throw new IllegalArgumentException("渠道不存在：" + id);
        }
        ChannelRepository.ChannelRow after = channels.list().stream()
                .filter(row -> row.id().equals(id))
                .findFirst()
                .orElseThrow(() -> new IllegalArgumentException("渠道不存在：" + id));
        Map<String, Object> afterDetail = new LinkedHashMap<>(channelSnapshot(after));
        if (apiKey != null) {
            afterDetail.put("api_key_rotated", true);
        }
        audit.write("admin.channel.updated", "model_channel", id, channelSnapshot(before), afterDetail);
        return after;
    }

    /** 审计前后值快照（元数据级；密钥与密文不入快照）。 */
    private Map<String, Object> channelSnapshot(ChannelRepository.ChannelRow row) {
        Map<String, Object> snapshot = new LinkedHashMap<>();
        snapshot.put("name", row.name());
        snapshot.put("provider", row.provider());
        snapshot.put("base_url", row.baseUrl());
        snapshot.put("priority", row.priority());
        snapshot.put("weight", row.weight());
        snapshot.put("status", row.status());
        return snapshot;
    }

    public String decryptKey(ChannelRepository.ChannelRow row) {
        return cipher.decrypt(row.apiKeyCipher());
    }

    public List<ChannelRepository.ChannelRow> listAll() {
        return channels.list();
    }

    public List<ChannelRepository.ChannelRow> listActive() {
        return channels.listActive();
    }

    public ChannelRepository.ChannelRow find(String id) {
        return channels.list().stream()
                .filter(row -> row.id().equals(id))
                .findFirst()
                .orElseThrow(() -> new IllegalArgumentException("渠道不存在：" + id));
    }

    /** 模型目录读改写在调用方事务内锁定渠道行，避免并发批量添加互相覆盖。 */
    ChannelRepository.ChannelRow findForUpdate(String id) {
        return channels.findForUpdate(id);
    }

    /** 仅替换模型目录；审计与幂等判定由模型管理服务统一负责。 */
    void replaceModelCatalog(String id, List<CatalogEntry> modelCatalog) {
        JsonNode modelCatalogJson = ChannelJson.writeModelCatalog(modelCatalog, mapper);
        ChannelJson.validateModelCatalog(modelCatalogJson);
        boolean updated = channels.patch(
                id, null, null, null, null, null, null, null, null, modelCatalogJson.toString(), null);
        if (!updated) {
            throw new IllegalArgumentException("渠道不存在：" + id);
        }
    }

    public Timestamp updatedAtOf(ChannelRepository.ChannelRow row) {
        return row.updatedAt();
    }
}
