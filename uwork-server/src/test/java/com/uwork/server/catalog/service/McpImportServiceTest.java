package com.uwork.server.catalog.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.uwork.server.catalog.dao.CapabilityRepository;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.AuditPort;
import com.uwork.server.common.ClockHolder;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.function.Supplier;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.ObjectMapper;

/**
 * MCP 导入 connector.json 生成判据（§3.17/§3.10 2026-12-02 纠错；US-PLT-02 服务端 GWT）：
 * env_key_refs/headers_key_refs 为 name→key_ref 映射（非数组）；auth_type 与键元数据落盘；
 * oauth2 预留拒、none＋凭证键拒、bearer 单键固定 Authorization（前缀 Bearer ）；包内零密钥明文。
 */
class McpImportServiceTest {

    private static final String ACTOR = "acct00000001";

    private final ModelScopeMcpGateway gateway = mock(ModelScopeMcpGateway.class);
    private final CapabilityRepository capabilities = mock(CapabilityRepository.class);
    private final CapabilityAdminService admin = mock(CapabilityAdminService.class);
    private final CapabilityImportIdempotencyService idempotency =
            mock(CapabilityImportIdempotencyService.class);
    private final CapabilityCategoryService categoryService = mock(CapabilityCategoryService.class);
    private final AuditPort audit = mock(AuditPort.class);
    private final JdbcTemplate jdbc = mock(JdbcTemplate.class);
    private final TransactionTemplate tx =
            new TransactionTemplate(mock(PlatformTransactionManager.class));
    private final ExternalIconService externalIcons = mock(ExternalIconService.class);
    private final SourceHttpClient sourceHttp = mock(SourceHttpClient.class);
    private final McpImportService service = new McpImportService(
            gateway, capabilities, new CapabilityPackageBuilder(new ObjectMapper()), admin,
            idempotency, categoryService, tx, audit, ClockHolder.system(), jdbc, externalIcons,
            sourceHttp);

    // m3：HTTP header 名大小写不敏感——重复名会静默覆盖 key_ref，必须显式拒绝
    @Test
    void duplicateHeaderNamesRejectedCaseInsensitively() {
        List<Map<String, Object>> metadata = List.of(
                Map.of("key", "API_KEY", "name", "X-Api-Key"),
                Map.of("key", "TRACE_KEY", "name", "x-api-key"));
        assertThatThrownBy(() -> McpImportService.credentialKeys(
                List.of(), "http", "custom-header", metadata))
                .isInstanceOfSatisfying(ApiException.class, e -> {
                    assertThat(e.code())
                            .isEqualTo(ApiError.CAPABILITY_CONNECTOR_CONFIG_INVALID);
                    assertThat(e.getMessage()).contains("大小写不敏感");
                });
    }

    @Test
    void distinctHeaderNamesAccepted() {
        List<Map<String, Object>> metadata = List.of(
                Map.of("key", "API_KEY", "name", "X-Api-Key"),
                Map.of("key", "TRACE_KEY", "name", "X-Trace"));
        var keys = McpImportService.credentialKeys(
                List.of(), "http", "custom-header", metadata);
        assertThat(keys).extracting(key -> key.name())
                .containsExactly("X-Api-Key", "X-Trace");
    }

    @BeforeEach
    void setUp() {
        // 幂等包装直通（分类/请求校验先于幂等执行，本面不触达幂等库）
        when(idempotency.execute(any(), any(), any(), any(), any(), any(), any()))
                .thenAnswer(invocation -> ((Supplier<?>) invocation.getArgument(4)).get());
        when(gateway.directoryMeta("org/demo-mcp")).thenReturn(
                new ModelScopeMcpGateway.McpDirectoryMeta("demo-mcp", "演示MCP", "中文摘要"));
    }

