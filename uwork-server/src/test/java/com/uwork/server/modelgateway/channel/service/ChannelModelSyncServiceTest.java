package channel.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.sun.net.httpserver.HttpServer;
import com.uwork.server.common.AuditPort;
import com.uwork.server.modelgateway.adapter.dto.ModelAddRequest;
import com.uwork.server.modelgateway.adapter.model.CatalogEntry;
import com.uwork.server.modelgateway.channel.model.ChannelDO;
import com.uwork.server.modelgateway.channel.model.ChannelRuntimeConfig;
import com.uwork.server.modelgateway.channel.service.ChannelAdminService;
import com.uwork.server.modelgateway.channel.service.ChannelModelSyncService;
import com.uwork.server.modelgateway.relay.manager.SafeDns;
import com.uwork.server.modelgateway.relay.manager.SafeUpstreamHttp;
import com.uwork.server.modelgateway.relay.model.Protocol;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 平台模型 ID 由服务端按「供应商标识/上游模型 ID」生成；幂等身份与「已添加」都只认上游模型 ID。 */
class ChannelModelSyncServiceTest {

    private final ObjectMapper mapper = new ObjectMapper();

    @Test
    void candidateIsMarkedAddedByUpstreamModelIdAndCarriesNoPlatformMapping() throws Exception {
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/v1/models", exchange -> {
            byte[] body = "{\"data\":[{\"id\":\"shared-upstream\"},{\"id\":\"fresh-upstream\"}]}"
                    .getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(200, body.length);
            exchange.getResponseBody().write(body);
            exchange.close();
        });
        server.start();
        try {
            ChannelAdminService admin = mock(ChannelAdminService.class);
            // 改过上游 ID 的条目：平台 ID 保留生成时的名字，仍代表上游 shared-upstream
            ChannelDO channel = channel("[{\"model_id\":\"openai/renamed-from\","
                    + "\"upstream_model_id\":\"shared-upstream\"}]");
            when(admin.find("ch1")).thenReturn(channel);
            when(admin.runtimeConfig(channel)).thenReturn(new ChannelRuntimeConfig(
                    "http://channel.test:" + server.getAddress().getPort() + "/v1",
                    Protocol.OPENAI, 1, 120_000));
            when(admin.decryptKey(channel)).thenReturn("sk-test");
            SafeUpstreamHttp http = new SafeUpstreamHttp(new SafeDns(
                    hostname -> List.of(InetAddress.getByName("127.0.0.1"))));
            ChannelModelSyncService service = new ChannelModelSyncService(
                    admin, mock(AuditPort.class), mapper, http, mock(com.uwork.server.modelgateway.channel.service.ModelSyncSnapshotService.class), new com.uwork.server.modelgateway.adapter.service.ChannelAdapterService(mapper), mock(com.uwork.server.modelgateway.channel.dao.OverlayRepository.class), mock(com.uwork.server.commerce.pricing.dao.PriceModelRepository.class), mock(com.uwork.server.modelgateway.channel.service.UpstreamPriceSyncService.class), 1000);

            JsonNode candidates = mapper.valueToTree(service.syncModels("ch1").candidates());

            assertThat(candidates.get(0).path("upstream_model_id").asText()).isEqualTo("shared-upstream");
            assertThat(candidates.get(0).path("already_added").asBoolean()).isTrue();
            assertThat(candidates.get(1).path("upstream_model_id").asText()).isEqualTo("fresh-upstream");
            assertThat(candidates.get(1).path("already_added").asBoolean()).isFalse();
            assertThat(candidates.get(0).has("model_ids")).isFalse();
        } finally {
            server.stop(0);
        }
    }

    @Test
    void addGeneratesProviderPrefixedModelIdKeepingSlashesAndCapabilities() {
        Fixture fixture = fixture("[]");

        ChannelModelSyncService.BatchResult result = fixture.service().addModels("ch1", List.of(
                new ModelAddRequest("MiniMax/MiniMax-M4", List.of("thinking", "text"))), none());

        assertThat(result.added()).isEqualTo(1);
        assertThat(result.skipped()).isZero();
        assertThat(fixture.savedCatalog()).containsExactly(new CatalogEntry(
                "openai/MiniMax/MiniMax-M4", "MiniMax/MiniMax-M4", List.of("text", "thinking")));
    }

    @Test
    void duplicateUpstreamModelIdIsSkippedEvenAfterTheEntryWasRenamed() {
        Fixture fixture = fixture("[{\"model_id\":\"openai/old-name\","
                + "\"upstream_model_id\":\"renamed\"}]");

        ChannelModelSyncService.BatchResult result = fixture.service()
                .addModels("ch1", List.of(new ModelAddRequest("renamed", null)), none());

        assertThat(result.added()).isZero();
        assertThat(result.skipped()).isEqualTo(1);
        verify(fixture.admin(), never()).replaceModelCatalog(
                org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.anyList());
    }

    @Test
    void upstreamMatchingAnOccupiedPlatformIdIsRejectedInsteadOfReplacingTheEntry() {
        Fixture fixture = fixture("[{\"model_id\":\"openai/old-name\","
                + "\"upstream_model_id\":\"renamed\"}]");

        assertThatThrownBy(() -> fixture.service()
                        .addModels("ch1", List.of(new ModelAddRequest("old-name", null)), none()))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("平台模型 ID 已被渠道内另一模型占用：openai/old-name");
        verify(fixture.admin(), never()).replaceModelCatalog(
                org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.anyList());
    }

    @Test
    void overLongGeneratedModelIdIsRejectedWithoutTruncation() {
        // "openai/" 占 7 字符：96 字符上限内恰好放得下 89 字符的上游 ID，90 字符即超限
        Fixture fitting = fixture("[]");
        fitting.service().addModels("ch1", List.of(new ModelAddRequest("u".repeat(89), null)), none());
        assertThat(fitting.savedCatalog().getFirst().modelId()).hasSize(96);

        Fixture rejected = fixture("[]");
        assertThatThrownBy(() -> rejected.service()
                        .addModels("ch1", List.of(new ModelAddRequest("u".repeat(90), null)), none()))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("平台模型 ID 超过长度上限 96");
        verify(rejected.admin(), never()).replaceModelCatalog(
                org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.anyList());
    }

    @Test
    void blankUpstreamModelIdIsRejectedBeforeTouchingTheCatalog() {
        Fixture fixture = fixture("[]");

        assertThatThrownBy(() -> fixture.service()
                        .addModels("ch1", List.of(new ModelAddRequest("  ", null)), none()))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("upstream_model_id 必须为非空字符串");
        verify(fixture.admin(), never()).replaceModelCatalog(
                org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.anyList());
    }

    @Test
    void invalidBatchIsRejectedBeforeAnyUpstreamRequest() throws Exception {
        ChannelAdminService admin = mock(ChannelAdminService.class);
        ChannelDO channel = channel("[{\"model_id\":\"openai/old-name\",\"upstream_model_id\":\"renamed\"}]");
        when(admin.find("ch1")).thenReturn(channel);
        SafeUpstreamHttp http = mock(SafeUpstreamHttp.class);
        ChannelModelSyncService service = new ChannelModelSyncService(
                admin, mock(AuditPort.class), mapper, http, mock(com.uwork.server.modelgateway.channel.service.ModelSyncSnapshotService.class), new com.uwork.server.modelgateway.adapter.service.ChannelAdapterService(mapper), mock(com.uwork.server.modelgateway.channel.dao.OverlayRepository.class), mock(com.uwork.server.commerce.pricing.dao.PriceModelRepository.class), mock(com.uwork.server.modelgateway.channel.service.UpstreamPriceSyncService.class), 1000);

        java.util.Arrays.<List<ModelAddRequest>>asList(
                java.util.Arrays.asList(new ModelAddRequest("fresh", null), null),
                List.of(new ModelAddRequest("  ", null)),
                List.of(new ModelAddRequest("u".repeat(90), null)),
                List.of(new ModelAddRequest("fresh", List.of("bogus"))),
                List.of(new ModelAddRequest("old-name", null))).forEach(batch ->
                assertThatThrownBy(() -> service.prefetchForAdd("ch1", batch))
                        .isInstanceOf(IllegalArgumentException.class));

        verify(http, never()).send(org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.any());
    }

    @Test
    void candidateCacheReturnsLastSuccessfulSyncAndInvalidatesOnConnectionChange() throws Exception {
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/v1/models", exchange -> {
            byte[] body = "{\"data\":[{\"id\":\"model-a\"}]}".getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(200, body.length);
            exchange.getResponseBody().write(body);
            exchange.close();
        });
        server.start();
        try {
            ChannelAdminService admin = mock(ChannelAdminService.class);
            ChannelDO channel = new ChannelDO("ch1", "fixture", "openai", null, null,
                    new byte[]{1}, "[]", "active", null, null, null, null, null);
            when(admin.find("ch1")).thenReturn(channel);
            when(admin.runtimeConfig(channel)).thenReturn(new ChannelRuntimeConfig(
                    "http://channel.test:" + server.getAddress().getPort() + "/v1",
                    Protocol.OPENAI, 1, 120_000));
            when(admin.decryptKey(channel)).thenReturn("sk-test");
            SafeUpstreamHttp http = new SafeUpstreamHttp(new SafeDns(
                    hostname -> List.of(InetAddress.getByName("127.0.0.1"))));
            ChannelModelSyncService service = new ChannelModelSyncService(
                    admin, mock(AuditPort.class), mapper, http,
                    mock(com.uwork.server.modelgateway.channel.service.ModelSyncSnapshotService.class),
                    new com.uwork.server.modelgateway.adapter.service.ChannelAdapterService(mapper),
                    mock(com.uwork.server.modelgateway.channel.dao.OverlayRepository.class),
                    mock(com.uwork.server.commerce.pricing.dao.PriceModelRepository.class),
                    mock(com.uwork.server.modelgateway.channel.service.UpstreamPriceSyncService.class),
                    1000);

            assertThat(service.cachedCandidates("ch1").synced_at()).isNull();
            service.syncModels("ch1");
            var cached = service.cachedCandidates("ch1");
            assertThat(cached.synced_at()).isNotNull();
            assertThat(cached.candidates()).hasSize(1);

            // 渠道密钥密文变化（连接指纹变化）后缓存失效
            ChannelDO changed = new ChannelDO("ch1", "fixture", "openai", null, null,
                    new byte[]{2}, "[]", "active", null, null, null, null, null);
            when(admin.find("ch1")).thenReturn(changed);
            var stale = service.cachedCandidates("ch1");
            assertThat(stale.synced_at()).isNull();
            assertThat(stale.candidates()).isEmpty();
        } finally {
            server.stop(0);
        }
    }

    private static ChannelModelSyncService.UpstreamFetch none() {
        return ChannelModelSyncService.UpstreamFetch.of(channel("[]"), List.of());
    }

    private Fixture fixture(String catalog) {
        ChannelAdminService admin = mock(ChannelAdminService.class);
        ChannelDO channel = channel(catalog);
        when(admin.findForUpdate("ch1")).thenReturn(channel);
        ChannelModelSyncService service = new ChannelModelSyncService(
                admin, mock(AuditPort.class), mapper, new SafeUpstreamHttp(), mock(com.uwork.server.modelgateway.channel.service.ModelSyncSnapshotService.class), new com.uwork.server.modelgateway.adapter.service.ChannelAdapterService(mapper), mock(com.uwork.server.modelgateway.channel.dao.OverlayRepository.class), mock(com.uwork.server.commerce.pricing.dao.PriceModelRepository.class), mock(com.uwork.server.modelgateway.channel.service.UpstreamPriceSyncService.class), 1000);
        return new Fixture(admin, service);
    }

    private record Fixture(ChannelAdminService admin, ChannelModelSyncService service) {
        @SuppressWarnings("unchecked")
        List<CatalogEntry> savedCatalog() {
            ArgumentCaptor<List<CatalogEntry>> saved = ArgumentCaptor.forClass((Class) List.class);
            verify(admin).replaceModelCatalog(org.mockito.ArgumentMatchers.eq("ch1"), saved.capture());
            return saved.getValue();
        }
    }

    private static ChannelDO channel(String catalog) {
        return new ChannelDO(
                "ch1", "测试渠道", "openai", null, null, new byte[0],
                catalog, "active", null, null, null, null, null);
    }
}
