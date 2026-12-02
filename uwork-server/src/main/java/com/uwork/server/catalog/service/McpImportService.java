package com.uwork.server.catalog.service;

import com.uwork.server.catalog.dao.CapabilityRepository;
import com.uwork.server.catalog.dto.CapabilityExternalDtos;
import com.uwork.server.catalog.model.CapabilityDO;
import com.uwork.server.common.AuditPort;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.ShortId;
import java.sql.Timestamp;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * MCP 连接器导入服务（§3.17「连接器第三方导入」目标契约）：
 * 魔搭 MCP 仅 stdio 可导入（hosted-only 禁选）；手动注册支持 stdio/http 两分支。
 * 平台不收集、不存储、不回显连接器密钥：请求只含键名，服务端只生成 key_ref
 * （uwork:connector:{capability_id}:{CREDENTIAL_KEY}），connector.json 只写
 * mcp_type/command/args/url/env_key_refs/headers_key_refs/permissions；请求/响应/日志/审计零密钥明文。
 * 批次分类（2026-12-02）：请求体 categories 单选；整批先校验（字典存在＋published＋appliesTo 覆盖），
 * 通过后仅对成功项落 business_capability.category_code。
 */
@Service
public class McpImportService {

    private static final int MAX_BATCH = 20;
    /** 凭证键命名（§3.10 key_ref 口径）。 */
    static final Pattern CREDENTIAL_KEY = Pattern.compile("[A-Z][A-Z0-9_]{0,63}");
    private static final Pattern HTTP_URL = Pattern.compile("https?://[A-Za-z0-9.\\-_:]{1,255}(/.*)?");

    private final ModelScopeMcpGateway gateway;
    private final CapabilityRepository capabilities;
    private final CapabilityPackageBuilder packageBuilder;
    private final CapabilityAdminService admin;
    private final CapabilityImportIdempotencyService idempotency;
    private final CapabilityCategoryService categoryService;
    private final TransactionTemplate tx;
    private final AuditPort audit;
    private final ClockHolder clock;
    private final org.springframework.jdbc.core.JdbcTemplate jdbc;

    public McpImportService(
            ModelScopeMcpGateway gateway,
            CapabilityRepository capabilities,
            CapabilityPackageBuilder packageBuilder,
            CapabilityAdminService admin,
            CapabilityImportIdempotencyService idempotency,
            CapabilityCategoryService categoryService,
            TransactionTemplate tx,
            AuditPort audit,
            ClockHolder clock,
            org.springframework.jdbc.core.JdbcTemplate jdbc) {
        this.gateway = gateway;
        this.capabilities = capabilities;
        this.packageBuilder = packageBuilder;
        this.admin = admin;
        this.idempotency = idempotency;
        this.categoryService = categoryService;
        this.tx = tx;
        this.audit = audit;
        this.clock = clock;
        this.jdbc = jdbc;
    }

    /** 魔搭 MCP 广场搜索（hosted-only 标记 config_available=false，禁选）。 */
    public CapabilityExternalDtos.ExternalMcpSearchResult search(String keyword, int page) {
        CapabilityExternalDtos.ExternalMcpSearchResult result = gateway.search(keyword, page);
        List<CapabilityExternalDtos.ExternalMcpItem> annotated = new ArrayList<>();
        for (var item : result.items()) {
            annotated.add(new CapabilityExternalDtos.ExternalMcpItem(
                    item.publisher(), item.display_name(), item.summary(), item.license(),
                    item.icon_key(), item.env_keys(), item.tool_count(), item.config_available(),
                    capabilities.findCapabilityBySource("modelscope", "mcp/" + item.publisher())
                            .isPresent(),
                    item.call_count()));
        }
        return new CapabilityExternalDtos.ExternalMcpSearchResult(
                result.keyword(), result.page(), result.total(), annotated);
    }

    /** 魔搭 MCP 预览（Readme 原文由前端净化后渲染；stdio 配置摘要）。 */
    public CapabilityExternalDtos.ExternalMcpPreview preview(String publisher) {
        return gateway.preview(publisher);
    }

