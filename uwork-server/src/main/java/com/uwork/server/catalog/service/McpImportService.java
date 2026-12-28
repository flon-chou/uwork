package com.uwork.server.catalog.service;

import cn.hutool.core.util.StrUtil;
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
 * mcp_type/command/args/url/auth_type/env_key_refs/headers_key_refs/credential_keys/permissions；
 * 请求/响应/日志/审计零密钥明文。
 * key_ref 形态（§3.10 2026-12-02 纠错）：env_key_refs/headers_key_refs 为 name→key_ref 映射（对象），
 * 不得为字符串数组；内核 connector_directory 解析同锚。
 * 认证声明（§3.17 D9）：auth_type ∈ {none,bearer,custom-header}（oauth2 预留本期拒）；
 * credential_keys[] 携 header/env 名、description、isRequired、isSecret、prefix 元数据。
 * 批次分类（2026-12-02）：请求体 categories 单选；整批先校验（字典存在＋published＋appliesTo 覆盖），
 * 通过后仅对成功项落 business_capability.category_code。
 * 图标与重复导入（2026-12-04 D1/D2）：搜索逐条下载 FromSiteIcon 登记本地资产（V16 映射去重）；
 * 导入优先复用已登记键；同来源已存在不拒绝——仅刷新元数据（图标/最近同步时间），展示字段与连接声明不变；
 * 手动注册支持随请求提交 icon_key（R4）。逐项结果 result∈created/refreshed/unchanged。
 * 摘要（2026-12-04 C6/D8）：手动注册 body 可选 summary，空白→null；不再写硬编码占位摘要。
 */
@Service
public class McpImportService {

