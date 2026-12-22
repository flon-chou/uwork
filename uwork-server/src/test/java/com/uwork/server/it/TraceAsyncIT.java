package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;

/**
 * 异步上下文保持（LOG-e/§12.3.3）：StreamingResponseBody 经 MVC 异步执行器使用 MdcPropagationConfig 的
 * TaskDecorator，异步体日志行沿用入口 X-UWork-Trace-Id。探针控制器只经 @Import 进入本测试专用上下文。
 */
@Tag("it")
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@Import(TraceAsyncIT.ProbeConfig.class)
@ExtendWith(OutputCaptureExtension.class)
class TraceAsyncIT extends ItBase {

    private static final HttpClient CLIENT = HttpClient.newHttpClient();

    @LocalServerPort int port;

    @Test
    void 流式异步体沿用入口trace_id(CapturedOutput output) throws Exception {
        HttpRequest request = HttpRequest.newBuilder(
                        URI.create("http://127.0.0.1:" + port + "/api/v1/__trace-probe/stream"))
                .header("X-UWork-Trace-Id", "tra2bcdefghj")
                .GET()
                .build();

        HttpResponse<String> response = CLIENT.send(request, HttpResponse.BodyHandlers.ofString());

        assertThat(response.statusCode()).isEqualTo(200);
        assertThat(response.body()).isEqualTo("ok");
        List<String> probeLines = output.getOut().lines()
                .filter(line -> line.contains("trace.async.probe"))
                .toList();
        assertThat(probeLines).isNotEmpty();
        assertThat(probeLines).allMatch(line -> line.contains("trace_id=tra2bcdefghj"));
    }

    @TestConfiguration
    static class ProbeConfig {
        @Bean
        StreamingProbeController streamingProbeController() {
            return new StreamingProbeController();
        }
    }

    @RestController
    static class StreamingProbeController {

        private static final Logger log = LoggerFactory.getLogger(StreamingProbeController.class);

        @GetMapping("/api/v1/__trace-probe/stream")
        StreamingResponseBody stream() {
            return output -> {
                log.info("trace.async.probe");
                output.write("ok".getBytes(StandardCharsets.UTF_8));
            };
        }
    }
}
