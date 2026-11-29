package com.uwork.server.common;

import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.http.HttpStatus;

/** 业务异常：携带错误码与 HTTP 状态，经 GlobalExceptionHandler 映射 RFC 9457 体。 */
public class ApiException extends RuntimeException {

    private final String code;
    private final HttpStatus status;
    private final Map<String, Object> extraProperties = new LinkedHashMap<>();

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

    public ApiException withProperty(String name, Object value) {
        extraProperties.put(name, value);
        return this;
    }

    public Map<String, Object> extraProperties() {
        return extraProperties;
    }
}