    @Test
    void stdioEnvKeysBecomeNameToKeyRefMapNotArray() {
        Map<String, Object> result = importManual(Map.of(
                "transport", "stdio", "display_name", "本地MCP", "command", "npx",
                "args", List.of("-y", "pkg"), "env_keys", List.of("API_KEY")));
        String capabilityId = succeeded(result);
        String manifest = entryOf(capabilityId, "connector.json");
        assertThat(manifest)
                .contains("\"env_key_refs\":{\"API_KEY\":\"uwork:connector:"
                        + capabilityId + ":API_KEY\"}")
                .doesNotContain("\"env_key_refs\":[")
                .doesNotContain("headers_key_refs")
                .contains("\"auth_type\":\"none\"")
                .contains("\"credential_keys\":[{\"key\":\"API_KEY\",\"name\":\"API_KEY\""
                        + ",\"description\":\"\",\"isRequired\":true,\"isSecret\":true"
                        + ",\"prefix\":\"\"}]");
        assertNoSecretValue(manifest);
    }

    @Test
    void httpBearerForcesAuthorizationHeaderWithBearerPrefix() {
        Map<String, Object> result = importManual(Map.of(
                "transport", "http", "display_name", "BearerMCP",
                "url", "https://mcp.example.com/mcp", "auth_type", "bearer",
                "credential_keys", List.of(Map.of(
                        "key", "API_TOKEN", "description", "访问令牌"))));
        String capabilityId = succeeded(result);
        String manifest = entryOf(capabilityId, "connector.json");
        assertThat(manifest)
                .contains("\"auth_type\":\"bearer\"")
                .contains("\"headers_key_refs\":{\"Authorization\":\"uwork:connector:"
                        + capabilityId + ":API_TOKEN\"}")
                .contains("\"name\":\"Authorization\"")
                .contains("\"prefix\":\"Bearer \"")
                .contains("\"description\":\"访问令牌\"");
    }

    @Test
    void httpCustomHeaderCarriesKeyMetadata() {
        Map<String, Object> result = importManual(Map.of(
                "transport", "http", "display_name", "自定义头MCP",
                "url", "https://mcp.example.com/mcp", "auth_type", "custom-header",
                "credential_keys", List.of(Map.of(
                        "key", "API_KEY", "name", "X-API-Key", "description", "组织访问密钥",
                        "isRequired", false, "isSecret", true))));
        String capabilityId = succeeded(result);
        String manifest = entryOf(capabilityId, "connector.json");
        assertThat(manifest)
                .contains("\"headers_key_refs\":{\"X-API-Key\":\"uwork:connector:"
                        + capabilityId + ":API_KEY\"}")
                .contains("\"isRequired\":false")
                .contains("\"name\":\"X-API-Key\"");
    }

