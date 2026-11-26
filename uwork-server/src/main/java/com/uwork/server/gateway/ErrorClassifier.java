package com.uwork.server.gateway;

import org.springframework.stereotype.Component;

/** 上游错误分类（§6.5.2 借鉴：渠道错误码分类决定重试/切换/直传）。 */
@Component
public class ErrorClassifier {

    public enum Class {
        /** 同渠道可重试（网络类、限流与上游临时错误）。 */
        RETRYABLE,
        /** 切换渠道（上游 5xx/限流）。 */
        SWITCHABLE,
        /** 直传用户（4xx 语义错误，重试无意义）。 */
        PASS_THROUGH
    }

    public Class classify(Integer httpStatus, Throwable error) {
        if (httpStatus == null) {
            return error == null ? Class.PASS_THROUGH : Class.RETRYABLE;
        }
        if (httpStatus == 408 || httpStatus == 429 || httpStatus >= 500) {
            return Class.RETRYABLE;
        }
        return Class.PASS_THROUGH;
    }
}
