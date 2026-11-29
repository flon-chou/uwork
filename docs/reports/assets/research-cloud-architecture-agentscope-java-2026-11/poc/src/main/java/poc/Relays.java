package poc;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.agentscope.core.model.GenerateOptions;
import io.agentscope.core.model.transport.HttpRequest;
import io.agentscope.core.model.transport.HttpTransport;
import io.agentscope.core.model.transport.HttpTransportFactory;
import io.agentscope.extensions.model.openai.OpenAIClient;
import io.agentscope.extensions.model.openai.dto.OpenAIRequest;
import io.agentscope.extensions.model.openai.dto.OpenAIResponse;
import io.agentscope.extensions.model.openai.dto.OpenAIMessage;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okio.BufferedSink;

/** 三条路径：基线原样中继、传输层原始流、B 形态（DTO 解析后重编码）。 */
final class Relays {

    static final ObjectMapper MAPPER = new ObjectMapper();
    static final ObjectMapper NON_NULL = new ObjectMapper()
            .setSerializationInclusion(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL);

    /** 用 mixin 屏蔽 DTO 的计算属性 getter，模拟网关为「修掉伪字段」要付出的补丁。 */
    static final ObjectMapper FIXED = fixedMapper();

    abstract static class ResponseMixin {
        @com.fasterxml.jackson.annotation.JsonIgnore
        abstract String getEffectiveErrorMessage();

        @com.fasterxml.jackson.annotation.JsonIgnore
        abstract String getEffectiveErrorCode();

        @com.fasterxml.jackson.annotation.JsonIgnore
        abstract boolean isChunk();

        @com.fasterxml.jackson.annotation.JsonIgnore
        abstract io.agentscope.extensions.model.openai.dto.OpenAIChoice getFirstChoice();
    }

    abstract static class ChoiceMixin {
        @com.fasterxml.jackson.annotation.JsonIgnore
        abstract OpenAIMessage getEffectiveMessage();
    }

    private static ObjectMapper fixedMapper() {
        ObjectMapper mapper = new ObjectMapper()
                .setSerializationInclusion(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL);
        mapper.addMixIn(OpenAIResponse.class, ResponseMixin.class);
        mapper.addMixIn(io.agentscope.extensions.model.openai.dto.OpenAIChoice.class, ChoiceMixin.class);
        return mapper;
    }

    private static final OkHttpClient OK =
            new OkHttpClient.Builder().callTimeout(Duration.ofSeconds(30)).build();
    private static final HttpTransport TRANSPORT = HttpTransportFactory.getDefault();
    private static final OpenAIClient CLIENT = new OpenAIClient();

    private Relays() {}

    /** 现网关做法：字节转发、行原样读回（含注释行与空行）。 */
    static List<String> baselineRaw(String url, String body) throws IOException {
        RequestBody requestBody = new RequestBody() {
            @Override
            public MediaType contentType() {
                return MediaType.parse("application/json");
            }

            @Override
            public void writeTo(BufferedSink sink) throws IOException {
                sink.writeUtf8(body);
            }
        };
        Request request = new Request.Builder().url(url).post(requestBody)
                .header("Authorization", "Bearer poc-key")
                .header("Content-Type", "application/json")
                .header("Accept", "text/event-stream")
                .build();
        List<String> lines = new ArrayList<>();
        try (Response response = OK.newCall(request).execute()) {
            BufferedReader reader = new BufferedReader(
                    new InputStreamReader(response.body().byteStream(), StandardCharsets.UTF_8));
            String line;
            while ((line = reader.readLine()) != null) {
                lines.add(line);
            }
        }
        return lines;
    }

    /** 只用 agentscope 传输层拿原始 data 行，用于把传输成本从转换成本里分离出来。 */
    static List<String> transportRaw(String url, String body) {
        HttpRequest request = HttpRequest.builder().url(url).method("POST")
                .header("Authorization", "Bearer poc-key")
                .header("Content-Type", "application/json")
                .header("Accept", "text/event-stream")
                .body(body)
                .build();
        List<String> data = new ArrayList<>();
        for (String line : TRANSPORT.stream(request).toIterable()) {
            data.add(line);
        }
        return data;
    }

    static List<OpenAIResponse> bDtoStream(String baseUrl, OpenAIRequest request) {
        List<OpenAIResponse> out = new ArrayList<>();
        Iterable<OpenAIResponse> chunks =
                CLIENT.stream("poc-key", baseUrl, request, GenerateOptions.builder().build()).toIterable();
        for (OpenAIResponse chunk : chunks) {
            out.add(chunk);
        }
        return out;
    }

    static OpenAIResponse bDtoCall(String baseUrl, OpenAIRequest request) {
        return CLIENT.call("poc-key", baseUrl, request);
    }

    static String reencode(Object value) throws IOException {
        return NON_NULL.writeValueAsString(value);
    }

    static String reencode(ObjectMapper mapper, Object value) throws IOException {
        return mapper.writeValueAsString(value);
    }
}
