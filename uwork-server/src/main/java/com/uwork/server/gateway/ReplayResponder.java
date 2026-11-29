package com.uwork.server.gateway;

import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import org.springframework.http.HttpStatus;

/** 重放响应契约（软件设计 §6.3.3）：同 request_id 重放一律 409，不再返回 200 标记体。 */
public final class ReplayResponder {

    private ReplayResponder() {}

    public static ApiException replayed(String requestId) {
        return new ApiException(ApiError.BILLING_CALL_REPLAYED, HttpStatus.CONFLICT,
                "该请求已受理，拒绝重放：" + requestId);
    }
}
