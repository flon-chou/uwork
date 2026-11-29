package com.uwork.server.modelgateway.channel.service;

import com.uwork.server.modelgateway.adapter.model.CatalogEntry;
import com.uwork.server.modelgateway.adapter.model.ChannelAdapterDefinition;
import com.uwork.server.modelgateway.adapter.service.ChannelAdapterService;
import com.uwork.server.modelgateway.adapter.service.ChannelJson;
import com.uwork.server.modelgateway.channel.dao.ChannelRepository;
import com.uwork.server.modelgateway.channel.model.ChannelRuntimeConfig;
import com.uwork.server.modelgateway.relay.model.ChannelUpstreamRequest;
import com.uwork.server.common.ChannelKeyCipher;
import com.uwork.server.platform.audit.OperatorAuditWriter;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.modelgateway.channel.service.ChannelPreflightService.PreflightResult;
import com.uwork.server.common.ShortId;
import java.sql.Timestamp;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 渠道管理服务：创建前预检、密钥信封加密、运行时适配器解析与元数据审计。 */
@Service
public class ChannelAdminService {

    private final ChannelRepository channels;
    private final ChannelKeyCipher cipher;
    private final OperatorAuditWriter audit;
    private final ChannelAdapterService adapters;
    private final ChannelPreflightService preflight;
    private final ObjectMapper mapper;

    public ChannelAdminService(
            ChannelRepository channels,
            ChannelKeyCipher cipher,
            OperatorAuditWriter audit,
            ChannelAdapterService adapters,
            ChannelPreflightService preflight,
            ObjectMapper mapper) {
        this.channels = channels;
        this.cipher = cipher;
        this.audit = audit;
        this.adapters = adapters;
        this.preflight = preflight;
        this.mapper = mapper;
    }

    public ChannelRepository.ChannelRow create(
            String name, String provider, String apiKey, String customBaseUrl, String customProtocol) {
        ChannelRuntimeConfig config = adapters.resolve(provider, customBaseUrl, customProtocol);
        ChannelUpstreamRequest.validateApiKey(apiKey);
        preflight.requireSuccessful(preflight.check(config, apiKey));
        JsonNode modelCatalog = ChannelJson.writeModelCatalog(List.of(), mapper);
        ChannelRepository.ChannelRow row = new ChannelRepository.ChannelRow(
                ShortId.next(),
                name,
                provider,
                customBaseUrl,
                customProtocol,
                cipher.encrypt(apiKey),
                modelCatalog.toString(),
                "active",
                null,
                null,
                null,
                null,
                null);
        channels.insert(row);
        audit.write(
                "admin.channel.created",
                "model_channel",
                row.id(),
                null,
                Map.of("provider", provider, "status", row.status()));
        return row;
    }

    public ChannelRepository.ChannelRow patch(
            String id,
            String name,
            String apiKey,
            String customBaseUrl,
            String customProtocol,
            String status) {
        if (status != null && !status.equals("active") && !status.equals("disabled")) {
            throw new IllegalArgumentException("status 仅允许 active/disabled");
        }
        if (name != null && name.isBlank()) {
            throw new IllegalArgumentException("name 必须为非空字符串");
        }
        ChannelRepository.ChannelRow before = channels.find(id);
        boolean custom = before.customBaseUrl() != null;
        if (!custom && (customBaseUrl != null || customProtocol != null)) {
            throw new IllegalArgumentException("预设渠道不接受自定义地址或协议");
        }
        String nextBaseUrl = customBaseUrl == null ? before.customBaseUrl() : customBaseUrl;
        String nextProtocol = customProtocol == null ? before.customProtocol() : customProtocol;
        adapters.resolve(before.provider(), nextBaseUrl, nextProtocol);
        boolean rotatingKey = apiKey != null && !apiKey.isBlank();
        if (custom && !nextBaseUrl.equals(before.customBaseUrl()) && !rotatingKey) {
            throw new ApiException(
                    ApiError.GATEWAY_PARAM_REJECTED,
                    HttpStatus.BAD_REQUEST,
                    "修改 API 地址必须同时提供非空新密钥");
        }
        if (rotatingKey) {
            ChannelUpstreamRequest.validateApiKey(apiKey);
        }
        boolean updated = channels.patch(
                id,
                name,
                custom ? nextBaseUrl : null,
                custom ? nextProtocol : null,
                rotatingKey ? cipher.encrypt(apiKey) : null,
                null,
                status);
        if (!updated) {
            throw new IllegalArgumentException("渠道不存在：" + id);
        }
        ChannelRepository.ChannelRow after = channels.find(id);
        Map<String, Object> afterDetail = new LinkedHashMap<>(channelSnapshot(after));
        if (rotatingKey) {
            afterDetail.put("api_key_rotated", true);
        }
        audit.write("admin.channel.updated", "model_channel", id, channelSnapshot(before), afterDetail);
        return after;
    }

    private Map<String, Object> channelSnapshot(ChannelRepository.ChannelRow row) {
        Map<String, Object> snapshot = new LinkedHashMap<>();
        snapshot.put("name", row.name());
        snapshot.put("provider", row.provider());
        snapshot.put("custom_base_url", row.customBaseUrl());
        snapshot.put("custom_protocol", row.customProtocol());
        snapshot.put("status", row.status());
        return snapshot;
    }

    public String decryptKey(ChannelRepository.ChannelRow row) {
        return cipher.decrypt(row.apiKeyCipher());
    }

    public ChannelRuntimeConfig runtimeConfig(ChannelRepository.ChannelRow row) {
        return adapters.resolve(row);
    }

    public String providerLabel(String provider) {
        return adapters.find(provider).map(ChannelAdapterDefinition::label).orElse(provider);
    }

    public List<ChannelRepository.ChannelRow> listAll() {
        return channels.list();
    }

    public List<ChannelRepository.ChannelRow> listActive() {
        return channels.listActive();
    }

    public ChannelRepository.ChannelRow find(String id) {
        return channels.find(id);
    }

    /** 模型目录读改写在调用方事务内锁定渠道行。 */
    public ChannelRepository.ChannelRow findForUpdate(String id) {
        return channels.findForUpdate(id);
    }

    /** 仅替换模型目录，审计与幂等判定由模型管理服务负责。 */
    public void replaceModelCatalog(String id, List<CatalogEntry> modelCatalog) {
        JsonNode json = ChannelJson.writeModelCatalog(modelCatalog, mapper);
        ChannelJson.validateModelCatalog(json);
        if (!channels.patch(id, null, null, null, null, json.toString(), null)) {
            throw new IllegalArgumentException("渠道不存在：" + id);
        }
    }

    public void recordProbe(String id, PreflightResult result) {
        channels.updateProbe(
                id,
                Timestamp.from(result.checkedAt()),
                result.ok(),
                result.httpStatus(),
                (int) Math.min(Integer.MAX_VALUE, result.latencyMs()));
    }
}
