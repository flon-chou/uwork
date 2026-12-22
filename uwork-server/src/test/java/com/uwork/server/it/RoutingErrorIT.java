package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;

import com.uwork.server.it.support.GatewayProvision;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 路由层错误的标准体（ADR-022：RFC 9457，application/problem+json）：缺参数、类型不匹配、请求体不可读、
 * 未知路径、方法不允许、媒体类型不支持经真实嵌入式容器返回，带 detail 与 trace_id，不引入错误码。
 * 应用自抛的 ResponseStatusException 同由官方基类接管：状态码不变、原因进 detail。
 * 经容器收发才能覆盖 Content-Type 协商与响应头透传，MockMvc 覆盖不到。
 */
@Tag("it")
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@AutoConfigureMockMvc
class RoutingErrorIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final HttpClient CLIENT = HttpClient.newHttpClient();

    @LocalServerPort int port;

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;

    String operatorToken;

    @BeforeEach
    void loginOperator() throws Exception {
        operatorToken = GatewayProvision.bootstrapOperator(mvc, jdbc);
    }

    @Test
    void missingRequiredParameterReturns400ProblemDetail() throws Exception {
        JsonNode problem = assertProblem(
                http("GET", "/api/v1/admin/capabilities/external/skills/search", null, null), 400);

        assertThat(problem.path("detail").asText()).isEqualTo("Required parameter 'source' is not present.");
    }

    @Test
    void parameterTypeMismatchReturns400ProblemDetail() throws Exception {
        JsonNode problem = assertProblem(http("GET", "/api/v1/admin/capabilities?page=abc", null, null), 400);

        assertThat(problem.path("detail").asText()).isEqualTo("Failed to convert 'page' with value: 'abc'");
    }

    @Test
    void unreadableRequestBodyReturns400ProblemDetailWithoutEchoingIt() throws Exception {
        String marker = "request-body-marker-7f3a";

        JsonNode problem = assertProblem(
                http("POST", "/api/v1/admin/channels", "application/json",
                        "{\"" + marker + "\": "), 400);

        assertThat(problem.path("detail").asText()).isEqualTo("Failed to read request");
        assertThat(problem.toString()).doesNotContain(marker);
    }

    @Test
    void unsupportedMediaTypeReturns415ProblemDetail() throws Exception {
        JsonNode problem = assertProblem(
                http("POST", "/api/v1/admin/channels", "text/plain", "plain"), 415);

        // detail 取自实际到达的 Content-Type（文本类型可能带 charset 参数），只约束媒体类型主体。
        assertThat(problem.path("detail").asText()).startsWith("Content-Type 'text/plain");
    }

    @Test
    void unknownPathReturns404ProblemDetail() throws Exception {
        JsonNode admin = assertProblem(http("GET", "/api/v1/admin/no-such-endpoint", null, null), 404);
        JsonNode anonymous = assertProblem(
                send(null, "GET", "/api/v1/no-such-endpoint", null, null), 404);

        assertThat(admin.path("detail").asText()).contains("api/v1/admin/no-such-endpoint");
        assertThat(anonymous.path("detail").asText()).contains("api/v1/no-such-endpoint");
    }

    @Test
    void unsupportedMethodReturns405ProblemDetailWithAllowHeader() throws Exception {
        HttpResponse<String> listed = http("DELETE", "/api/v1/admin/models", null, null);
        assertProblem(listed, 405);
        assertThat(listed.headers().firstValue("Allow").orElse("")).isEqualTo("GET");

        // 新的默认设置端点只接受 PUT：寻址已并入查询参数，路径本身不再因模型 ID 而变化。
        HttpResponse<String> defaults = http("GET", "/api/v1/admin/models/defaults?model_id=x", null, null);
        assertProblem(defaults, 405);
        assertThat(defaults.headers().firstValue("Allow").orElse("")).isEqualTo("PUT");
    }

    @Test
    void appThrownResponseStatusExceptionKeeps409AndSurfacesReason() throws Exception {
        // 价格公告配置的版本冲突是仓内唯一一处应用自抛的 ResponseStatusException：改由官方基类接管后
        // 状态码不变，冲突原因进 detail（此前落 Spring Boot 默认错误体，原因不外显）。
        HttpResponse<String> saved = http("PUT", "/api/v1/admin/pricing-config", "application/json",
                "{\"announce_lead_days\":14}");
        assertThat(saved.statusCode()).isEqualTo(200);
        int currentVersion = JSON.readTree(saved.body()).path("version").asInt();

        HttpResponse<String> stale = http("PUT", "/api/v1/admin/pricing-config", "application/json",
                "{\"announce_lead_days\":21,\"expected_version\":" + (currentVersion - 1) + "}");

        JsonNode problem = assertProblem(stale, 409);
        assertThat(problem.path("detail").asText()).isEqualTo("公告配置版本冲突（他人已更新，请刷新后重试）");
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'admin.pricing-config.updated'",
                Integer.class)).isEqualTo(1);
    }

    /** 被接管的错误体统一形状：application/problem+json、标准字段、trace_id 统一形态且与响应头同源、不带 code。 */
    private static JsonNode assertProblem(HttpResponse<String> response, int status) throws Exception {
        assertThat(response.statusCode()).isEqualTo(status);
        assertThat(response.headers().firstValue("Content-Type").orElse(""))
                .as("Content-Type")
                .startsWith(MediaType.APPLICATION_PROBLEM_JSON_VALUE);
        JsonNode problem = JSON.readTree(response.body());
        assertThat(problem.path("type").asText()).isEqualTo("about:blank");
        assertThat(problem.path("title").asText())
                .isEqualTo(HttpStatus.valueOf(status).getReasonPhrase());
        assertThat(problem.path("status").asInt()).isEqualTo(status);
        assertThat(problem.path("detail").asText()).isNotBlank();
        String traceId = problem.path("trace_id").asText();
        assertThat(traceId).matches("tr[a-z2-7]{10}");
        assertThat(response.headers().firstValue("X-UWork-Trace-Id").orElse(""))
                .as("响应头与错误体 trace_id 同源")
                .isEqualTo(traceId);
        assertThat(problem.has("code")).as("被接管的错误不新增错误码").isFalse();
        return problem;
    }

    private HttpResponse<String> http(String method, String pathAndQuery, String contentType, String body)
            throws Exception {
        return send(operatorToken, method, pathAndQuery, contentType, body);
    }

    /**
     * 经真实嵌入式容器收发。带 operator 令牌的请求才会进入参数解析与请求体读取；
     * 方法与路径匹配发生在拦截器之前，不带令牌同样得到 404/405。
     */
    private HttpResponse<String> send(
            String token, String method, String pathAndQuery, String contentType, String body)
            throws Exception {
        HttpRequest.Builder request = HttpRequest.newBuilder(
                URI.create("http://127.0.0.1:" + port + pathAndQuery));
        if (token != null) {
            request.header("Authorization", ItAccounts.bearer(token));
        }
        if (body == null) {
            request.method(method, HttpRequest.BodyPublishers.noBody());
        } else {
            request.header("Content-Type", contentType)
                    .method(method, HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8));
        }
        return CLIENT.send(request.build(), HttpResponse.BodyHandlers.ofString());
    }
}
