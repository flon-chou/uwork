package com.uwork.server.gateway;

import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import com.uwork.server.gateway.AdmissionService.Admission;
import com.uwork.server.gateway.UpstreamClient.UpstreamResponse;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;

/**
 * 网关出口（POST /api/v1/model-gateway/v1/chat/completions；§6.9 登记，内核 base_url＝
 * <网关>/api/v1/model-gateway/v1）。链路：令牌鉴权→四关联→严格模型→守卫→admitted 先落库→
 * param_mapping→上游发送→SSE 逐帧中继（StreamingResponseBody，P-1）。
 */
@RestController
public class GatewayController {

    private final AdmissionService admission;
    private final GatewayCodec codec;
    private final UpstreamClient upstream;

    public GatewayController(AdmissionService admission, GatewayCodec codec, UpstreamClient upstream) {
        this.admission = admission;
        this.codec = codec;
        this.upstream = upstream;
    }

    @PostMapping(value = "/api/v1/model-gateway/v1/chat/completions")
    public ResponseEntity<StreamingResponseBody> chat(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @RequestHeader(value = "X-UWork-Reply-Id", required = false) String replyId,
            @RequestHeader(value = "X-UWork-Request-Id", required = false) String requestId,
            @RequestBody byte[] rawBody) {
        if (authorization == null || !authorization.startsWith("Bearer ")
                || replyId == null || replyId.isBlank()
                || requestId == null || requestId.isBlank()) {
            throw new ApiException(
                    ApiError.GATEWAY_TOKEN_INVALID,
                    HttpStatus.UNAUTHORIZED,
                    "需要 Bearer 网关令牌与 X-UWork-Reply-Id/X-UWork-Request-Id 头");
        }
        GatewayChatRequest request;
        try {
            request = codec.decode(rawBody);
        } catch (IllegalArgumentException e) {
            throw new ApiException(ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST, e.getMessage());
        }
        String digest = GatewayCodec.digestOf(rawBody);
        Admission adm = admission.admit(
                authorization.substring("Bearer ".length()),
                replyId,
                requestId,
                request.model(),
                digest,
                Boolean.TRUE.equals(request.stream()));

        // request_id 幂等回读：摘要/归属一致不重发上游（§5.5.2-2）
        if (adm.replayed()) {
            StreamingResponseBody body = out -> out.write(replayMarker(requestId));
            return ResponseEntity.ok().contentType(MediaType.APPLICATION_JSON).body(body);
        }

        Map<String, Object> paramMapping;
        try {
            paramMapping = new tools.jackson.databind.ObjectMapper().readValue(
                    adm.channel().paramMappingJson(), Map.class);
        } catch (Exception e) {
            paramMapping = Map.of();
        }
        byte[] upstreamBody;
        try {
            upstreamBody = codec.encodeUpstream(request, paramMapping, adm.upstreamModelId());
        } catch (IllegalArgumentException e) {
            throw new ApiException(ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST, e.getMessage());
        }

        UpstreamResponse response;
        try {
            response = upstream.send(adm.channel().baseUrl(), adm.apiKey(), upstreamBody,
                    Boolean.TRUE.equals(request.stream()));
        } catch (Exception e) {
            // 上游不可达：admitted 已落库（HAZARD-03 留痕先于发送），错误显式透传（Task 9 分类重试）
            throw new ApiException(
                    ApiError.GATEWAY_UPSTREAM_ERROR,
                    HttpStatus.BAD_GATEWAY,
                    "上游不可达：" + e.getClass().getSimpleName());
        }
        if (response.statusCode() < 200 || response.statusCode() >= 300) {
            throw new ApiException(
                            ApiError.GATEWAY_UPSTREAM_ERROR,
                            HttpStatus.BAD_GATEWAY,
                            "上游返回 " + response.statusCode())
                    .withProperty("http_status", response.statusCode());
        }
        boolean stream = Boolean.TRUE.equals(request.stream());
        MediaType contentType = stream
                ? MediaType.TEXT_EVENT_STREAM
                : MediaType.parseMediaType(response.contentType());
        StreamingResponseBody body = out -> relay(response.body(), out);
        return ResponseEntity.ok().contentType(contentType).body(body);
    }

    /** SSE 逐帧中继：上游流逐块写出、逐块 flush（不重编码、不缓整段）。 */
    private void relay(InputStream upstreamBody, OutputStream out) throws java.io.IOException {
        try (upstreamBody) {
            byte[] buffer = new byte[8192];
            int read;
            while ((read = upstreamBody.read(buffer)) >= 0) {
                out.write(buffer, 0, read);
                out.flush();
            }
        }
    }

    private static byte[] replayMarker(String requestId) {
        return ("{\"request_id\":\"" + requestId + "\",\"status\":\"in_flight\",\"replayed\":true}")
                .getBytes(java.nio.charset.StandardCharsets.UTF_8);
    }
}