    @Test
    void oauth2ReservedRejectedWithConfigInvalid() {
        assertThatThrownBy(() -> service.importManualMcp(ACTOR, "key-oauth", Map.of(
                "transport", "http", "display_name", "OAuthMCP",
                "url", "https://mcp.example.com/mcp", "auth_type", "oauth2")))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_CONNECTOR_CONFIG_INVALID));
        verify(admin, never()).uploadBytes(anyString(), anyString(), any());
    }

    @Test
    void noneAuthWithCredentialKeysFailsPerRow() {
        Map<String, Object> result = importManual(Map.of(
                "transport", "http", "display_name", "裸头MCP",
                "url", "https://mcp.example.com/mcp",
                "header_keys", List.of("AUTH_TOKEN")));
        @SuppressWarnings("unchecked")
        Map<String, Object> row = (Map<String, Object>) items(result).get(0);
        assertThat(row.get("status")).isEqualTo("failed");
        assertThat(row.get("error_code")).isEqualTo(ApiError.CAPABILITY_CONNECTOR_CONFIG_INVALID);
        verify(admin, never()).uploadBytes(anyString(), anyString(), any());
    }

    @Test
    void stdioRejectsHeaderAuthTypes() {
        Map<String, Object> result = importManual(Map.of(
                "transport", "stdio", "display_name", "伪BearerMCP", "command", "npx",
                "auth_type", "bearer"));
        @SuppressWarnings("unchecked")
        Map<String, Object> row = (Map<String, Object>) items(result).get(0);
        assertThat(row.get("status")).isEqualTo("failed");
        assertThat(row.get("error_code")).isEqualTo(ApiError.CAPABILITY_CONNECTOR_CONFIG_INVALID);
    }

    @Test
    void invalidCredentialKeyFailsPerRow() {
        Map<String, Object> result = importManual(Map.of(
                "transport", "stdio", "display_name", "坏键MCP", "command", "npx",
                "env_keys", List.of("bad-key")));
        @SuppressWarnings("unchecked")
        Map<String, Object> row = (Map<String, Object>) items(result).get(0);
        assertThat(row.get("status")).isEqualTo("failed");
        assertThat(row.get("error_code")).isEqualTo(ApiError.CAPABILITY_CONNECTOR_CONFIG_INVALID);
    }

    @Test
    void modelscopeImportUsesSameKeyRefShape() {
        when(gateway.authorityConfig("org/demo-mcp")).thenReturn(
                new ModelScopeMcpGateway.McpAuthorityConfig(
                        "org/demo-mcp", "npx", List.of("-y", "demo"), List.of("API_KEY")));
        when(gateway.iconUrl("org/demo-mcp")).thenReturn(null);
        Map<String, Object> result = service.importModelScopeMcp(ACTOR, "key-ms",
                List.of(Map.of("publisher", "org/demo-mcp", "env_keys", List.of("API_KEY"))),
                null);
        String capabilityId = succeeded(result);
        String manifest = entryOf(capabilityId, "connector.json");
        assertThat(manifest)
                .contains("\"env_key_refs\":{\"API_KEY\":\"uwork:connector:"
                        + capabilityId + ":API_KEY\"}")
                .contains("\"auth_type\":\"none\"")
                .contains("\"name\":\"demo-mcp\"");
        // 图标缺省：不写远程地址、不伪造品牌键；逐项 warning
        assertThat(manifest).doesNotContain("\"icon_key\"");
        @SuppressWarnings("unchecked")
        Map<String, Object> row = (Map<String, Object>) items(result).get(0);
        assertThat(String.valueOf(row.get("warning"))).contains("上游无图标字段");
    }

    @Test
    void modelscopeImportPrefillsNameDisplayAndSummaryFromDirectoryMeta() {
        when(gateway.authorityConfig("org/demo-mcp")).thenReturn(
                new ModelScopeMcpGateway.McpAuthorityConfig(
                        "org/demo-mcp", "npx", List.of("-y", "demo"), List.of()));
        when(gateway.iconUrl("org/demo-mcp")).thenReturn(null);
        when(gateway.directoryMeta("org/demo-mcp")).thenReturn(
                new ModelScopeMcpGateway.McpDirectoryMeta("fetch", "魔搭抓取", "上游中文摘要"));

        Map<String, Object> result = service.importModelScopeMcp(ACTOR, "key-ms-meta",
                List.of(Map.of("publisher", "org/demo-mcp")), null);

        String capabilityId = succeeded(result);
        ArgumentCaptor<com.uwork.server.catalog.model.CapabilityDO> inserted =
                ArgumentCaptor.forClass(com.uwork.server.catalog.model.CapabilityDO.class);
        verify(capabilities).insertCapability(inserted.capture());
        assertThat(inserted.getValue().name()).isEqualTo("fetch");
        assertThat(inserted.getValue().displayName()).isEqualTo("魔搭抓取");
        assertThat(inserted.getValue().summary()).isEqualTo("上游中文摘要");
        assertThat(inserted.getValue().summaryOverride()).isNull();
        // 制品入口与根清单同步承载声明名与派生摘要（扫描器单源可再次刷新）
        ArgumentCaptor<byte[]> uploaded = ArgumentCaptor.forClass(byte[].class);
        verify(admin).uploadBytes(eq(capabilityId), eq("1.0.0"), uploaded.capture());
        assertThat(unzipEntry(uploaded.getValue(), "connector.json"))
                .contains("\"name\":\"fetch\"");
        assertThat(unzipEntry(uploaded.getValue(), "capability.json"))
                .contains("\"display_name\":\"魔搭抓取\"")
                .contains("\"summary\":\"上游中文摘要\"");
    }

    @Test
    void modelscopeImportNameFallsBackToPublisherTail() {
        when(gateway.authorityConfig("org/demo-mcp")).thenReturn(
                new ModelScopeMcpGateway.McpAuthorityConfig(
                        "org/demo-mcp", "npx", List.of("-y", "demo"), List.of()));
        when(gateway.iconUrl("org/demo-mcp")).thenReturn(null);
        when(gateway.directoryMeta("org/demo-mcp")).thenReturn(
                new ModelScopeMcpGateway.McpDirectoryMeta(null, "演示MCP", null));

        Map<String, Object> result = service.importModelScopeMcp(ACTOR, "key-ms-name-fallback",
                List.of(Map.of("publisher", "org/demo-mcp")), null);

        succeeded(result);
        ArgumentCaptor<com.uwork.server.catalog.model.CapabilityDO> inserted =
                ArgumentCaptor.forClass(com.uwork.server.catalog.model.CapabilityDO.class);
        verify(capabilities).insertCapability(inserted.capture());
        assertThat(inserted.getValue().name()).isEqualTo("demo-mcp");
        assertThat(inserted.getValue().summary()).isNull();
    }

    @Test
    void manualRegistrationWritesDeclaredNameIntoManifestAndRow() {
        Map<String, Object> result = importManual(Map.of(
                "transport", "stdio", "display_name", "抓取", "name", "fetch", "command", "npx"));

        String capabilityId = succeeded(result);
        argumentCaptorAssert(result, "fetch", "抓取");
        assertThat(entryOf(capabilityId, "connector.json")).contains("\"name\":\"fetch\"");
    }

    @Test
    void manualRegistrationFallsBackNameToDisplayName() {
        Map<String, Object> result = importManual(Map.of(
                "transport", "stdio", "display_name", "无名称MCP", "command", "npx"));

        String capabilityId = succeeded(result);
        argumentCaptorAssert(result, "无名称MCP", "无名称MCP");
        assertThat(entryOf(capabilityId, "connector.json")).contains("\"name\":\"无名称MCP\"");
    }

    private void argumentCaptorAssert(
            Map<String, Object> result, String expectedName, String expectedDisplay) {
        ArgumentCaptor<com.uwork.server.catalog.model.CapabilityDO> inserted =
                ArgumentCaptor.forClass(com.uwork.server.catalog.model.CapabilityDO.class);
        verify(capabilities).insertCapability(inserted.capture());
        assertThat(inserted.getValue().name()).isEqualTo(expectedName);
        assertThat(inserted.getValue().displayName()).isEqualTo(expectedDisplay);
        assertThat(inserted.getValue().summaryOverride()).isNull();
    }

    @Test
    void modelscopeImportDownloadsFromSiteIcon() {
        byte[] png = {(byte) 0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A, 1};
        when(gateway.authorityConfig("org/demo-mcp")).thenReturn(
                new ModelScopeMcpGateway.McpAuthorityConfig(
                        "org/demo-mcp", "npx", List.of("-y", "demo"), List.of()));
        when(gateway.iconUrl("org/demo-mcp")).thenReturn("https://cdn.example.invalid/mcp.png");
        when(sourceHttp.getBytes("https://cdn.example.invalid/mcp.png")).thenReturn(png);
        when(externalIcons.registerImported("modelscope", "mcp/org/demo-mcp", png))
                .thenReturn("icon-mcpicon1234");

        Map<String, Object> result = service.importModelScopeMcp(ACTOR, "key-ms-icon",
                List.of(Map.of("publisher", "org/demo-mcp")), null);

        String capabilityId = succeeded(result);
        // icon_key 属能力清单 capability.json（connector.json 只含连接声明）
        assertThat(entryOf(capabilityId, "capability.json"))
                .contains("\"icon_key\":\"icon-mcpicon1234\"");
        ArgumentCaptor<com.uwork.server.catalog.model.CapabilityDO> row =
                ArgumentCaptor.forClass(com.uwork.server.catalog.model.CapabilityDO.class);
        verify(capabilities).insertCapability(row.capture());
        assertThat(row.getValue().iconKey()).isEqualTo("icon-mcpicon1234");
    }

    @Test
    void modelscopeIconDownloadFailureWarnsButSucceeds() {
        when(gateway.authorityConfig("org/demo-mcp")).thenReturn(
                new ModelScopeMcpGateway.McpAuthorityConfig(
                        "org/demo-mcp", "npx", List.of("-y", "demo"), List.of()));
        when(gateway.iconUrl("org/demo-mcp")).thenReturn("https://cdn.example.invalid/mcp.png");
        when(sourceHttp.getBytes(anyString())).thenThrow(new ApiException(
                ApiError.CAPABILITY_EXTERNAL_SOURCE_UNAVAILABLE,
                org.springframework.http.HttpStatus.BAD_GATEWAY, "不可达"));

        Map<String, Object> result = service.importModelScopeMcp(ACTOR, "key-ms-badicon",
                List.of(Map.of("publisher", "org/demo-mcp")), null);

        assertThat(succeeded(result)).matches("[a-z2-7]{12}");
        @SuppressWarnings("unchecked")
        Map<String, Object> row = (Map<String, Object>) items(result).get(0);
        assertThat(String.valueOf(row.get("warning"))).contains("图标下载失败");
    }

    @Test
