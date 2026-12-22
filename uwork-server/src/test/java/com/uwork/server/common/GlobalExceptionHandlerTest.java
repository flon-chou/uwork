package com.uwork.server.common;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import java.util.Set;
import java.util.TreeSet;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.ResultMatcher;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 路由层错误（缺参数、类型不匹配、请求体不可读、未知路径、方法不允许、媒体类型不支持）与应用自抛的
 * ResponseStatusException 经官方 ResponseEntityExceptionHandler 落 RFC 9457 标准体，字段形状与业务异常一致；
 * 校验错误体保持既有形状。真实容器下的 Content-Type 与 URI 解码见集成测试，这里只守映射本身。
 */
class GlobalExceptionHandlerTest {

    private static final ObjectMapper JSON = new ObjectMapper();

    /** 只为触发标准 MVC 异常的最小控制器：参数、请求体与校验失败都在到达方法体之前被拒。 */
    @RestController
    static class RoutingProbeController {

        record Payload(@NotBlank String name) {}

        @GetMapping("/probe")
        String probe(@RequestParam("model_id") String modelId, @RequestParam("page") int page) {
            return "ok";
        }

        @PostMapping("/probe")
        String body(@Valid @RequestBody Payload payload) {
            return "ok";
        }

        @GetMapping("/probe/illegal")
        String illegal() {
            throw new IllegalArgumentException("model_id 必须是非空字符串");
        }

        @GetMapping("/probe/conflict")
        String conflict() {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "公告配置版本冲突（他人已更新，请刷新后重试）");
        }
    }

    private final MockMvc mvc = MockMvcBuilders
            .standaloneSetup(new RoutingProbeController())
            .setControllerAdvice(new GlobalExceptionHandler())
            .addFilters(new TraceIdFilter())
            .build();

    @Test
    void missingRequiredParameterReturns400ProblemDetail() throws Exception {
        mvc.perform(get("/probe"))
                .andExpect(status().isBadRequest())
                .andExpect(problemDetail())
                .andExpect(jsonPath("$.status").value(400))
                .andExpect(jsonPath("$.title").value("Bad Request"))
                .andExpect(jsonPath("$.detail").value("Required parameter 'model_id' is not present."))
                .andExpect(jsonPath("$.code").doesNotExist());
    }

    @Test
    void parameterTypeMismatchReturns400ProblemDetail() throws Exception {
        mvc.perform(get("/probe").param("model_id", "deepseek-chat").param("page", "abc"))
                .andExpect(status().isBadRequest())
                .andExpect(problemDetail())
                .andExpect(jsonPath("$.status").value(400))
                .andExpect(jsonPath("$.detail").value("Failed to convert 'page' with value: 'abc'"));
    }

    @Test
    void unreadableRequestBodyReturns400ProblemDetail() throws Exception {
        mvc.perform(post("/probe").contentType(MediaType.APPLICATION_JSON).content("{not json"))
                .andExpect(status().isBadRequest())
                .andExpect(problemDetail())
                .andExpect(jsonPath("$.status").value(400))
                .andExpect(jsonPath("$.detail").value("Failed to read request"));
    }

    @Test
    void unknownPathReturns404ProblemDetail() throws Exception {
        mvc.perform(get("/no-such-endpoint"))
                .andExpect(status().isNotFound())
                .andExpect(problemDetail())
                .andExpect(jsonPath("$.status").value(404))
                .andExpect(jsonPath("$.title").value("Not Found"))
                .andExpect(jsonPath("$.detail").value("No endpoint GET /no-such-endpoint."));
    }

    @Test
    void unsupportedMethodReturns405ProblemDetailAndKeepsAllowHeader() throws Exception {
        mvc.perform(patch("/probe"))
                .andExpect(status().isMethodNotAllowed())
                .andExpect(problemDetail())
                // Allow 的方法顺序由框架内部集合决定，跨运行不稳定，只约束集合本身。
                .andExpect(result -> assertThat(result.getResponse().getHeader("Allow")
                                .split(",\\s*"))
                        .containsExactlyInAnyOrder("GET", "POST"))
                .andExpect(jsonPath("$.status").value(405))
                .andExpect(jsonPath("$.title").value("Method Not Allowed"))
                .andExpect(jsonPath("$.detail").value("Method 'PATCH' is not supported."))
                .andExpect(jsonPath("$.methods").doesNotExist());
    }

    @Test
    void unsupportedMediaTypeReturns415ProblemDetail() throws Exception {
        mvc.perform(post("/probe").contentType(MediaType.TEXT_PLAIN).content("plain"))
                .andExpect(status().isUnsupportedMediaType())
                .andExpect(problemDetail())
                .andExpect(jsonPath("$.status").value(415))
                .andExpect(jsonPath("$.title").value("Unsupported Media Type"));
    }

    @Test
    void validationFailureKeepsExistingBodyWithFirstFieldErrorAsDetail() throws Exception {
        mvc.perform(post("/probe").contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isBadRequest())
                .andExpect(problemDetail())
                .andExpect(jsonPath("$.type").value("about:blank"))
                .andExpect(jsonPath("$.title").value("Bad Request"))
                .andExpect(jsonPath("$.status").value(400))
                .andExpect(jsonPath("$.detail").value("name: must not be blank"))
                .andExpect(jsonPath("$.trace_id").isNotEmpty())
                .andExpect(jsonPath("$.code").doesNotExist())
                .andExpect(jsonPath("$.errors").doesNotExist());
    }

    @Test
    void appThrownResponseStatusExceptionKeepsStatusAndSurfacesReasonAsDetail() throws Exception {
        mvc.perform(get("/probe/conflict"))
                .andExpect(status().isConflict())
                .andExpect(problemDetail())
                .andExpect(jsonPath("$.type").value("about:blank"))
                .andExpect(jsonPath("$.title").value("Conflict"))
                .andExpect(jsonPath("$.status").value(409))
                .andExpect(jsonPath("$.detail").value("公告配置版本冲突（他人已更新，请刷新后重试）"))
                .andExpect(jsonPath("$.trace_id").isNotEmpty())
                .andExpect(jsonPath("$.code").doesNotExist());
    }

    @Test
    void takenOverErrorsShareTheFieldShapeOfBusinessErrors() throws Exception {
        Set<String> business = fieldsOf(mvc.perform(get("/probe/illegal"))
                .andExpect(status().isBadRequest())
                .andExpect(problemDetail()));

        assertThat(business)
                .containsExactlyInAnyOrder("type", "title", "status", "detail", "instance", "trace_id");
        assertThat(fieldsOf(mvc.perform(get("/probe")))).isEqualTo(business);
        assertThat(fieldsOf(mvc.perform(patch("/probe")))).isEqualTo(business);
        assertThat(fieldsOf(mvc.perform(get("/no-such-endpoint")))).isEqualTo(business);
        assertThat(fieldsOf(mvc.perform(post("/probe")
                        .contentType(MediaType.APPLICATION_JSON).content("{}"))))
                .isEqualTo(business);
        assertThat(fieldsOf(mvc.perform(get("/probe/conflict")))).isEqualTo(business);
    }

    /** 路由层错误体必须是 application/problem+json（RFC 9457 媒体类型）。 */
    private static ResultMatcher problemDetail() {
        return content().contentType(MediaType.APPLICATION_PROBLEM_JSON);
    }

    private static Set<String> fieldsOf(ResultActions result) throws Exception {
        JsonNode body = JSON.readTree(result.andReturn().getResponse().getContentAsString());
        Set<String> fields = new TreeSet<>();
        body.propertyNames().forEach(fields::add);
        return fields;
    }
}
