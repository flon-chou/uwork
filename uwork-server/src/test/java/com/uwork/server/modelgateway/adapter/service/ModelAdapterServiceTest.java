package adapter.service;

import com.uwork.server.modelgateway.adapter.model.ModelAdapterMetadata;
import com.uwork.server.modelgateway.adapter.service.ChannelAdapterService;
import com.uwork.server.modelgateway.adapter.service.ModelAdapterService;
import com.uwork.server.modelgateway.channel.dao.ChannelRepository;
import com.uwork.server.modelgateway.channel.dao.OverlayRepository;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;

import com.uwork.server.commerce.pricing.dao.PriceRepository;
import com.uwork.server.common.ClockHolder;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.core.io.FileSystemResource;
import tools.jackson.databind.ObjectMapper;

/** 模型适配元数据代码资产与启动校验。 */
class ModelAdapterServiceTest {

    private final ObjectMapper mapper = new ObjectMapper();

    @Test
    void knownModelMetadataIsCodeOwned() {
        ModelAdapterService models = service();

        ModelAdapterMetadata metadata = models.metadata("deepseek-chat").orElseThrow();

        assertThat(metadata.supportedLevels()).containsExactly("off", "high", "max");
        assertThat(metadata.contextSize()).isPositive();
        assertThat(metadata.levelMap()).isNotEmpty();
        assertThat(models.metadata("missing-model")).isEmpty();
    }

    @Test
    void metadataLoadsWithoutDisplayLabel(@TempDir Path tempDir) throws Exception {
        Path seeds = tempDir.resolve("seeds-without-label.json");
        Files.writeString(seeds, """
                {"models":[
                  {"model_id":"auto-name","provider":"deepseek","context_size":1000,
                   "supported_levels":["off"],"default_level":"off",
                   "level_map":{"off":{}},"thinking_ineffective_risk":false}
                ]}
                """);

        ModelAdapterMetadata metadata = service(new FileSystemResource(seeds))
                .metadata("auto-name").orElseThrow();

        assertThat(metadata.modelId()).isEqualTo("auto-name");
        assertThat(metadata.provider()).isEqualTo("deepseek");
    }

    @Test
    void emptySeedIsAllowed(@TempDir Path tempDir) throws Exception {
        Path seeds = tempDir.resolve("empty-seeds.json");
        Files.writeString(seeds, "{\"models\":[]}");

        ModelAdapterService models = service(new FileSystemResource(seeds));

        assertThat(models.list()).isEmpty();
        assertThat(models.snapshots()).isEmpty();
    }

    @Test
    void duplicateModelIdFailsStartup(@TempDir Path tempDir) throws Exception {
        Path seeds = tempDir.resolve("seeds.json");
        Files.writeString(seeds, """
                {"models":[
                  {"model_id":"duplicate","provider":"deepseek","context_size":1000,
                   "supported_levels":["off"],"default_level":"off",
                   "level_map":{"off":{}},"thinking_ineffective_risk":false},
                  {"model_id":"duplicate","provider":"deepseek","context_size":2000,
                   "supported_levels":["off"],"default_level":"off",
                   "level_map":{"off":{}},"thinking_ineffective_risk":false}
                ]}
                """);

        assertThatThrownBy(() -> service(new FileSystemResource(seeds)))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("重复");
    }

    @Test
    void unsupportedLevelFailsStartup(@TempDir Path tempDir) throws Exception {
        Path seeds = tempDir.resolve("seeds.json");
        Files.writeString(seeds, """
                {"models":[
                  {"model_id":"bad-level","provider":"deepseek","context_size":1000,
                   "supported_levels":["ultra"],"default_level":"ultra",
                   "level_map":{"ultra":{}},"thinking_ineffective_risk":false}
                ]}
                """);

        assertThatThrownBy(() -> service(new FileSystemResource(seeds)))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("档位");
    }

    @Test
    void metadataFieldMissingFromGatewayEntryFailsStartup(@TempDir Path tempDir) throws Exception {
        Path seeds = tempDir.resolve("unknown-field.json");
        Files.writeString(seeds, """
                {"models":[
                  {"model_id":"bad-field","provider":"deepseek","context_size":1000,
                   "supported_levels":["off"],"default_level":"off",
                   "level_map":{"off":{"unknown_thinking_field":true}},"thinking_ineffective_risk":false}
                ]}
                """);

        assertThatThrownBy(() -> service(new FileSystemResource(seeds)))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("网关入口");
    }

    @Test
    void metadataFieldMissingFromGatewayRequestFieldsFailsStartup(@TempDir Path tempDir) throws Exception {
        // 供应商透传白名单已删（中继链路重设计）：字段面唯一登记＝入口 DTO（GATEWAY_REQUEST_FIELDS）。
        Path seeds = tempDir.resolve("provider-field.json");
        Files.writeString(seeds, """
                {"models":[
                  {"model_id":"bad-provider-field","provider":"deepseek","context_size":1000,
                   "supported_levels":["off"],"default_level":"off",
                   "level_map":{"off":{"top_k":5}},"thinking_ineffective_risk":false}
                ]}
                """);

        assertThatThrownBy(() -> service(new FileSystemResource(seeds)))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("网关入口");
    }

    @Test
    void removedWindowRatioSeedFieldIsIgnored(@TempDir Path tempDir) throws Exception {
        // default_window_ratio 已随 V8 删除：种子携带旧字段不再参与启动校验（软件设计 §9.4）。
        Path seeds = tempDir.resolve("seeds-legacy-ratio.json");
        Files.writeString(seeds, """
                {"models":[
                  {"model_id":"legacy-ratio","provider":"deepseek","context_size":1000,
                   "supported_levels":["off"],"default_level":"off","default_window_ratio":0.91,
                   "level_map":{"off":{}},"thinking_ineffective_risk":false}
                ]}
                """);

        ModelAdapterService models = service(new FileSystemResource(seeds));

        assertThat(models.metadata("legacy-ratio")).isPresent();
        assertThat(models.metadata("legacy-ratio").orElseThrow().contextSize()).isEqualTo(1000);
    }

    private ModelAdapterService service() {
        return new ModelAdapterService(
                mapper, mock(OverlayRepository.class), mock(ChannelRepository.class),
                mock(PriceRepository.class), ClockHolder.system(),
                new ChannelAdapterService(mapper));
    }

    private ModelAdapterService service(org.springframework.core.io.Resource seeds) {
        return new ModelAdapterService(
                seeds, mapper, mock(OverlayRepository.class), mock(ChannelRepository.class),
                mock(PriceRepository.class), ClockHolder.system(),
                new ChannelAdapterService(mapper));
    }
}
