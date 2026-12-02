package com.uwork.server.catalog.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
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
    private final McpImportService service = new McpImportService(
            gateway, capabilities, new CapabilityPackageBuilder(new ObjectMapper()), admin,
            idempotency, categoryService, tx, audit, ClockHolder.system(), jdbc);

    @BeforeEach
    void setUp() {
        // 幂等包装直通（分类/请求校验先于幂等执行，本面不触达幂等库）
        when(idempotency.execute(any(), any(), any(), any(), any(), any(), any()))
                .thenAnswer(invocation -> ((Supplier<?>) invocation.getArgument(4)).get());
    }

    @Test
    void stdioEnvKeysBecomeNameToKeyRefMapNotArray() {
        Map<String, Object> result = importManual(Map.of(
                "transport", "stdio", "display_name", "本地MCP", "command", "npx",
                "args", List.of("-y", "pkg"), "env_keys", List.of("API_KEY")));
        String capabilityId = succeeded(result);
        String manifest = connectorJsonOf(capabilityId);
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
        String manifest = connectorJsonOf(capabilityId);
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
        String manifest = connectorJsonOf(capabilityId);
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
        Map<String, Object> result = service.importModelScopeMcp(ACTOR, "key-ms",
                List.of(Map.of("publisher", "org/demo-mcp", "env_keys", List.of("API_KEY"))),
                null);
        String capabilityId = succeeded(result);
        String manifest = connectorJsonOf(capabilityId);
        assertThat(manifest)
                .contains("\"env_key_refs\":{\"API_KEY\":\"uwork:connector:"
                        + capabilityId + ":API_KEY\"}")
                .contains("\"auth_type\":\"none\"");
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

    /** 从 uploadBytes 捕获的制品 zip 提取 connector.json（服务端生成面）。 */
    private String connectorJsonOf(String capabilityId) {
        ArgumentCaptor<byte[]> captor = ArgumentCaptor.forClass(byte[].class);
        verify(admin).uploadBytes(org.mockito.ArgumentMatchers.eq(capabilityId),
                org.mockito.ArgumentMatchers.eq("1.0.0"), captor.capture());
        try (ZipInputStream zip = new ZipInputStream(
                new ByteArrayInputStream(captor.getValue()))) {
            ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                if ("connector.json".equals(entry.getName())) {
                    return new String(zip.readAllBytes(), StandardCharsets.UTF_8);
                }
            }
        } catch (Exception e) {
            throw new IllegalStateException("制品读取失败", e);
        }
        throw new IllegalStateException("包内缺 connector.json");
    }

    /** 包内零密钥明文：不出现值字段或 Bearer 令牌字面量。 */
    private static void assertNoSecretValue(String manifest) {
        assertThat(manifest).doesNotContain("\"value\"").doesNotContain("Bearer sk-");
    }
}