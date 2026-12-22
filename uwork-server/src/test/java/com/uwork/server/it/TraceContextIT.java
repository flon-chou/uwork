package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * trace_id 入口同源（§12.3.2/LOG-b）：合法头采信并贯通响应头与错误体；非法/缺失头重新生成且不回显；
 * 4xx/5xx 错误路径的响应头在响应提交前保持可见。探针控制器只经 @Import 进入本测试专用上下文。
 */
@Tag("it")
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@Import(TraceContextIT.ProbeConfig.class)
class TraceContextIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final HttpClient CLIENT = HttpClient.newHttpClient();
    private static final String TRACE_HEADER = "X-UWork-Trace-Id";
    private static final String TRACE_PATTERN = "tr[a-z2-7]{10}";

    @LocalServerPort int port;

    @Test
    void 合法头响应头与错误体同源() throws Exception {
        HttpResponse<String> response = send("/api/v1/no-such-endpoint", "tra2bcdefghj");

        assertThat(response.statusCode()).isEqualTo(404);
        JsonNode problem = JSON.readTree(response.body());
        assertThat(response.headers().firstValue(TRACE_HEADER).orElse(""))
                .isEqualTo("tra2bcdefghj");
        assertThat(problem.path("trace_id").asText()).isEqualTo("tra2bcdefghj");
    }

    @Test
    void 非法头重新生成且不回显() throws Exception {
        HttpResponse<String> invalid = send("/api/v1/no-such-endpoint", "bad");

        assertThat(invalid.statusCode()).isEqualTo(404);
        String invalidHeader = invalid.headers().firstValue(TRACE_HEADER).orElse("");
        assertThat(invalidHeader).matches(TRACE_PATTERN).isNotEqualTo("bad");
        assertThat(JSON.readTree(invalid.body()).path("trace_id").asText())
                .isEqualTo(invalidHeader);

        HttpResponse<String> missing = send("/api/v1/no-such-endpoint", null);
        assertThat(missing.statusCode()).isEqualTo(404);
        String missingHeader = missing.headers().firstValue(TRACE_HEADER).orElse("");
        assertThat(missingHeader).matches(TRACE_PATTERN);
        assertThat(JSON.readTree(missing.body()).path("trace_id").asText())
                .isEqualTo(missingHeader);
    }

    @Test
    void 响应提交前错误路径仍保留响应头() throws Exception {
        HttpResponse<String> notFound = send("/api/v1/no-such-endpoint", null);
        assertThat(notFound.statusCode()).isEqualTo(404);
        assertProblemTrace(notFound);

        HttpResponse<String> serverError = send("/api/v1/__trace-probe/server-error", "tra2bcdefghj");
        assertThat(serverError.statusCode()).isEqualTo(500);
        assertProblemTrace(serverError);
    }

    private static void assertProblemTrace(HttpResponse<String> response) throws Exception {
        String header = response.headers().firstValue(TRACE_HEADER).orElse("");
        assertThat(header).matches(TRACE_PATTERN);
        assertThat(JSON.readTree(response.body()).path("trace_id").asText()).isEqualTo(header);
    }

    private HttpResponse<String> send(String path, String traceHeader) throws Exception {
        HttpRequest.Builder request = HttpRequest.newBuilder(
                        URI.create("http://127.0.0.1:" + port + path))
                .GET();
        if (traceHeader != null) {
            request.header(TRACE_HEADER, traceHeader);
        }
        return CLIENT.send(request.build(), HttpResponse.BodyHandlers.ofString());
    }

    @TestConfiguration
    static class ProbeConfig {
        @Bean
        TraceProbeController traceProbeController() {
            return new TraceProbeController();
        }
    }

    @RestController
    static class TraceProbeController {
        @GetMapping("/api/v1/__trace-probe/server-error")
        void serverError() {
            throw new IllegalStateException("trace-probe-error");
        }
    }
}
