package com.uwork.server.config;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.junit.jupiter.api.Test;
import org.slf4j.MDC;
import org.springframework.core.task.TaskDecorator;

class MdcPropagationConfigTest {

    @Test
    void 只传播trace_id与job且未知MDC不泄漏() throws Exception {
        TaskDecorator decorator = new MdcPropagationConfig().mdcTaskDecorator();
        MDC.put("trace_id", "tra2bcdefghj");
        MDC.put("job", "ProbeJob");
        MDC.put("secret", "marker-secret");
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            Runnable decorated = decorator.decorate(() -> {
                assertThat(MDC.get("trace_id")).isEqualTo("tra2bcdefghj");
                assertThat(MDC.get("job")).isEqualTo("ProbeJob");
                assertThat(MDC.get("secret")).isNull();
            });
            pool.submit(decorated).get();
        } finally {
            pool.shutdownNow();
            MDC.clear();
        }
    }
}