void repeatModelscopeImportRefreshesIconOnly() {
        com.uwork.server.catalog.model.CapabilityDO existing =
                new com.uwork.server.catalog.model.CapabilityDO(
                        "connabcdef12", "connector", "modelscope", "运营命名", "旧摘要", "draft",
                        "modelscope", "mcp/org/demo-mcp", null, null, "1.0.0", null,
                        new java.sql.Timestamp(0L), "icon-old");
        byte[] png = {(byte) 0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A, 3};
        when(capabilities.findCapabilityBySource("modelscope", "mcp/org/demo-mcp"))
                .thenReturn(java.util.Optional.of(existing));
        when(gateway.iconUrl("org/demo-mcp")).thenReturn("https://cdn.example.invalid/new.png");
        when(sourceHttp.getBytes("https://cdn.example.invalid/new.png")).thenReturn(png);
        when(externalIcons.refresh("modelscope", "mcp/org/demo-mcp", "icon-old", png))
                .thenReturn("icon-new");

        Map<String, Object> result = service.importModelScopeMcp(ACTOR, "key-ms-refresh",
                List.of(Map.of("publisher", "org/demo-mcp")), null);

        @SuppressWarnings("unchecked")
        Map<String, Object> row = (Map<String, Object>) items(result).get(0);
        assertThat(row.get("status")).isEqualTo("succeeded");
        assertThat(row.get("result")).isEqualTo("refreshed");
        assertThat(row.get("capability_id")).isEqualTo("connabcdef12");
        verify(capabilities, never()).insertCapability(any());
        verify(admin, never()).uploadBytes(any(), any(), any());
        verify(capabilities, never()).updateCapabilityInfo(any(), any(), any());
        verify(capabilities).updateCapabilitySyncMeta(
                eq("connabcdef12"), eq("icon-new"), isNull(), isNull());
    }

    @Test
    void manualRegistrationCarriesSubmittedIconKey() {
        when(admin.requireOptionalIconKey("icon-manual1")).thenReturn("icon-manual1");

        Map<String, Object> result = service.importManualMcp(ACTOR, "key-manual-icon", Map.of(
                "transport", "stdio", "display_name", "图标MCP", "command", "npx",
                "icon_key", "icon-manual1"));

        String capabilityId = succeeded(result);
        ArgumentCaptor<com.uwork.server.catalog.model.CapabilityDO> inserted =
                ArgumentCaptor.forClass(com.uwork.server.catalog.model.CapabilityDO.class);
        verify(capabilities).insertCapability(inserted.capture());
        assertThat(inserted.getValue().iconKey()).isEqualTo("icon-manual1");
        assertThat(entryOf(capabilityId, "capability.json"))
                .contains("\"icon_key\":\"icon-manual1\"");
    }

    // ---- T3-1：手动注册可选描述（C6/D8） ----

    @Test
    void manualRegistrationStoresSubmittedSummary() {
        Map<String, Object> result = importManual(Map.of(
                "transport", "stdio", "display_name", "摘要MCP", "command", "npx",
                "summary", "  整理政务文稿的检索连接  "));

        String capabilityId = succeeded(result);
        ArgumentCaptor<com.uwork.server.catalog.model.CapabilityDO> inserted =
                ArgumentCaptor.forClass(com.uwork.server.catalog.model.CapabilityDO.class);
        verify(capabilities).insertCapability(inserted.capture());
        assertThat(inserted.getValue().summary()).isEqualTo("整理政务文稿的检索连接");
        // 组包写入作者声明摘要（C3）：与落库值一致
        assertThat(entryOf(capabilityId, "capability.json"))
                .contains("\"summary\":\"整理政务文稿的检索连接\"");
    }

    @Test
    void manualRegistrationWithoutSummaryStoresNull() {
        Map<String, Object> result = importManual(Map.of(
                "transport", "stdio", "display_name", "无摘要MCP", "command", "npx"));

        String capabilityId = succeeded(result);
        ArgumentCaptor<com.uwork.server.catalog.model.CapabilityDO> inserted =
                ArgumentCaptor.forClass(com.uwork.server.catalog.model.CapabilityDO.class);
        verify(capabilities).insertCapability(inserted.capture());
        // D8：留空落 null，不再写硬编码占位摘要
        assertThat(inserted.getValue().summary()).isNull();
        // 摘要为空时清单不写该键（C3）
        assertThat(entryOf(capabilityId, "capability.json")).doesNotContain("\"summary\"");
    }

    @Test
    void manualRegistrationBlankSummaryStoresNull() {
        Map<String, Object> result = importManual(Map.of(
                "transport", "stdio", "display_name", "空白摘要MCP", "command", "npx",
                "summary", "   "));

        succeeded(result);
        ArgumentCaptor<com.uwork.server.catalog.model.CapabilityDO> inserted =
                ArgumentCaptor.forClass(com.uwork.server.catalog.model.CapabilityDO.class);
        verify(capabilities).insertCapability(inserted.capture());
        assertThat(inserted.getValue().summary()).isNull();
    }

    // ---- helpers ----

    @SuppressWarnings("unchecked")
    private Map<String, Object> importManual(Map<String, Object> request) {
        return service.importManualMcp(ACTOR, "key-" + Math.abs(request.hashCode()), request);
    }

    private static List<?> items(Map<String, Object> result) {
        return (List<?>) result.get("items");
    }

    private static String succeeded(Map<String, Object> result) {
        @SuppressWarnings("unchecked")
        Map<String, Object> row = (Map<String, Object>) items(result).get(0);
        assertThat(row.get("status")).as(String.valueOf(row.get("error"))).isEqualTo("succeeded");
        return String.valueOf(row.get("capability_id"));
    }

    /** 从 uploadBytes 捕获的制品 zip 提取指定条目（服务端生成面）。 */
    private String entryOf(String capabilityId, String entryName) {
        ArgumentCaptor<byte[]> captor = ArgumentCaptor.forClass(byte[].class);
        verify(admin).uploadBytes(org.mockito.ArgumentMatchers.eq(capabilityId),
                org.mockito.ArgumentMatchers.eq("1.0.0"), captor.capture());
        return unzipEntry(captor.getValue(), entryName);
    }

    private static String unzipEntry(byte[] archive, String entryName) {
        try (ZipInputStream zip = new ZipInputStream(new ByteArrayInputStream(archive))) {
            ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                if (entryName.equals(entry.getName())) {
                    return new String(zip.readAllBytes(), StandardCharsets.UTF_8);
                }
            }
        } catch (Exception e) {
            throw new IllegalStateException("制品读取失败", e);
        }
        throw new IllegalStateException("包内缺 " + entryName);
    }

    /** 包内零密钥明文：不出现值字段或 Bearer 令牌字面量。 */
    private static void assertNoSecretValue(String manifest) {
        assertThat(manifest).doesNotContain("\"value\"").doesNotContain("Bearer sk-");
    }

    // ---- SEC2：B2-server 前缀与 m1 图标注册入事务 ----

    @Test
    void customHeaderPrefixPreservedInManifest() {
        Map<String, Object> result = importManual(Map.of(
                "transport", "http", "display_name", "前缀MCP",
                "url", "https://mcp.example.com/mcp", "auth_type", "custom-header",
                "credential_keys", List.of(Map.of(
                        "key", "API_TOKEN", "name", "X-Api-Key", "prefix", "Token "))));
        String capabilityId = succeeded(result);
        String manifest = entryOf(capabilityId, "connector.json");
        assertThat(manifest).contains("\"prefix\":\"Token \"");
    }

    @Test
    void crlfPrefixRejected() {
        Map<String, Object> result = importManual(Map.of(
                "transport", "http", "display_name", "坏前缀MCP",
                "url", "https://mcp.example.com/mcp", "auth_type", "custom-header",
                "credential_keys", List.of(Map.of(
                        "key", "API_TOKEN", "name", "X-Api-Key", "prefix", "Bad\r\nInjected: 1"))));
        @SuppressWarnings("unchecked")
        Map<String, Object> row = (Map<String, Object>) items(result).get(0);
        assertThat(row.get("error_code"))
                .isEqualTo(ApiError.CAPABILITY_CONNECTOR_CONFIG_INVALID);
    }

    @Test
    void stdioPrefixCleared() {
        Map<String, Object> result = importManual(Map.of(
                "transport", "stdio", "display_name", "stdio前缀MCP",
                "command", "npx", "env_keys", List.of("API_KEY"),
                "credential_keys", List.of(Map.of(
                        "key", "API_KEY", "name", "API_KEY", "prefix", "Token "))));
        String capabilityId = succeeded(result);
        // stdio 无 header 语义：prefix 置空，不把 header 前缀写进清单
        String manifest = entryOf(capabilityId, "connector.json");
        assertThat(manifest).contains("\"prefix\":\"\"");
        assertThat(manifest).doesNotContain("Token ");
    }

    @Test
    void modelscopeIconRegisteredInsideConnectorTransaction() throws Exception {
        byte[] png = {(byte) 0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A, 1};
        when(gateway.authorityConfig("org/demo-mcp")).thenReturn(
                new ModelScopeMcpGateway.McpAuthorityConfig(
                        "org/demo-mcp", "npx", List.of("-y", "demo"), List.of()));
        when(gateway.iconUrl("org/demo-mcp")).thenReturn("https://cdn.example.invalid/mcp.png");
        when(sourceHttp.getBytes("https://cdn.example.invalid/mcp.png")).thenReturn(png);
        when(externalIcons.registerImported("modelscope", "mcp/org/demo-mcp", png))
                .thenReturn("icon-in-tx-01");

        Map<String, Object> result = service.importModelScopeMcp(ACTOR, "key-ms-tx",
                List.of(Map.of("publisher", "org/demo-mcp")), null);

        succeeded(result);
        // 图标注册在能力建行同一事务内（先 register 后 insert；回滚由事务同步器删文件）
        var order = inOrder(externalIcons, capabilities);
        order.verify(externalIcons).registerImported("modelscope", "mcp/org/demo-mcp", png);
        order.verify(capabilities).insertCapability(any());
    }

    @Test
    void modelscopeIconRegistrationFailureWarnsButSucceeds() {
        byte[] png = {(byte) 0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A, 1};
        when(gateway.authorityConfig("org/demo-mcp")).thenReturn(
                new ModelScopeMcpGateway.McpAuthorityConfig(
                        "org/demo-mcp", "npx", List.of("-y", "demo"), List.of()));
        when(gateway.iconUrl("org/demo-mcp")).thenReturn("https://cdn.example.invalid/mcp.png");
        when(sourceHttp.getBytes("https://cdn.example.invalid/mcp.png")).thenReturn(png);
        when(externalIcons.registerImported("modelscope", "mcp/org/demo-mcp", png))
                .thenThrow(new IllegalArgumentException("bad icon"));

        Map<String, Object> result = service.importModelScopeMcp(ACTOR, "key-ms-badreg",
                List.of(Map.of("publisher", "org/demo-mcp")), null);

        String capabilityId = succeeded(result);
        @SuppressWarnings("unchecked")
        Map<String, Object> row = (Map<String, Object>) items(result).get(0);
        assertThat(String.valueOf(row.get("warning"))).contains("图标登记失败");
        ArgumentCaptor<com.uwork.server.catalog.model.CapabilityDO> inserted =
                ArgumentCaptor.forClass(com.uwork.server.catalog.model.CapabilityDO.class);
        verify(capabilities).insertCapability(inserted.capture());
        assertThat(inserted.getValue().iconKey()).isNull();
        assertThat(entryOf(capabilityId, "capability.json")).doesNotContain("icon_key");
    }
}