    private static final int MAX_BATCH = 20;
    private static final Set<String> AUTH_TYPES = Set.of("none", "bearer", "custom-header");
    private static final String AUTH_BEARER_HEADER = "Authorization";
    private static final String AUTH_BEARER_PREFIX = "Bearer ";
    /** 凭证键命名（§3.10 key_ref 口径）。 */
    static final Pattern CREDENTIAL_KEY = Pattern.compile("[A-Z][A-Z0-9_]{0,63}");
    /** HTTP 请求头名（RFC 7230 token；bearer/custom-header 声明面）。 */
    static final Pattern HEADER_NAME = Pattern.compile("[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}");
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
    private final ExternalIconService externalIcons;
    private final SourceHttpClient sourceHttp;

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
            org.springframework.jdbc.core.JdbcTemplate jdbc,
            ExternalIconService externalIcons,
            SourceHttpClient sourceHttp) {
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
        this.externalIcons = externalIcons;
        this.sourceHttp = sourceHttp;
    }

    /**
     * 魔搭 MCP 广场搜索（hosted-only 标记 config_available=false，禁选）。
     * 图标直回上游 FromSiteIcon 为 icon_url 由前端直渲（2026-12-05 裁定·零下载）。
     */
    public CapabilityExternalDtos.ExternalMcpSearchResult search(String keyword, int page) {
        CapabilityExternalDtos.ExternalMcpSearchResult result = gateway.search(keyword, page);
        List<CapabilityExternalDtos.ExternalMcpItem> annotated = new ArrayList<>();
        for (var item : result.items()) {
            annotated.add(new CapabilityExternalDtos.ExternalMcpItem(
                    item.publisher(), item.display_name(), item.summary(), item.license(),
                    item.icon_key(),
                    item.env_keys(), item.tool_count(), item.config_available(),
                    capabilities.findCapabilityBySource("modelscope", "mcp/" + item.publisher())
                            .isPresent(),
                    item.call_count(), item.icon_url()));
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
        requireAuthType(request);
        String categoryCode = requireBatchCategory(request.get("categories"));
        // 图标（2026-12-04 R4）：随注册一次保存；空/缺省＝无图标，非空须命中本地注册表
        String iconKey = admin.requireOptionalIconKey(
                request.get("icon_key") == null ? null : String.valueOf(request.get("icon_key")));
        return idempotency.execute(actorAccountId, idempotencyKey, "mcp",
                request, () -> doImportManual(request, categoryCode, iconKey), Map.class,
                result -> overallStatus(result));
    }

    /** 认证方式声明（§3.17 D9）：none/bearer/custom-header；oauth2 预留本期拒。 */
    private static String requireAuthType(Map<String, Object> request) {
        String authType = String.valueOf(request.getOrDefault("auth_type", "none"));
        if ("oauth2".equals(authType)) {
            throw new ApiException(ApiError.CAPABILITY_CONNECTOR_CONFIG_INVALID,
                    HttpStatus.BAD_REQUEST, "oauth2 为预留项，本期不支持（客户端授权流程另期）");
        }
        if (!AUTH_TYPES.contains(authType)) {
            throw new ApiException(ApiError.CAPABILITY_CONNECTOR_CONFIG_INVALID,
                    HttpStatus.BAD_REQUEST,
                    "auth_type 仅允许 none/bearer/custom-header");
        }
        return authType;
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
            // 重复导入（2026-12-04 D2）：同来源已存在不再拒绝，只刷新元数据（图标），不改连接声明
            java.util.Optional<CapabilityDO> existing =
                    capabilities.findCapabilityBySource("modelscope", "mcp/" + publisher);
            if (existing.isPresent()) {
                return refreshModelScopeItem(existing.get(), publisher, row);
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
            // 目录元数据（V38 首次预填）：name=上游 Name（回退 publisher 末段）、展示名=上游中文名
            ModelScopeMcpGateway.McpDirectoryMeta meta = gateway.directoryMeta(publisher);
            String name = firstNonBlank(meta.name(), publisherTail(publisher));
            if (name == null || name.isBlank() || name.length() > 128) {
                throw configInvalid("name 须非空且 ≤128");
            }
            String requestDisplay = StrUtil.trimToNull(text(item.get("display_name")));
            String displayName = requestDisplay != null
                    ? requestDisplay : firstNonBlank(meta.displayName(), publisher);
            // 派生摘要补接上游 AbstractCN→Abstract（此前遗漏恒 null）
            String summary = StrUtil.trimToNull(meta.summary());
            // 图标（§1.5 B-5/D4；2026-12-04 D1）：搜索阶段已登记则复用，否则在此**下载**
            // （网络在事务外）；注册随建行事务（SEC2/m1）
            String cachedIconKey = externalIcons
                    .findRegistered("modelscope", "mcp/" + publisher).orElse(null);
            byte[] iconBytes = null;
            String iconWarning = null;
            if (cachedIconKey == null) {
                try {
                    String iconUrl = gateway.iconUrl(publisher);
                    if (iconUrl == null || iconUrl.isBlank()) {
                        iconWarning = "上游无图标字段，icon_key 缺省";
                    } else if (!CapabilitySyncService.isHttpUrl(iconUrl)) {
                        iconWarning = "上游图标地址非法（仅接受 http(s)），icon_key 缺省";
                    } else {
                        iconBytes = sourceHttp.getBytes(iconUrl);
                    }
                } catch (RuntimeException e) {
                    iconWarning = "上游图标下载失败，icon_key 缺省：" + e.getMessage();
                }
            }
            java.util.concurrent.atomic.AtomicReference<String> registryWarning =
                    new java.util.concurrent.atomic.AtomicReference<>();
            // connector.json 只写非敏感键与 key_ref（零密钥明文；name→key_ref 映射＋键元数据）
            List<CapabilityExternalDtos.ConnectorCredentialKey> credentialKeys =
                    credentialKeys(envKeys, "stdio", "none", null);
            Map<String, Object> connectorManifest = new LinkedHashMap<>();
            connectorManifest.put("mcp_type", "stdio");
            connectorManifest.put("name", name);
            connectorManifest.put("command", config.command());
            connectorManifest.put("args", config.args());
            connectorManifest.put("auth_type", "none");
            connectorManifest.put("env_key_refs", keyRefMap(capabilityId, credentialKeys));
            connectorManifest.put("credential_keys", manifestKeys(credentialKeys));
            Map<String, Object> source = new LinkedHashMap<>();
            source.put("type", "modelscope");
            source.put("external_id", "mcp/" + publisher);
            source.put("url", "https://www.modelscope.cn/mcps/" + publisher);
            registerConnector(capabilityId, name, "modelscope", displayName, summary, source,
                    "modelscope", "mcp/" + publisher, "1.0.0", connectorManifest,
                    iconBytes, cachedIconKey, categoryCode, registryWarning);
            if (iconWarning == null) {
                iconWarning = registryWarning.get();
            }
            audit.write(
                    "admin.capability.external.mcp_imported",
                    "capability",
                    capabilityId,
                    null,
                    // 审计只含键名与 key_ref，不含 env 值
                    Map.of("source", "modelscope", "publisher", publisher,
                            "env_keys", envKeys,
                            "key_refs", keyRefMap(capabilityId, credentialKeys)));
            Map<String, Object> succeeded = succeededRow(row, capabilityId, "1.0.0");
            succeeded.put("result", "created");
            if (iconWarning != null) {
                succeeded.put("warning", iconWarning);
            }
            return succeeded;
        } catch (ApiException e) {
            return failedRow(row, e.code(), e.getMessage());
        } catch (DuplicateKeyException e) {
            return failedRow(row, ApiError.CAPABILITY_EXTERNAL_DUPLICATE,
                    "名称已存在（同类型/发布者/展示名唯一）：" + publisher);
        } catch (RuntimeException e) {
            return failedRow(row, ApiError.CAPABILITY_EXTERNAL_IMPORT_FAILED,
                    "导入失败：" + e.getMessage());
        }
    }

    /**
     * 已导入魔搭 MCP 的重复导入（D2）：不改连接声明与展示字段，仅刷新图标与最近同步时间；
     * 上游无图/取图失败保留原图标。结果 refreshed/unchanged。
     */
    private Map<String, Object> refreshModelScopeItem(
            CapabilityDO existing, String publisher, Map<String, Object> row) {
        List<String> warnings = new ArrayList<>();
        byte[] iconBytes = refreshPublisherIcon(publisher, warnings);
        java.util.concurrent.atomic.AtomicReference<String> resolvedIconKey =
                new java.util.concurrent.atomic.AtomicReference<>(existing.iconKey());
        tx.execute(status -> {
            String iconKey = existing.iconKey();
            if (iconBytes != null) {
                try {
                    iconKey = externalIcons.refresh(
                            "modelscope", "mcp/" + publisher, existing.iconKey(), iconBytes);
                    resolvedIconKey.set(iconKey);
                } catch (RuntimeException e) {
                    // 上游图标非法/登记失败：保留原图标，仅 warning（不阻断刷新）
                    warnings.add("上游图标登记失败，保留原图标：" + e.getMessage());
                }
            }
            capabilities.updateCapabilitySyncMeta(
                    existing.capabilityId(), iconBytes == null ? null : iconKey, null, null);
            return null;
        });
        boolean iconChanged = iconBytes != null
                && !java.util.Objects.equals(resolvedIconKey.get(), existing.iconKey());
        row.put("status", "succeeded");
        row.put("result", iconChanged ? "refreshed" : "unchanged");
        row.put("capability_id", existing.capabilityId());
        if (!warnings.isEmpty()) {
            row.put("warning", String.join("；", warnings));
        }
        audit.write(
                "admin.capability.external.mcp_refreshed",
                "capability",
                existing.capabilityId(),
                null,
                Map.of("source", "modelscope", "publisher", publisher,
                        "result", iconChanged ? "refreshed" : "unchanged"));
        return row;
    }

    /** 刷新用图标下载（事务外）：上游非空才更新；失败保留原图标（warning）。 */
    private byte[] refreshPublisherIcon(String publisher, List<String> warnings) {
        String iconUrl;
        try {
            iconUrl = gateway.iconUrl(publisher);
        } catch (RuntimeException e) {
            warnings.add("上游图标取址失败，保留原图标：" + e.getMessage());
            return null;
        }
        if (iconUrl == null || iconUrl.isBlank()) {
            return null;
        }
        if (!CapabilitySyncService.isHttpUrl(iconUrl)) {
            warnings.add("上游图标地址非法（仅接受 http(s)），保留原图标");
            return null;
        }
        try {
            return sourceHttp.getBytes(iconUrl);
        } catch (RuntimeException e) {
            warnings.add("上游图标下载失败，保留原图标：" + e.getMessage());
            return null;
        }
    }

    private Map<String, Object> doImportManual(
            Map<String, Object> request, String categoryCode, String iconKey) {
        List<Map<String, Object>> rows = new ArrayList<>();
        Map<String, Object> row = new LinkedHashMap<>();
        rows.add(row);
        try {
            String transport = String.valueOf(request.get("transport"));
            String authType = requireAuthType(request);
            String displayName = String.valueOf(request.getOrDefault("display_name", ""));
            // 声明名（V38）：可选，缺省回退 display_name；存在须非空且 ≤128
            String requestedName = StrUtil.trimToNull(text(request.get("name")));
            String name = requestedName != null ? requestedName : displayName;
            if (name.isBlank() || name.length() > 128) {
                throw configInvalid("name 须非空且 ≤128");
            }
            // 描述（C6/D8）：可选，空白→null（不再写硬编码占位摘要）
            String summary = StrUtil.trimToNull(text(request.get("summary")));
            String command = String.valueOf(request.getOrDefault("command", ""));
            String url = String.valueOf(request.getOrDefault("url", ""));
            List<String> args = stringList(request.get("args"));
            boolean stdio = "stdio".equals(transport);
            if (stdio && !"none".equals(authType)) {
                throw new ApiException(ApiError.CAPABILITY_CONNECTOR_CONFIG_INVALID,
                        HttpStatus.BAD_REQUEST, "bearer/custom-header 仅适用 http 传输");
            }
            if (stdio && command.isBlank()) {
                throw new ApiException(ApiError.CAPABILITY_CONNECTOR_CONFIG_INVALID,
                        HttpStatus.BAD_REQUEST, "stdio 须提供 command");
            }
            if (!stdio && (url.isBlank() || !HTTP_URL.matcher(url).matches())) {
                throw new ApiException(ApiError.CAPABILITY_CONNECTOR_CONFIG_INVALID,
                        HttpStatus.BAD_REQUEST, "http 须提供合法 URL");
            }
            String capabilityId = ShortId.next();
            // 键集＝env_keys/header_keys 简写 ∪ credential_keys[]（去重）；元数据只含键名与用途
            List<String> declared = stringList(request.get(stdio ? "env_keys" : "header_keys"));
            List<CapabilityExternalDtos.ConnectorCredentialKey> credentialKeys =
                    credentialKeys(declared, transport, authType,
                            request.get("credential_keys"));
            Map<String, Object> connectorManifest = new LinkedHashMap<>();
            connectorManifest.put("mcp_type", transport);
            connectorManifest.put("name", name);
            if (stdio) {
                connectorManifest.put("command", command);
                connectorManifest.put("args", args);
            } else {
                connectorManifest.put("url", url);
            }
            connectorManifest.put("auth_type", authType);
            connectorManifest.put(stdio ? "env_key_refs" : "headers_key_refs",
                    keyRefMap(capabilityId, credentialKeys));
            connectorManifest.put("credential_keys", manifestKeys(credentialKeys));
            // 手动注册非外部来源：capability.json 不写 source 节（扫描要求 source.type/external_id
            // 非空；来源归属只落 business_capability 行 source_type='mcp'，external_id 为 NULL）
            Map<String, Object> source = Map.of();
            registerConnector(capabilityId, name, "mcp", displayName, summary, source,
                    "mcp", null, "1.0.0", connectorManifest, null, iconKey, categoryCode, null);
            audit.write(
                    "admin.capability.external.mcp_imported",
                    "capability",
                    capabilityId,
                    null,
                    Map.of("source", "mcp", "transport", transport, "auth_type", authType,
                            "env_keys", stdio ? declared : List.of(),
                            "header_keys", stdio ? List.of() : declared,
                            "key_refs", keyRefMap(capabilityId, credentialKeys)));
            succeededRow(row, capabilityId, "1.0.0");
            row.put("result", "created");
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

    /** 建能力行（kind=connector；声明名、来源、图标与派生描述）＋包转换＋统一上传流水线落 draft（逐项事务；
     * 批次分类已整批校验，仅对成功项在同事务回写 category_code）。 */
    private void registerConnector(
            String capabilityId,
            String name,
            String publisher,
            String displayName,
            String summary,
            Map<String, Object> source,
            String sourceType,
            String sourceExternalId,
            String version,
            Map<String, Object> connectorManifest,
            byte[] iconBytes,
            String presetIconKey,
            String categoryCode,
            java.util.concurrent.atomic.AtomicReference<String> iconWarning) {
        tx.execute(status -> {
            // m1：图标注册与能力建行同事务——回滚时图标行回滚、文件经事务同步器删除；
            // 登记失败仅降级为 warning（图标可选），不阻断导入。
            // presetIconKey：搜索阶段已登记键 / 手动注册随请求提交的 icon_key（不再重复注册）
            String iconKey = presetIconKey;
            if (iconKey == null && iconBytes != null) {
                try {
                    iconKey = externalIcons.registerImported(
                            sourceType, sourceExternalId, iconBytes);
                } catch (RuntimeException e) {
                    if (iconWarning != null) {
                        iconWarning.set("上游图标登记失败，icon_key 缺省：" + e.getMessage());
                    }
                }
            }
            byte[] packageBytes = packageBuilder.connector(
                    capabilityId, version, displayName, summary, iconKey,
                    source, List.of(), connectorManifest);
            CapabilityDO capability = new CapabilityDO(
                    capabilityId,
                    "connector",
                    publisher,
                    displayName,
                    summary,
                    "draft",
                    sourceType,
                    sourceExternalId,
                    source.get("url") == null ? null : String.valueOf(source.get("url")),
                    null,
                    version,
                    Timestamp.from(clock.now()),
                    Timestamp.from(clock.now()),
                    iconKey,
                    firstNonBlank(name, displayName),
                    null);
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

    /**
     * 凭证键归一（§3.17 D9；US-PLT-02 服务端 GWT）：键集＝简写键名（env_keys/header_keys）
     * ∪ credential_keys[].key；元数据缺省 name 同键名、description 空、必填、密钥、无前缀。
     * http 侧按 auth_type 校验：none 不得声明键、bearer 单键且 header 名固定 Authorization
     * （前缀 Bearer ）、custom-header 至少一键。非法键名/形态拒 CAPABILITY_CONNECTOR_CONFIG_INVALID。
     */
    static List<CapabilityExternalDtos.ConnectorCredentialKey> credentialKeys(
            List<String> declared, String transport, String authType, Object rawMetadata) {
        boolean stdio = "stdio".equals(transport);
        Map<String, CapabilityExternalDtos.ConnectorCredentialKey> byKey = new LinkedHashMap<>();
        for (String key : declared) {
            byKey.put(key, new CapabilityExternalDtos.ConnectorCredentialKey(
                    key, key, "", true, true, ""));
        }
        if (rawMetadata != null) {
            if (!(rawMetadata instanceof List<?> entries)) {
                throw configInvalid("credential_keys 须为数组");
            }
            for (Object entry : entries) {
                if (!(entry instanceof Map<?, ?> node)) {
                    throw configInvalid("credential_keys 项须为对象");
                }
                String key = text(node.get("key"));
                String name = text(node.get("name"));
                String prefix = text(node.get("prefix"));
                // B2-server：prefix 仅 http 声明使用；拒绝换行/超长（CRLF 注入防护），stdio 置空
                if (prefix.contains("\r") || prefix.contains("\n") || prefix.length() > 32) {
                    throw configInvalid("credential_keys.prefix 非法：" + key);
                }
                byKey.put(key, new CapabilityExternalDtos.ConnectorCredentialKey(
                        key, name.isBlank() ? key : name, text(node.get("description")),
                        flag(node.get("isRequired")), flag(node.get("isSecret")),
                        stdio ? "" : prefix));
            }
        }
        validateCredentialKeys(List.copyOf(byKey.keySet()));
        List<CapabilityExternalDtos.ConnectorCredentialKey> keys = new ArrayList<>(byKey.values());
        for (var key : keys) {
            if (stdio ? !CREDENTIAL_KEY.matcher(key.name()).matches()
                    : !HEADER_NAME.matcher(key.name()).matches()) {
                throw configInvalid((stdio ? "env 名非法：" : "header 名非法：") + key.name());
            }
        }
        if (stdio) {
            return keys;
        }
        // m3：HTTP header 名大小写不敏感——重复会静默覆盖 key_ref，显式拒绝
        java.util.Set<String> headerNames = new java.util.HashSet<>();
        for (var key : keys) {
            if (!headerNames.add(key.name().toLowerCase(java.util.Locale.ROOT))) {
                throw configInvalid("header 名重复（大小写不敏感）：" + key.name());
            }
        }
        if ("none".equals(authType) && !keys.isEmpty()) {
            throw configInvalid("auth_type=none 不得声明凭证键（须显式声明 bearer/custom-header）");
        }
        if ("bearer".equals(authType)) {
            if (keys.size() != 1) {
                throw configInvalid("bearer 须且仅声明一个凭证键");
            }
            var single = keys.get(0);
            return List.of(new CapabilityExternalDtos.ConnectorCredentialKey(
                    single.key(), AUTH_BEARER_HEADER, single.description(),
                    single.isRequired(), single.isSecret(), AUTH_BEARER_PREFIX));
        }
        if ("custom-header".equals(authType) && keys.isEmpty()) {
            throw configInvalid("custom-header 须至少声明一个凭证键");
        }
        return keys;
    }

    /** name→key_ref 映射（§3.10 2026-12-02 纠错：不得为数组；与内核 connector_directory 同锚）。 */
    static Map<String, String> keyRefMap(
            String capabilityId, List<CapabilityExternalDtos.ConnectorCredentialKey> keys) {
        Map<String, String> refs = new LinkedHashMap<>();
        for (var key : keys) {
            refs.put(key.name(), "uwork:connector:" + capabilityId + ":" + key.key());
        }
        return refs;
    }

    /** connector.json 的 credential_keys[]（键元数据序列化形）。 */
    static List<Map<String, Object>> manifestKeys(
            List<CapabilityExternalDtos.ConnectorCredentialKey> keys) {
        List<Map<String, Object>> rows = new ArrayList<>();
        for (var key : keys) {
            rows.add(key.toManifest());
        }
        return rows;
    }

    /** publisher＝owner/name；取末段 name 作声明名回退。 */
    private static String publisherTail(String publisher) {
        int slash = publisher.lastIndexOf('/');
        return slash >= 0 && slash + 1 < publisher.length()
                ? publisher.substring(slash + 1) : publisher;
    }

    private static String firstNonBlank(String primary, String fallback) {
        return primary == null || primary.isBlank() ? fallback : primary.trim();
    }

    private static String text(Object value) {
        return value == null ? "" : String.valueOf(value);
    }

    private static boolean flag(Object value) {
        if (value == null) {
            return true;
        }
        if (!(value instanceof Boolean flag)) {
            throw configInvalid("isRequired/isSecret 须为布尔值");
        }
        return flag;
    }

    private static ApiException configInvalid(String message) {
        return new ApiException(ApiError.CAPABILITY_CONNECTOR_CONFIG_INVALID,
                HttpStatus.BAD_REQUEST, message);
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
