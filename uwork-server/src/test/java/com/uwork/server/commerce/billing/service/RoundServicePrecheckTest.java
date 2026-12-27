package com.uwork.server.commerce.billing.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.uwork.server.commerce.billing.dto.PrecheckRequest;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import org.junit.jupiter.api.Test;

class RoundServicePrecheckTest {

    private static PrecheckRequest chat(String group) {
        return new PrecheckRequest(
                "reply-1", "session-1", "space-1", "model-1", "chat", group);
    }

    @Test
    void 团队并发组去首尾空白且空串视为无组() {
        assertThat(RoundService.concurrencyGroupOf(chat(" team-1 "), "chat"))
                .isEqualTo("team-1");
        assertThat(RoundService.concurrencyGroupOf(chat("   "), "chat")).isNull();
        assertThat(RoundService.concurrencyGroupOf(chat(null), "chat")).isNull();
    }

    @Test
    void 团队并发组超长与辅助轮携带均拒绝() {
        String tooLong = "x".repeat(65);
        assertThatThrownBy(() -> RoundService.validatePrecheckRequest(chat(tooLong)))
                .isInstanceOf(ApiException.class)
                .extracting(error -> ((ApiException) error).code())
                .isEqualTo(ApiError.GATEWAY_PARAM_REJECTED);
        PrecheckRequest auxiliary = new PrecheckRequest(
                "aux_abcdefghijkl", null, "space-1", "model-1", "auxiliary", "team-1");
        assertThatThrownBy(() -> RoundService.validatePrecheckRequest(auxiliary))
                .isInstanceOf(ApiException.class)
                .extracting(error -> ((ApiException) error).code())
                .isEqualTo(ApiError.GATEWAY_PARAM_REJECTED);
    }

    @Test
    void 合法团队并发组通过预检形状校验() {
        RoundService.validatePrecheckRequest(chat("team-1"));
        RoundService.validatePrecheckRequest(chat(null));
    }
}
