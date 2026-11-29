package com.uwork.server.common;

import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.uwork.server.common.ShortId;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;

class ApiExceptionMappingTest {

    @Test
    void apiExceptionMapsToRfc9457WithCodeAndShortTraceId() {
        GlobalExceptionHandler handler = new GlobalExceptionHandler();
        ApiException e = new ApiException(
                ApiError.AUTH_INVALID_CREDENTIALS, HttpStatus.UNAUTHORIZED, "邮箱或密码错误");
        ProblemDetail pd = handler.handleApi(e);
        assertEquals(401, pd.getStatus());
        assertEquals("邮箱或密码错误", pd.getDetail());
        assertEquals("AUTH_INVALID_CREDENTIALS", pd.getProperties().get("code"));
        assertTrue(
                ShortId.isValid(String.valueOf(pd.getProperties().get("trace_id"))),
                "trace_id 须为 short_id 格式");
    }
}
