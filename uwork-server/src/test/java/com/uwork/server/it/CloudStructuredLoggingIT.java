package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.LoggerContext;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.OutputStreamAppender;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.slf4j.MDC;
import org.springframework.boot.logging.logback.StructuredLogEncoder;
import org.springframework.mock.env.MockEnvironment;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 非 dev 结构化日志（LOG-d/§12.6）：Boot 内置 ECS 每行一条可解析 JSON，含时间、级别、logger、message、
 * service.name、MDC trace_id 与 ecs.version。使用独立 LoggerContext 而非共享 Spring 上下文：
 * Boot 日志系统每 JVM 只初始化一次，格式测试不得依赖测试类执行顺序。
 */
@Tag("it")
class CloudStructuredLoggingIT {

    private static final ObjectMapper JSON = new ObjectMapper();

    @Test
    void 非dev结构化配置产出一行可解析ECS_Json() throws Exception {
        MockEnvironment environment = new MockEnvironment();
        environment.setProperty("logging.structured.format.console", "ecs");
        environment.setProperty("logging.structured.ecs.service.name", "uwork-server");

        LoggerContext context = new LoggerContext();
        context.setMDCAdapter(MDC.getMDCAdapter());
        context.putObject(org.springframework.core.env.Environment.class.getName(), environment);
        ByteArrayOutputStream sink = new ByteArrayOutputStream();
        StructuredLogEncoder encoder = new StructuredLogEncoder();
        encoder.setContext(context);
        encoder.setFormat(environment.getProperty("logging.structured.format.console"));
        encoder.start();
        OutputStreamAppender<ILoggingEvent> appender = new OutputStreamAppender<>();
        appender.setContext(context);
        appender.setEncoder(encoder);
        appender.setOutputStream(sink);
        appender.start();
        Logger logger = context.getLogger(CloudStructuredLoggingIT.class);
        logger.setLevel(Level.INFO);
        logger.addAppender(appender);
        try (MDC.MDCCloseable trace = MDC.putCloseable("trace_id", "tra2bcdefghj")) {
            logger.info("cloud.structured.probe");
        } finally {
            appender.stop();
            context.stop();
        }

        String[] lines = sink.toString(StandardCharsets.UTF_8).lines()
                .filter(line -> !line.isBlank())
                .toArray(String[]::new);
        assertThat(lines).hasSize(1);
        JsonNode line = JSON.readTree(lines[0]);
        assertThat(line.path("@timestamp").asText()).isNotBlank();
        assertThat(line.path("log").path("level").asText()).isEqualTo("INFO");
        assertThat(line.path("log").path("logger").asText())
                .isEqualTo(CloudStructuredLoggingIT.class.getName());
        assertThat(line.path("message").asText()).isEqualTo("cloud.structured.probe");
        assertThat(line.path("service").path("name").asText()).isEqualTo("uwork-server");
        assertThat(line.path("trace_id").asText()).isEqualTo("tra2bcdefghj");
        assertThat(line.path("ecs").path("version").asText()).isNotBlank();
    }
}
