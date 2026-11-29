package com.uwork.server.modelgateway.relay.service;

import org.springframework.stereotype.Component;

/** 失败处置矩阵（软件设计 §6.5.2）：阶段×原因×状态码 → 动作；不含退避与健康度。 */
@Component
public final class FailureClassifier {

    public enum Phase {
        BEFORE_FIRST_BYTE,
        AFTER_FIRST_BYTE
    }

    public enum Cause {
        NETWORK,
        HTTP,
        ENCODE
    }

    public enum Action {
        RETRY_SAME,
        SWITCH,
        FAIL_USER,
        FAIL_PLATFORM_CHANNEL,
        FAIL_PLATFORM_CHANNEL_MODEL,
        FAIL_STREAM
    }

    public Action classify(Phase phase, Cause cause, Integer httpStatus) {
        if (phase == Phase.AFTER_FIRST_BYTE) {
            return Action.FAIL_STREAM;
        }
        if (cause == Cause.ENCODE) {
            return Action.SWITCH;
        }
        if (cause == Cause.NETWORK) {
            return Action.RETRY_SAME;
        }
        int status = httpStatus == null ? 0 : httpStatus;
        if (status == 401 || status == 403) {
            return Action.FAIL_PLATFORM_CHANNEL;
        }
        if (status == 404) {
            return Action.FAIL_PLATFORM_CHANNEL_MODEL;
        }
        if (status == 408 || status == 429 || status >= 500) {
            return Action.RETRY_SAME;
        }
        return Action.FAIL_USER;
    }
}
