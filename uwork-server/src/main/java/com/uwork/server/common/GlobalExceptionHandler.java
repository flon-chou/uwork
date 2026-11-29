package com.uwork.server.common;

import java.net.URI;
import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import com.uwork.server.common.ShortId;

@RestControllerAdvice
public class GlobalExceptionHandler {

    @ExceptionHandler(ApiException.class)
    ProblemDetail handleApi(ApiException e) {
        ProblemDetail pd = ProblemDetail.forStatusAndDetail(e.status(), e.getMessage());
        pd.setTitle(e.status().getReasonPhrase());
        pd.setType(URI.create("about:blank"));
        pd.setProperty("code", e.code());
        pd.setProperty("trace_id", ShortId.next());
        e.extraProperties().forEach(pd::setProperty);
        return pd;
    }

    @ExceptionHandler(IllegalArgumentException.class)
    ProblemDetail handleIllegalArgument(IllegalArgumentException e) {
        ProblemDetail pd = ProblemDetail.forStatusAndDetail(
                HttpStatus.BAD_REQUEST, e.getMessage() == null ? "请求参数非法" : e.getMessage());
        pd.setTitle(HttpStatus.BAD_REQUEST.getReasonPhrase());
        pd.setType(URI.create("about:blank"));
        pd.setProperty("trace_id", ShortId.next());
        return pd;
    }

    @ExceptionHandler(IllegalStateException.class)
    ProblemDetail handleIllegalState(IllegalStateException e) {
        ProblemDetail pd = ProblemDetail.forStatusAndDetail(
                HttpStatus.INTERNAL_SERVER_ERROR, e.getMessage());
        pd.setTitle("Internal error");
        pd.setType(URI.create("about:blank"));
        pd.setProperty("code", ApiError.INTERNAL_ERROR);
        pd.setProperty("trace_id", ShortId.next());
        return pd;
    }

    @ExceptionHandler(MethodArgumentNotValidException.class)
    ProblemDetail handleValidation(MethodArgumentNotValidException e) {
        String detail =
                e.getBindingResult().getFieldErrors().stream()
                        .map(f -> f.getField() + ": " + f.getDefaultMessage())
                        .findFirst()
                        .orElse("请求参数校验失败");
        ProblemDetail pd = ProblemDetail.forStatusAndDetail(HttpStatus.BAD_REQUEST, detail);
        pd.setTitle(HttpStatus.BAD_REQUEST.getReasonPhrase());
        pd.setType(URI.create("about:blank"));
        pd.setProperty("trace_id", ShortId.next());
        return pd;
    }
}
