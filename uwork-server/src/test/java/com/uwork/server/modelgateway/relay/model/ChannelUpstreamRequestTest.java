package relay.model;

import com.uwork.server.modelgateway.channel.service.ByokTargetPolicy;
import com.uwork.server.modelgateway.relay.model.ChannelUpstreamRequest;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.uwork.server.common.ApiException;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class ChannelUpstreamRequestTest {

    @ParameterizedTest
    @ValueSource(strings = {
        "http://169.254.169.254/latest/meta-data",
        "http://100.100.100.200/v1",
        "http://192.0.0.192/v1",
        "http://0.0.0.0/v1",
        "http://[::]/v1",
        "http://[fe80::1]/v1",
        "http://[fec0::1]/v1",
        "http://[::ffff:169.254.169.254]/v1",
        "http://[::127.0.0.1]/v1",
        "http://[fd00:ec2::254]/v1",
        "http://[2002:a9fe:a9fe::]/v1",
        "http://[64:ff9b::a9fe:a9fe]/v1",
        "http://2130706433/v1",
        "http://0x7f000001/v1",
        "http://127.1/v1"
    })
    void blockedMetadataLinkLocalAndAliasLiteralsAreRejected(String baseUrl) {
        assertThatThrownBy(() -> ChannelUpstreamRequest.validateBaseUrl(baseUrl))
                .as(baseUrl)
                .isInstanceOfSatisfying(ApiException.class, failure ->
                        assertThat(failure.code()).isEqualTo("GATEWAY_PARAM_REJECTED"));
    }

    @ParameterizedTest
    @ValueSource(strings = {
        "http://10.0.0.8/v1",
        "http://172.16.0.8/v1",
        "http://192.168.1.8/v1",
        "http://127.0.0.1:8080/v1",
        "http://[::1]:8080/v1",
        "http://[fd00::8]/v1"
    })
    void governmentPrivateAndLocalAddressesRemainAllowed(String baseUrl) {
        assertThatCode(() -> ChannelUpstreamRequest.validateBaseUrl(baseUrl))
                .doesNotThrowAnyException();
    }

    @Test
    void 私网策略默认拒绝内网与本机地址() {
        ByokTargetPolicy policy = new ByokTargetPolicy(false);
        assertThatThrownBy(() -> policy.requireAllowed("http://192.168.1.10/v1"))
                .isInstanceOf(ApiException.class).hasMessageContaining("内网");
        assertThatThrownBy(() -> policy.requireAllowed("http://127.0.0.1:11434/v1"))
                .isInstanceOf(ApiException.class);
        policy.requireAllowed("https://api.example.com/v1");
    }

    @Test
    void 放开内网后同一地址放行() {
        new ByokTargetPolicy(true).requireAllowed("http://192.168.1.10/v1");
    }

    @Test
    void 仅流式对话请求显式身份编码_非流式保留透明解压兜底() {
        byte[] body = "{}".getBytes(java.nio.charset.StandardCharsets.UTF_8);
        assertThat(ChannelUpstreamRequest.chatRequest(
                "https://api.example.com/v1", "sk-fixture", body, true, "openai")
                .header("Accept-Encoding")).isEqualTo("identity");
        assertThat(ChannelUpstreamRequest.chatRequest(
                "https://api.example.com/v1", "sk-fixture", body, true, "anthropic")
                .header("Accept-Encoding")).isEqualTo("identity");
        // 非流式对话/嵌入/重排/预检不设该头：保留 OkHttp 透明 gzip 解压兜底
        assertThat(ChannelUpstreamRequest.chatRequest(
                "https://api.example.com/v1", "sk-fixture", body, false, "openai")
                .header("Accept-Encoding")).isNull();
        assertThat(ChannelUpstreamRequest.embeddingsRequest(
                "https://api.example.com/v1", "sk-fixture", body).header("Accept-Encoding"))
                .isNull();
        assertThat(ChannelUpstreamRequest.rerankRequest(
                "https://api.example.com/v1/reranks", "sk-fixture", body).header("Accept-Encoding"))
                .isNull();
        assertThat(ChannelUpstreamRequest.preflightRequest(
                "https://api.example.com/v1", "sk-fixture", "openai").header("Accept-Encoding"))
                .isNull();
    }
}
