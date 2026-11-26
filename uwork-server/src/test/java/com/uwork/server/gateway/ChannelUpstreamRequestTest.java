package com.uwork.server.gateway;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.uwork.server.api.ApiException;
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
}
