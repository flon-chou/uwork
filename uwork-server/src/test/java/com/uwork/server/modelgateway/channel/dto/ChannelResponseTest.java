package channel.dto;

import static org.assertj.core.api.Assertions.assertThat;

import com.uwork.server.modelgateway.channel.dto.ChannelResponse;
import com.uwork.server.modelgateway.channel.model.ChannelDO;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;

class ChannelResponseTest {

    @Test
    void 渠道视图返回供应商图标并保留未知供应商空值() {
        ChannelDO known = new ChannelDO(
                "ch1", "DeepSeek", "deepseek", null, null,
                "cipher".getBytes(StandardCharsets.UTF_8), "[]", "active",
                null, null, null, null, null);
        ChannelDO custom = new ChannelDO(
                "ch2", "私有渠道", "company-private", "https://example.com/v1", "openai",
                "cipher".getBytes(StandardCharsets.UTF_8), "[]", "active",
                null, null, null, null, null);

        assertThat(ChannelResponse.of(known, "DeepSeek", "/model-icons/deepseek.svg", new ObjectMapper())
                .icon_url()).isEqualTo("/model-icons/deepseek.svg");
        assertThat(ChannelResponse.of(custom, "company-private", null, new ObjectMapper())
                .icon_url()).isNull();
    }
}
