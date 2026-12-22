package com.uwork.server.common;

import java.net.URI;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.ProblemDetail;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.context.request.WebRequest;
import org.springframework.web.servlet.mvc.method.annotation.ResponseEntityExceptionHandler;

/**
 * 全局错误映射：业务异常经自有处理器，路由层标准 MVC 异常（缺参数、类型不匹配、请求体不可读、404、405、415 等）
 * 与应用自抛的 ResponseStatusException 经官方 {@link ResponseEntityExceptionHandler} 接管，两条路都落
 * RFC 9457 标准体并盖 trace_id。未接管前这些错误走 sendError，落 Spring Boot 默认错误体（无 detail、无 trace_id，
 * 异常自带的 reason 也不外显）。
 */
@RestControllerAdvice
public class GlobalExceptionHandler extends ResponseEntityExceptionHandler {

    private static final Logger log = LoggerFactory.getLogger(GlobalExceptionHandler.class);

    @ExceptionHandler(ApiException.class)
    ProblemDetail handleApi(ApiException e) {
        ProblemDetail pd = ProblemDetail.forStatusAndDetail(e.status(), e.getMessage());
        pd.setTitle(e.status().getReasonPhrase());
        pd.setType(URI.create("about:blank"));
        pd.setProperty("code", e.code());
        pd.setProperty("trace_id", TraceContext.current());
        e.extraProperties().forEach(pd::setProperty);
        if (e.status().is5xxServerError()) {
            logServerError(e.status(), e.code(), e);
        }
        return pd;
    }

    @ExceptionHandler(IllegalArgumentException.class)
    ProblemDetail handleIllegalArgument(IllegalArgumentException e) {
        return problem(
                HttpStatus.BAD_REQUEST, e.getMessage() == null ? "请求参数非法" : e.getMessage());
    }

    @ExceptionHandler(IllegalStateException.class)
    ProblemDetail handleIllegalState(IllegalStateException e) {
        ProblemDetail pd = ProblemDetail.forStatusAndDetail(
                HttpStatus.INTERNAL_SERVER_ERROR, e.getMessage());
        pd.setTitle("Internal error");
        pd.setType(URI.create("about:blank"));
        pd.setProperty("code", ApiError.INTERNAL_ERROR);
        pd.setProperty("trace_id", TraceContext.current());
        logServerError(HttpStatus.INTERNAL_SERVER_ERROR, ApiError.INTERNAL_ERROR, e);
        return pd;
    }

    // 校验错误保持既有错误体（首条字段错误作 detail）。基类 handleException 已映射该异常，Spring 7 起同一异常
    // 再声明 @ExceptionHandler 会被判为 Ambiguous 并在启动期抛错，只能经官方钩子接管。
    @Override
    protected ResponseEntity<Object> handleMethodArgumentNotValid(
            MethodArgumentNotValidException e, HttpHeaders headers, HttpStatusCode status,
            WebRequest request) {
        String detail = e.getBindingResult().getFieldErrors().stream()
                .map(f -> f.getField() + ": " + f.getDefaultMessage())
                .findFirst()
                .orElse("请求参数校验失败");
        return handleExceptionInternal(e, problem(status, detail), headers, status, request);
    }

    // 只取官方体里的状态与 detail：框架附加属性（methods、resource、errors 等）不进错误体，
    // 保证路由层错误与业务异常的字段形状一致；Allow 等响应头原样保留。
    @Override
    protected ResponseEntity<Object> createResponseEntity(
            Object body, HttpHeaders headers, HttpStatusCode statusCode, WebRequest request) {
        return super.createResponseEntity(
                body instanceof ProblemDetail detail ? problem(statusCode, detail.getDetail()) : body,
                headers, statusCode, request);
    }

    // 5xx 统一安全日志（只记状态/码/异常类/安全栈帧，不记 message 与请求响应正文）
    @Override
    protected ResponseEntity<Object> handleExceptionInternal(
            Exception e, Object body, HttpHeaders headers, HttpStatusCode status, WebRequest request) {
        if (status.is5xxServerError()) {
            logServerError(status, null, e);
        }
        return super.handleExceptionInternal(e, body, headers, status, request);
    }

    private static void logServerError(HttpStatusCode status, String code, Throwable error) {
        log.error(
                "请求处理失败 status={} code={} error={} stack={}",
                status.value(),
                code == null ? "-" : code,
                SafeLog.errorName(error),
                SafeLog.stackFrames(error));
    }

    private static ProblemDetail problem(HttpStatusCode status, String detail) {
        HttpStatus known = HttpStatus.resolve(status.value());
        String title = known != null ? known.getReasonPhrase() : "Error";
        ProblemDetail pd = ProblemDetail.forStatusAndDetail(status, detail != null ? detail : title);
        pd.setTitle(title);
        pd.setType(URI.create("about:blank"));
        pd.setProperty("trace_id", TraceContext.current());
        return pd;
    }
}