    /** 批量导入魔搭 MCP（Idempotency-Key 必填，单批 ≤20；仅 stdio；批次分类整批先校验）。 */
    public Map<String, Object> importModelScopeMcp(
            String actorAccountId,
            String idempotencyKey,
            List<Map<String, Object>> items,
            Object categories) {
        if (idempotencyKey == null || idempotencyKey.isBlank()) {
            throw new IllegalArgumentException("Idempotency-Key 必填");
        }
        if (items == null || items.isEmpty()) {
            throw new IllegalArgumentException("导入清单不能为空");
        }
        if (items.size() > MAX_BATCH) {
            throw new IllegalArgumentException("单批导入最多 " + MAX_BATCH + " 项");
        }
        String categoryCode = requireBatchCategory(categories);
        Map<String, Object> hashRequest = new LinkedHashMap<>();
        hashRequest.put("items", items);
        hashRequest.put("categories", categoryCode == null ? List.of() : List.of(categoryCode));
        return idempotency.execute(actorAccountId, idempotencyKey, "modelscope",
                hashRequest, () -> doImportModelScope(items, categoryCode), Map.class,
                result -> overallStatus(result));
    }

    /** 手动注册 MCP（Idempotency-Key 必填；stdio/http 两分支；不接收凭证值；批次分类整批先校验）。 */
    public Map<String, Object> importManualMcp(
            String actorAccountId, String idempotencyKey, Map<String, Object> request) {
        if (idempotencyKey == null || idempotencyKey.isBlank()) {
            throw new IllegalArgumentException("Idempotency-Key 必填");
        }
        String transport = String.valueOf(request.getOrDefault("transport", ""));
        if (!Set.of("stdio", "http").contains(transport)) {
            throw new ApiException(
                    ApiError.CAPABILITY_CONNECTOR_CONFIG_INVALID,
                    HttpStatus.BAD_REQUEST,
                    "transport 仅允许 stdio/http");
        }
        String categoryCode = requireBatchCategory(request.get("categories"));
        return idempotency.execute(actorAccountId, idempotencyKey, "mcp",
                request, () -> doImportManual(request, categoryCode), Map.class,
                result -> overallStatus(result));
    }

    /**
     * 批次分类单选校验（§3.17 2026-12-02）：空＝未分类；>1 拒；单值须存在＋published＋
     * appliesTo 覆盖 connector（字典校验复用平台分类服务）。整批先校验——校验失败整批拒绝、零写入。
     */
    private String requireBatchCategory(Object rawCategories) {
        List<String> codes = stringList(rawCategories);
        if (codes.isEmpty()) {
            return null;
        }
        if (codes.size() > 1) {
            throw new ApiException(
                    ApiError.CAPABILITY_CATEGORY_INVALID,
                    HttpStatus.BAD_REQUEST,
                    "分类单选：最多选择一个类别");
        }
        categoryService.validateSingle("connector", codes.get(0), null);
        return codes.get(0);
    }

    /** 整批行状态声明：全成 succeeded／全败 failed／混合 partial。 */
    @SuppressWarnings("unchecked")
    private String overallStatus(Object result) {
        List<Map<String, Object>> rows =
                (List<Map<String, Object>>) ((Map<?, ?>) result).get("items");
        long failed = rows.stream()
                .filter(r -> !"succeeded".equals(r.get("status"))).count();
        return failed == 0 ? "succeeded" : failed == rows.size() ? "failed" : "partial";
    }

    private Map<String, Object> doImportModelScope(List<Map<String, Object>> items, String categoryCode) {
        List<Map<String, Object>> rows = new ArrayList<>();
        for (Map<String, Object> item : items) {
            rows.add(importModelScopeItem(item, categoryCode));
        }
        return resultOf("modelscope", rows);
    }

