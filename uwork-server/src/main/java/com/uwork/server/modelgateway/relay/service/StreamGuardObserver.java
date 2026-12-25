package com.uwork.server.modelgateway.relay.service;

import com.uwork.server.commerce.billing.service.GuardService;
import java.math.BigDecimal;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * 流中守卫观测的异步合流器（§5.5.2-4 流中观测）：中继读循环只登记最新应计（非阻塞），
 * 后台有界守护线程池按固定节奏把本次流的最新应计写入 {@link GuardService}（供并行新调用
 * 准入与工具检查点看到在途消耗），流收尾时同步冲刷欠账，保证调用收尾前观测已落地。
 *
 * <p>中继循环内不做同步数据库写入（对齐 AgentCore 网关的流式出口）：此前每条 data 帧边界
 * 同步调用 {@code guard.observe}（一次调用含多笔事务提交），读循环被数据库事务按块阻塞，
 * token 流被攒成数秒一块的大突发。观测为守卫的尽力路径：落库失败只记 WARN 不中断在途流，
 * 最终结算才是收费真源；相同应计不重复落库（Anthropic 实测帧间隔期同一值不反复提交）。</p>
 */
public final class StreamGuardObserver {

    /** 流中观测落库固定节奏：远小于一次模型调用，足以在并行新调用超支时拦截。 */
    static final long FLUSH_INTERVAL_MS = 200;

    /** 有界调度线程数：多流并发时避免单线程头阻塞（每线程一条 observe 串行落库）。 */
    private static final int SCHEDULER_THREADS = 4;

    private static final Logger LOGGER = LoggerFactory.getLogger(StreamGuardObserver.class);

    private static final AtomicInteger THREAD_SEQ = new AtomicInteger();

    private static final ScheduledExecutorService SCHEDULER =
            Executors.newScheduledThreadPool(SCHEDULER_THREADS, runnable -> {
                Thread thread = new Thread(
                        runnable, "gateway-guard-observer-" + THREAD_SEQ.incrementAndGet());
                thread.setDaemon(true);
                return thread;
            });

    private final GuardService guard;
    private final String replyId;
    private final String requestId;
    private final long flushIntervalMs;
    private final AtomicReference<BigDecimal> pending = new AtomicReference<>();
    private final AtomicBoolean scheduled = new AtomicBoolean(false);
    /** 最近一次成功落库的应计（仅 drain 内读写）：等值观测跳过重复事务。 */
    private BigDecimal lastObserved;

    public StreamGuardObserver(GuardService guard, String replyId, String requestId) {
        this(guard, replyId, requestId, FLUSH_INTERVAL_MS);
    }

    StreamGuardObserver(GuardService guard, String replyId, String requestId, long flushIntervalMs) {
        this.guard = guard;
        this.replyId = replyId;
        this.requestId = requestId;
        this.flushIntervalMs = flushIntervalMs;
    }

    /** 中继循环内登记最新应计（非阻塞）：后台按节奏落库，覆盖滞后的旧值。 */
    public void offer(BigDecimal observedCredits) {
        if (observedCredits == null) {
            return;
        }
        pending.set(observedCredits);
        if (scheduled.compareAndSet(false, true)) {
            try {
                SCHEDULER.schedule(this::flushAsync, flushIntervalMs, TimeUnit.MILLISECONDS);
            } catch (RejectedExecutionException rejected) {
                scheduled.set(false); // 排程被拒（停机等）：留给 flush 同步兜底，不锁死排程标志
            }
        }
    }

    /** 流收尾：同步冲刷尚未落库的最新应计（与在途异步落库串行，保持单调覆盖）。 */
    public void flush() {
        drain();
    }

    private void flushAsync() {
        scheduled.set(false);
        drain();
    }

    private synchronized void drain() {
        BigDecimal value = pending.getAndSet(null);
        if (value == null) {
            return;
        }
        if (lastObserved != null && lastObserved.compareTo(value) == 0) {
            return; // 等值应计已落库：不重复触发守卫事务
        }
        try {
            guard.observe(replyId, requestId, value);
            lastObserved = value;
        } catch (Exception failure) {
            // 观测为守卫尽力路径：失败不中断已获准的在途流，最终结算才是收费真源（§5.5.2-3/4）
            LOGGER.warn(
                    "gateway guard observe failed request_id={} error={}",
                    requestId,
                    failure.getClass().getSimpleName());
        }
    }
}
