package com.uwork.server.common;

import java.util.function.Supplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;

/** 云端日志关联上下文（§12.3.2/§12.3.4）：HTTP 入口与定时任务入口统一读写 trace_id/job。 */
public final class TraceContext {

    public static final String HEADER = "X-UWork-Trace-Id";
    public static final String MDC_TRACE_ID = "trace_id";
    public static final String MDC_JOB = "job";

    private static final Logger log = LoggerFactory.getLogger(TraceContext.class);

    private TraceContext() {}

    public static String generate() {
        return TraceIds.generate();
    }

    public static boolean isValid(String value) {
        return TraceIds.isValid(value);
    }

    /** 只读当前 MDC；缺失时不生成，生成点仅限入口 Filter 与定时任务入口。 */
    public static String current() {
        return MDC.get(MDC_TRACE_ID);
    }

    public static <T> T inJob(String job, Supplier<T> action) {
        String traceId = TraceIds.generate();
        long started = System.nanoTime();
        try (MDC.MDCCloseable trace = MDC.putCloseable(MDC_TRACE_ID, traceId);
                MDC.MDCCloseable jobScope = MDC.putCloseable(MDC_JOB, job)) {
            log.debug("定时任务开始 job={}", job);
            try {
                return action.get();
            } finally {
                log.debug("定时任务结束 job={} duration_ms={}", job,
                        (System.nanoTime() - started) / 1_000_000);
            }
        }
    }

    public static void inJob(String job, Runnable action) {
        inJob(job, () -> {
            action.run();
            return null;
        });
    }
}