    private Map<String, Object> importModelScopeItem(Map<String, Object> item, String categoryCode) {
        String publisher = String.valueOf(item.getOrDefault("publisher", ""));
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("external_id", "mcp/" + publisher);
        try {
            if (publisher.isBlank()) {
                throw new ApiException(ApiError.CAPABILITY_EXTERNAL_IMPORT_FAILED,
                        HttpStatus.BAD_REQUEST, "publisher 必填");
            }
            // 权威配置回读：config 缺失或缺 command＝hosted-only，禁选
            ModelScopeMcpGateway.McpAuthorityConfig config = gateway.authorityConfig(publisher);
            // EnvSchema 键白名单：请求 env_keys 必须是上游声明的子集
            List<String> envKeys = stringList(item.get("env_keys"));
            validateCredentialKeys(envKeys);
            List<String> allowed = new ArrayList<>(config.envKeys());
            for (String key : envKeys) {
                if (!allowed.contains(key)) {
                    throw new ApiException(ApiError.CAPABILITY_CONNECTOR_CONFIG_INVALID,
                            HttpStatus.BAD_REQUEST,
                            "env_keys 不在上游 EnvSchema 白名单：" + key);
                }
            }
            String capabilityId = ShortId.next();
            String displayName = item.get("display_name") != null
                    && !String.valueOf(item.get("display_name")).isBlank()
                    ? String.valueOf(item.get("display_name")) : publisher;
            // connector.json 只写非敏感键与 key_ref（零密钥明文）
            Map<String, Object> connectorManifest = new LinkedHashMap<>();
            connectorManifest.put("mcp_type", "stdio");
            connectorManifest.put("command", config.command());
            connectorManifest.put("args", config.args());
            connectorManifest.put("env_key_refs", keyRefs(capabilityId, envKeys));
            Map<String, Object> source = new LinkedHashMap<>();
            source.put("type", "modelscope");
            source.put("external_id", "mcp/" + publisher);
            source.put("url", "https://www.modelscope.cn/mcps/" + publisher);
            registerConnector(capabilityId, "modelscope", displayName, source,
                    "modelscope", "mcp/" + publisher, "1.0.0", connectorManifest, categoryCode);
            audit.write(
                    "admin.capability.external.mcp_imported",
                    "capability",
                    capabilityId,
                    null,
                    // 审计只含键名与 key_ref，不含 env 值
                    Map.of("source", "modelscope", "publisher", publisher,
                            "env_keys", envKeys,
                            "key_refs", keyRefs(capabilityId, envKeys)));
            return succeededRow(row, capabilityId, "1.0.0");
        } catch (ApiException e) {
            return failedRow(row, e.code(), e.getMessage());
        } catch (DuplicateKeyException e) {
            return failedRow(row, ApiError.CAPABILITY_EXTERNAL_DUPLICATE,
                    "来源条目或名称已存在：" + publisher);
        } catch (RuntimeException e) {
            return failedRow(row, ApiError.CAPABILITY_EXTERNAL_IMPORT_FAILED,
                    "导入失败：" + e.getMessage());
        }
    }

    private Map<String, Object> doImportManual(Map<String, Object> request, String categoryCode) {
        List<Map<String, Object>> rows = new ArrayList<>();
        Map<String, Object> row = new LinkedHashMap<>();
        rows.add(row);
        try {
            String transport = String.valueOf(request.get("transport"));
            String displayName = String.valueOf(request.getOrDefault("display_name", ""));
            List<String> envKeys = stringList(request.get("env_keys"));
            List<String> headerKeys = stringList(request.get("header_keys"));
            validateCredentialKeys(envKeys);
            validateCredentialKeys(headerKeys);
            String command = String.valueOf(request.getOrDefault("command", ""));
            String url = String.valueOf(request.getOrDefault("url", ""));
            List<String> args = stringList(request.get("args"));
            if ("stdio".equals(transport) && command.isBlank()) {
                throw new ApiException(ApiError.CAPABILITY_CONNECTOR_CONFIG_INVALID,
                        HttpStatus.BAD_REQUEST, "stdio 须提供 command");
            }
            if ("http".equals(transport)
                    && (url.isBlank() || !HTTP_URL.matcher(url).matches())) {
                throw new ApiException(ApiError.CAPABILITY_CONNECTOR_CONFIG_INVALID,
                        HttpStatus.BAD_REQUEST, "http 须提供合法 URL");
            }
            String capabilityId = ShortId.next();
            Map<String, Object> connectorManifest = new LinkedHashMap<>();
            connectorManifest.put("mcp_type", transport);
            if ("stdio".equals(transport)) {
                connectorManifest.put("command", command);
                connectorManifest.put("args", args);
                connectorManifest.put("env_key_refs", keyRefs(capabilityId, envKeys));
            } else {
                connectorManifest.put("url", url);
                connectorManifest.put("headers_key_refs", keyRefs(capabilityId, headerKeys));
            }
            // 手动注册非外部来源：capability.json 不写 source 节（扫描要求 source.type/external_id
            // 非空；来源归属只落 business_capability 行 source_type='mcp'，external_id 为 NULL）
            Map<String, Object> source = Map.of();
            registerConnector(capabilityId, "mcp", displayName, source,
                    "mcp", null, "1.0.0", connectorManifest, categoryCode);
            audit.write(
                    "admin.capability.external.mcp_imported",
                    "capability",
                    capabilityId,
                    null,
                    Map.of("source", "mcp", "transport", transport,
                            "env_keys", envKeys, "header_keys", headerKeys,
                            "key_refs", keyRefs(capabilityId, envKeys)));
            succeededRow(row, capabilityId, "1.0.0");
        } catch (ApiException e) {
            failedRow(row, e.code(), e.getMessage());
        } catch (DuplicateKeyException e) {
            failedRow(row, ApiError.CAPABILITY_EXTERNAL_DUPLICATE,
                    "名称已存在（同 kind/publisher/display_name）");
        } catch (RuntimeException e) {
            failedRow(row, ApiError.CAPABILITY_EXTERNAL_IMPORT_FAILED,
                    "导入失败：" + e.getMessage());
        }
        return resultOf("mcp", rows);
    }

