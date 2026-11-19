package com.uwork.server.gateway;

import tools.jackson.databind.JsonNode;
import com.uwork.server.admin.AdminAuditWriter;
import com.uwork.server.shared.ShortId;
import java.sql.Timestamp;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.stereotype.Service;

/** 渠道管理服务（US-PLT-05 后端半边）：密钥信封加密落库、结构校验、operator 审计（P-2/P-3 收口后鉴权由拦截器统一）。 */
@Service
public class ChannelAdminService {

    private final ChannelRepository channels;
    private final ChannelKeyCipher cipher;
    private final AdminAuditWriter audit;

    public ChannelAdminService(
            ChannelRepository channels, ChannelKeyCipher cipher, AdminAuditWriter audit) {
        this.channels = channels;
        this.cipher = cipher;
        this.audit = audit;
    }

    public ChannelRepository.ChannelRow create(
            String name,
            String provider,
            String baseUrl,
            String apiKey,
            Integer priority,
            Integer weight,
            JsonNode retryPolicy,
            JsonNode paramMapping,
            JsonNode modelCatalog,
            String status) {
        if (retryPolicy != null) {
            ChannelJson.validateRetryPolicy(retryPolicy);
        }
        ChannelJson.validateParamMapping(paramMapping);
        ChannelJson.validateModelCatalog(modelCatalog);
        ChannelRepository.ChannelRow row = new ChannelRepository.ChannelRow(
                ShortId.next(),
                name,
                provider,
                baseUrl,
                cipher.encrypt(apiKey),
                priority == null ? 0 : priority,
                weight == null ? 1 : weight,
                retryPolicy == null ? "{}" : retryPolicy.toString(),
                paramMapping.toString(),
                modelCatalog.toString(),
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
            JsonNode retryPolicy,
            JsonNode paramMapping,
            JsonNode modelCatalog,
            String status) {
        if (retryPolicy != null) {
            ChannelJson.validateRetryPolicy(retryPolicy);
        }
        if (paramMapping != null) {
            ChannelJson.validateParamMapping(paramMapping);
        }
        if (modelCatalog != null) {
            ChannelJson.validateModelCatalog(modelCatalog);
        }
        if (status != null && !status.equals("active") && !status.equals("disabled")) {
            throw new IllegalArgumentException("status 仅允许 active/disabled");
        }
        ChannelRepository.ChannelRow before = channels.list().stream()
                .filter(row -> row.id().equals(id))
                .findFirst()
                .orElseThrow(() -> new IllegalArgumentException("渠道不存在：" + id));
        boolean updated = channels.patch(
                id,
                name,
                provider,
                baseUrl,
                apiKey == null ? null : cipher.encrypt(apiKey),
                priority,
                weight,
                retryPolicy == null ? null : retryPolicy.toString(),
                paramMapping == null ? null : paramMapping.toString(),
                modelCatalog == null ? null : modelCatalog.toString(),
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

    public Timestamp updatedAtOf(ChannelRepository.ChannelRow row) {
        return row.updatedAt();
    }
}
