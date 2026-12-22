package com.uwork.server.config;

import io.micrometer.context.ContextRegistry;
import io.micrometer.context.integration.Slf4jThreadLocalAccessor;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.task.TaskDecorator;
import org.springframework.core.task.support.ContextPropagatingTaskDecorator;

/**
 * 异步任务上下文传播（§12.3.4）：官方 TaskDecorator 只复制 MDC 的 trace_id 与 job，
 * 不复制未知 MDC 键（不得使用无参 Slf4jThreadLocalAccessor 复制整个 MDC）。
 */
@Configuration
public class MdcPropagationConfig {

    @Bean
    TaskDecorator mdcTaskDecorator() {
        ContextRegistry.getInstance().registerThreadLocalAccessor(
                new Slf4jThreadLocalAccessor("trace_id", "job"));
        return new ContextPropagatingTaskDecorator();
    }
}