    /** 建能力行（kind=connector；来源与图标）＋包转换＋统一上传流水线落 draft（逐项事务；
     * 批次分类已整批校验，仅对成功项在同事务回写 category_code）。 */
    private void registerConnector(
            String capabilityId,
            String publisher,
            String displayName,
            Map<String, Object> source,
            String sourceType,
            String sourceExternalId,
            String version,
            Map<String, Object> connectorManifest,
            String categoryCode) {
        byte[] packageBytes = packageBuilder.connector(
                capabilityId, version, displayName, "modelscope".equals(sourceType)
                        ? "modelscope" : null,
                source, List.of(), connectorManifest);
        tx.execute(status -> {
            CapabilityDO capability = new CapabilityDO(
                    capabilityId,
                    "connector",
                    publisher,
                    displayName,
                    "MCP 连接器（" + connectorManifest.get("mcp_type") + "）",
                    "draft",
                    sourceType,
                    sourceExternalId,
                    source.get("url") == null ? null : String.valueOf(source.get("url")),
                    null,
                    version,
                    Timestamp.from(clock.now()),
                    Timestamp.from(clock.now()));
            capabilities.insertCapability(capability);
            if (categoryCode != null) {
                // 分类为能力级展示列（V13），建行后同事务回写（§3.17 批次分类落库口径）
                jdbc.update(
                        "UPDATE business_capability SET category_code = ? WHERE capability_id = ?",
                        categoryCode,
                        capabilityId);
            }
            admin.uploadBytes(capabilityId, version, packageBytes);
            return null;
        });
    }

    private static List<String> keyRefs(String capabilityId, List<String> keys) {
        List<String> refs = new ArrayList<>();
        for (String key : keys) {
            refs.add("uwork:connector:" + capabilityId + ":" + key);
        }
        return refs;
    }

    private static void validateCredentialKeys(List<String> keys) {
        for (String key : keys) {
            if (!CREDENTIAL_KEY.matcher(key).matches()) {
                throw new ApiException(
                        ApiError.CAPABILITY_CONNECTOR_CONFIG_INVALID,
                        HttpStatus.BAD_REQUEST,
                        "凭证键命名非法（须 ^[A-Z][A-Z0-9_]{0,63}$）：" + key);
            }
        }
    }

    @SuppressWarnings("unchecked")
    private static List<String> stringList(Object value) {
        List<String> keys = new ArrayList<>();
        if (value instanceof List<?> list) {
            for (Object item : list) {
                if (item != null && !String.valueOf(item).isBlank()) {
                    keys.add(String.valueOf(item));
                }
            }
        }
        return keys;
    }

    private static Map<String, Object> resultOf(String source, List<Map<String, Object>> rows) {
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("source", source);
        result.put("items", rows);
        return result;
    }

    private static Map<String, Object> succeededRow(
            Map<String, Object> row, String capabilityId, String version) {
        row.put("status", "succeeded");
        row.put("capability_id", capabilityId);
        row.put("version", version);
        return row;
    }

    private static Map<String, Object> failedRow(
            Map<String, Object> row, String errorCode, String message) {
        row.put("status", "failed");
        row.put("error_code", errorCode);
        row.put("error", message);
        return row;
    }
}
