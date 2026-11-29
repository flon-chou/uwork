package channel.service;

import com.uwork.server.modelgateway.adapter.model.CatalogEntry;
import com.uwork.server.modelgateway.channel.dao.ChannelRepository;
import com.uwork.server.modelgateway.channel.model.ChannelRuntimeConfig;
import com.uwork.server.modelgateway.channel.service.ChannelAdminService;
import com.uwork.server.modelgateway.channel.service.ChannelModelSyncService;
import com.uwork.server.modelgateway.relay.manager.SafeDns;
import com.uwork.server.modelgateway.relay.manager.SafeUpstreamHttp;
import com.uwork.server.modelgateway.relay.model.Protocol;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.sun.net.httpserver.HttpServer;
import com.uwork.server.platform.audit.OperatorAuditWriter;
import com.uwork.server.modelgateway.channel.dao.ChannelRepository.ChannelRow;
import com.uwork.server.modelgateway.adapter.dto.ModelCandidate;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 同步候选保留平台映射信息，幂等身份只认平台模型 ID。 */
class ChannelModelSyncServiceTest {

    private final ObjectMapper mapper = new ObjectMapper();

    @Test
    void candidateExposesMappingsWithoutDisablingEqualUpstreamId() throws Exception {
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/v1/models", exchange -> {
            byte[] body = "{\"data\":[{\"id\":\"shared-upstream\"}]}".getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(200, body.length);
            exchange.getResponseBody().write(body);
            exchange.close();
        });
        server.start();
        try {
            ChannelAdminService admin = mock(ChannelAdminService.class);
            ChannelRow channel = channel("[{\"model_id\":\"platform-existing\","
                    + "\"upstream_model_id\":\"shared-upstream\"}]");
            when(admin.find("ch1")).thenReturn(channel);
            when(admin.runtimeConfig(channel)).thenReturn(new ChannelRuntimeConfig(
                    "http://channel.test:" + server.getAddress().getPort() + "/v1",
                    Protocol.OPENAI, 1, 120_000));
            when(admin.decryptKey(channel)).thenReturn("sk-test");
            SafeUpstreamHttp http = new SafeUpstreamHttp(new SafeDns(
                    hostname -> List.of(InetAddress.getByName("127.0.0.1"))));
            ChannelModelSyncService service = new ChannelModelSyncService(
                    admin, mock(OperatorAuditWriter.class), mapper, http, 1000);

            List<ModelCandidate> candidates = service.syncModels("ch1").candidates();
            JsonNode candidate = mapper.valueToTree(candidates.getFirst());

            assertThat(candidate.path("already_added").asBoolean()).isFalse();
            assertThat(candidate.path("model_ids").size()).isEqualTo(1);
            assertThat(candidate.path("model_ids").get(0).asText()).isEqualTo("platform-existing");
        } finally {
            server.stop(0);
        }
    }

    @Test
    void batchAddKeepsDifferentPlatformIdsSharingUpstreamId() {
        ChannelAdminService admin = mock(ChannelAdminService.class);
        ChannelRow channel = channel("[]");
        when(admin.findForUpdate("ch1")).thenReturn(channel);
        ChannelModelSyncService service = new ChannelModelSyncService(
                admin, mock(OperatorAuditWriter.class), mapper, new SafeUpstreamHttp(), 1000);

        ChannelModelSyncService.BatchResult result = service.addModels("ch1", List.of(
                new CatalogEntry("platform-a", "shared-upstream"),
                new CatalogEntry("platform-b", "shared-upstream")));

        assertThat(result.added()).isEqualTo(2);
        @SuppressWarnings("unchecked")
        ArgumentCaptor<List<CatalogEntry>> saved =
                ArgumentCaptor.forClass((Class) List.class);
        org.mockito.Mockito.verify(admin).replaceModelCatalog(org.mockito.ArgumentMatchers.eq("ch1"), saved.capture());
        assertThat(saved.getValue()).extracting(CatalogEntry::modelId)
                .containsExactly("platform-a", "platform-b");
    }

    private static ChannelRow channel(String catalog) {
        return new ChannelRow(
                "ch1", "测试渠道", "openai", null, null, new byte[0],
                catalog, "active", null, null, null, null, null);
    }
}
