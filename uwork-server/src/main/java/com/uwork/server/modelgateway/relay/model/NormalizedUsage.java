package com.uwork.server.modelgateway.relay.model;

/** 归一后的用量：四维 token 加推理参考值；输入不可识别即 UNKNOWN（不扣用户，软件设计 §5.5.3）。 */
public record NormalizedUsage(
        Long input,
        Long output,
        Long cacheRead,
        Long cacheWrite,
        Long reasoning,
        Precision precision,
        String sourceForm) {

    public enum Precision {
        MEASURED,
        UNKNOWN
    }

    public static NormalizedUsage unknown() {
        return new NormalizedUsage(null, null, null, null, null, Precision.UNKNOWN, "unknown");
    }

    public boolean measured() {
        return precision == Precision.MEASURED;
    }
}
