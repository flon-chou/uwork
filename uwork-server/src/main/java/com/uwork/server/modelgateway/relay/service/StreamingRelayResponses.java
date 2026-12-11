package com.uwork.server.modelgateway.relay.service;

import jakarta.servlet.http.HttpServletRequest;
import org.springframework.web.context.request.async.WebAsyncUtils;

/**
 * 流式中继响应不套用容器默认异步超时。容器默认（Tomcat 为 30 秒）到期时会把已提交的响应
 * 正常收尾，客户端读到无异常的 EOF，把半截响应当成完整响应；中继的存活只由自身约束：
 * 上游读写超时、体流空闲看守与下游断开。
 */
public final class StreamingRelayResponses {

    /** Servlet 异步超时语义：小于等于 0 表示不超时。 */
    private static final long NO_ASYNC_TIMEOUT = -1L;

    private StreamingRelayResponses() {
    }

    public static void withoutContainerAsyncTimeout(HttpServletRequest request) {
        WebAsyncUtils.getAsyncManager(request).getAsyncWebRequest().setTimeout(NO_ASYNC_TIMEOUT);
    }
}
