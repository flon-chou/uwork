package com.uwork.server.config;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.Reader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.yaml.snakeyaml.Yaml;

/**
 * 云端日志声明式配置（§12.6/§12.7）：base 级别分档与默认 INFO、dev 人读 pattern 含 trace_id/job 槽位、
 * 非 dev 启用 Boot 内置 ECS 结构化输出。只看主配置文本，不引入第二套日志配置源。
 */
class LoggingConfigurationTest {

    private static final Path APPLICATION_YML = Path.of("src/main/resources/application.yml");

    @Test
    void baseDocumentBindsLevelsAndKeepsDefaultInfo() throws Exception {
        Map<String, Object> base = documents().get(0);

        assertThat(property(base, "logging", "level", "root")).isEqualTo("INFO");
        assertThat(property(base, "logging", "level", "com.uwork")).isEqualTo("${UWORK_LOG_LEVEL:INFO}");
        assertThat(property(base, "logging", "level", "org.springframework.jdbc.core")).isEqualTo("WARN");
        assertThat(property(base, "logging", "level", "org.springframework.jdbc.datasource")).isEqualTo("WARN");
        assertThat(property(base, "logging", "level", "com.zaxxer.hikari")).isEqualTo("WARN");
        assertThat(property(base, "logging", "file", "name")).isEqualTo("logs/uwork-server.log");
        assertThat(property(base, "logging", "logback", "rollingpolicy", "max-file-size"))
                .isEqualTo("5MB");
        assertThat(property(base, "logging", "logback", "rollingpolicy", "max-history"))
                .isEqualTo(7);
        assertThat(property(base, "logging", "logback", "rollingpolicy", "total-size-cap"))
                .isEqualTo("100MB");
        assertThat(property(base, "logging", "logback", "rollingpolicy", "clean-history-on-start"))
                .isEqualTo(true);
        assertThat(String.valueOf(property(base, "logging", "pattern", "file")))
                .contains("%X{trace_id:-}")
                .contains("%X{job:-}");
    }

    @Test
    void devDocumentUsesHumanReadablePatternWithTraceSlots() throws Exception {
        Map<String, Object> dev = documentFor("dev");

        assertThat(property(dev, "spring", "config", "activate", "on-profile")).isEqualTo("dev");
        String pattern = String.valueOf(property(dev, "logging", "pattern", "console"));
        assertThat(pattern).contains("%clr(").contains("%X{trace_id:-}").contains("%X{job:-}");
    }

    @Test
    void nonDevDocumentUsesBootBuiltInEcsFormatter() throws Exception {
        Map<String, Object> nonDev = documentFor("!dev");

        assertThat(property(nonDev, "spring", "config", "activate", "on-profile")).isEqualTo("!dev");
        assertThat(property(nonDev, "logging", "structured", "format", "console")).isEqualTo("ecs");
        assertThat(property(nonDev, "logging", "structured", "format", "file")).isEqualTo("ecs");
        assertThat(property(nonDev, "logging", "structured", "ecs", "service", "name"))
                .isEqualTo("uwork-server");
    }

    private static List<Map<String, Object>> documents() throws Exception {
        List<Map<String, Object>> result = new ArrayList<>();
        try (Reader reader = Files.newBufferedReader(APPLICATION_YML)) {
            for (Object document : new Yaml().loadAll(reader)) {
                if (document instanceof Map<?, ?> map) {
                    @SuppressWarnings("unchecked")
                    Map<String, Object> typed = (Map<String, Object>) map;
                    result.add(typed);
                }
            }
        }
        return result;
    }

    private static Map<String, Object> documentFor(String profile) throws Exception {
        return documents().stream()
                .filter(doc -> profile.equals(propertyOrNull(doc, "spring", "config", "activate", "on-profile")))
                .findFirst()
                .orElseThrow(() -> new AssertionError("缺少 profile 文档：" + profile));
    }

    private static Object property(Map<String, Object> document, String... path) {
        Object value = propertyOrNull(document, path);
        assertThat(value).as("配置项 %s", String.join(".", path)).isNotNull();
        return value;
    }

    private static Object propertyOrNull(Map<String, Object> document, String... path) {
        Object current = document;
        for (String segment : path) {
            if (!(current instanceof Map<?, ?> map)) {
                return null;
            }
            current = map.get(segment);
        }
        return current;
    }
}
