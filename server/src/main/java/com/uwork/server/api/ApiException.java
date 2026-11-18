package com.uwork.server.api;

import org.springframework.http.HttpStatus;

/** 业务异常：携带错误码与 HTTP 状态，经 GlobalExceptionHandler 映射 RFC 9457 体。 */
public class ApiException extends RuntimeException {

    private final String code;
    private final HttpStatus status;

    public ApiException(String code, HttpStatus status, String detail) {
        super(detail);
        this.code = code;
        this.status = status;
    }

    public String code() {
        return code;
    }

    public HttpStatus status() {
        return status;
    }
}
