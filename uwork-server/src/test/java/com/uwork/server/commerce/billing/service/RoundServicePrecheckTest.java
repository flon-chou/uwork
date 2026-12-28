package com.uwork.server.commerce.billing.service;

import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.uwork.server.commerce.billing.dto.PrecheckRequest;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import org.junit.jupiter.api.Test;

class RoundServicePrecheckTest {

    private static PrecheckRequest chat(String kind) {
        return new PrecheckRequest("reply-1", "session-1", "space-1", "model-1", kind);
    }

    private static PrecheckRequest auxiliary(String replyId, String sessionId) {
        return new PrecheckRequest(replyId, sessionId, "space-1", "model-1", "auxiliary");
    }

    @Test
    void 合法聊天与辅助轮预检形状通过() {
        RoundService.validatePrecheckRequest(chat(null));
        RoundService.validatePrecheckRequest(chat("chat"));
        RoundService.validatePrecheckRequest(auxiliary("aux_abcdefghijkl", null));
        RoundService.validatePrecheckRequest(auxiliary("aux_abcdefghijkl", "   "));
    }

    @Test
    void 辅助轮非法形状拒绝() {
        assertRejected(auxiliary("reply-not-aux", null));
        assertRejected(auxiliary("aux_ABCDEFGHIJKL", null));
        assertRejected(auxiliary("aux_abcdefghijkl", "session-1"));
        assertRejected(new PrecheckRequest("aux_abcdefghijkl", null, " ", "model-1", "auxiliary"));
    }

    @Test
    void 非法轮类型与聊天必填项拒绝() {
        assertRejected(chat("unknown"));
        assertRejected(new PrecheckRequest("reply-1", " ", "space-1", "model-1", null));
        assertRejected(new PrecheckRequest("reply-1", "session-1", "space-1", "", null));
    }

    private static void assertRejected(PrecheckRequest request) {
        assertThatThrownBy(() -> RoundService.validatePrecheckRequest(request))
                .isInstanceOfAny(ApiException.class, IllegalArgumentException.class)
                .satisfies(error -> {
                    if (error instanceof ApiException apiError) {
                        org.assertj.core.api.Assertions.assertThat(apiError.code())
                                .isEqualTo(ApiError.GATEWAY_PARAM_REJECTED);
                    }
                });
    }
}
