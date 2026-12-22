package com.uwork.server.common;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import org.slf4j.MDC;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * 云端 HTTP 入口 trace_id 边界（§12.3.2/§12.3.3）：只采信合法的 X-UWork-Trace-Id，
 * 缺失或非法重新生成；响应头在提交前写入并与 MDC 同源；不读取 reply_id，不记录入站头原文。
 */
public class TraceIdFilter extends OncePerRequestFilter {

    @Override
    protected void doFilterInternal(
            HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        String inbound = request.getHeader(TraceContext.HEADER);
        String traceId = TraceContext.isValid(inbound) ? inbound : TraceContext.generate();
        // 先写响应头保证异常路径不丢头；未提交时 finally 再写同一值覆盖被重置的响应头
        response.setHeader(TraceContext.HEADER, traceId);
        try (MDC.MDCCloseable ignored = MDC.putCloseable(TraceContext.MDC_TRACE_ID, traceId)) {
            chain.doFilter(request, response);
        } finally {
            if (!response.isCommitted()) {
                response.setHeader(TraceContext.HEADER, traceId);
            }
        }
    }
}
