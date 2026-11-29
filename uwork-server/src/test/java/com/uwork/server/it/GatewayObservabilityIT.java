package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;

/**
 * 指标端点在内网边界内可达；本用例只验证端点，不触发真实调用。
 * 说明：Spring Boot 4.1 的 actuator 端点运行在 management 子上下文，MockMvc（主上下文）
 * 不含该映射，故用 RANDOM_PORT＋JDK HttpClient 真实 HTTP 验证（MockMvc 形制 404 实证；
 * TestRestTemplate 需引 spring-boot-restclient 模块，本项目不用 RestTemplate 不引）。
 */
@Tag("it")
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class GatewayObservabilityIT extends ItBase {

    @LocalServerPort int port;

    @Test
    void 指标端点可达() throws Exception {
        HttpResponse<String> response = HttpClient.newHttpClient().send(
                HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/actuator/prometheus")).GET().build(),
                HttpResponse.BodyHandlers.ofString());
        assertThat(response.statusCode()).isEqualTo(200);
        assertThat(response.body()).contains("jvm_");
    }
}
