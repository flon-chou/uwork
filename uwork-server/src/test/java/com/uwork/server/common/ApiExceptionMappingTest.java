package com.uwork.server.common;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;
import org.slf4j.MDC;
import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;

class ApiExceptionMappingTest {

    @Test
    void apiExceptionMapsToRfc9457WithCodeAndTraceIdFromMdc() {
        MDC.put(TraceContext.MDC_TRACE_ID, "tra2bcdefghj");
        try {
            GlobalExceptionHandler handler = new GlobalExceptionHandler();
            ApiException e = new ApiException(
                    ApiError.AUTH_INVALID_CREDENTIALS, HttpStatus.UNAUTHORIZED, "邮箱或密码错误");
            ProblemDetail pd = handler.handleApi(e);
            assertEquals(401, pd.getStatus());
            assertEquals("邮箱或密码错误", pd.getDetail());
            assertEquals("AUTH_INVALID_CREDENTIALS", pd.getProperties().get("code"));
            assertEquals("tra2bcdefghj", pd.getProperties().get("trace_id"));
            assertTrue(
                    TraceIds.isValid(String.valueOf(pd.getProperties().get("trace_id"))),
                    "trace_id 须为统一形态");
        } finally {
            MDC.clear();
        }
    }
}
