package com.uwork.server.auth;

import cn.hutool.crypto.digest.DigestUtil;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 人机验证（T12；§3.6：Turnstile 官方 Siteverify，不另选服务商）：注册请求码与找回入口由服务端
 * 验证成功/有效期/单次使用/hostname/action——前端回调绝不作为证明；验证通过返回证明摘要
 * （仅摘要绑定到验证码票据防并发重复使用，原始 token 不落库不入日志）。
 * 配置真源＝登录配置 registration.human_verification（off/turnstile，默认关）＋
 * registration.human_verification_hostname（部署标识，启用必填）；私钥经 env 注入不下发前端。
 * 未获准联网/缺部署标识/缺私钥 → HUMAN_VERIFICATION_UNAVAILABLE（拒绝启用，不静默降级）。
 */
@Service
public class HumanVerificationService {

    /** 证明有效期（官方 challenge_ts 距今上限；技术阈值，对齐 §3.6「有效期」语义）。 */
    static final Duration PROOF_MAX_AGE = Duration.ofMinutes(5);

    private final AuthConfigService authConfig;
    private final ObjectMapper mapper;
    private final com.uwork.server.auth.TurnstileProperties properties;
    private final HttpClient http = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(5)).build();

    public HumanVerificationService(
            AuthConfigService authConfig,
            ObjectMapper mapper,
            com.uwork.server.auth.TurnstileProperties properties) {
        this.authConfig = authConfig;
        this.mapper = mapper;
        this.properties = properties;
    }

    /** 配置形态是否启用（registration.human_verification = turnstile）。 */
    public boolean enabled() {
        Object form = registrationConfig().get("human_verification");
        return "turnstile".equals(form);
    }

    /** 部署标识（受控页/siteverify hostname 绑定；启用时必填）。 */
    public String hostname() {
        Object hostname = registrationConfig().get("human_verification_hostname");
        return hostname == null ? "" : String.valueOf(hostname);
    }

    /** 公开配置（受控页注入；仅站点标识与模式，不下发私钥）。 */
    public Map<String, Object> publicConfig() {
        return Map.of(
                "enabled", enabled(),
                "mode", enabled() ? "turnstile" : "off",
                "site_key", siteKey(),
                "hostname", hostname());
    }

    private String siteKey() {
        Object siteKey = registrationConfig().get("human_verification_site_key");
        return siteKey == null ? "" : String.valueOf(siteKey);
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> registrationConfig() {
        Object registration = authConfig.load().body().get("registration");
        return registration instanceof Map<?, ?> map ? (Map<String, Object>) map : Map.of();
    }

    /**
     * 服务端 Siteverify 验证并返回证明摘要：成功/有效期/单次使用/hostname/action 校验；
     * token 原文不落日志。配置关 → 返回 null（无已验证事实，票据摘要 NULL）。
     */
    public String verifyAndDigest(String action, String token, String remoteIp) {
        if (!enabled()) {
            return null;
        }
        if (token == null || token.isBlank()) {
            throw required("缺少人机验证证明");
        }
        String hostname = hostname();
        String secret = properties.getSecretKey();
        if (hostname.isBlank() || secret.isBlank()) {
            // 缺部署标识或缺私钥：拒绝启用，不静默放行也不降级关闭
            throw unavailable();
        }
        JsonNode response;
        try {
            String form = "secret=" + URLEncoder.encode(secret, StandardCharsets.UTF_8)
                    + "&response=" + URLEncoder.encode(token, StandardCharsets.UTF_8)
                    + (remoteIp == null || remoteIp.isBlank() ? ""
                            : "&remoteip=" + URLEncoder.encode(remoteIp, StandardCharsets.UTF_8));
            HttpResponse<String> http = this.http.send(
                    HttpRequest.newBuilder()
                            .uri(URI.create(properties.getSiteverifyUrl()))
                            .timeout(Duration.ofSeconds(10))
                            .header("Content-Type", "application/x-www-form-urlencoded")
                            .POST(HttpRequest.BodyPublishers.ofString(form))
                            .build(),
                    HttpResponse.BodyHandlers.ofString());
            response = mapper.readTree(http.body());
        } catch (Exception e) {
            // 服务不可达＝验证服务不可用（不冒充验证通过）
                throw unavailable();
        }
        if (!response.path("success").asBoolean(false)) {
            for (JsonNode code : response.path("error-codes")) {
                String name = code.asString();
                if (name.contains("secret")) {
                    throw unavailable(); // 服务端私钥配置错误
                }
            }
            throw required("人机验证证明无效或已被使用");
        }
        String returnedHostname = response.path("hostname").asString("");
        if (!hostname.equals(returnedHostname)) {
            throw required("人机验证 hostname 与部署不符：" + returnedHostname);
        }
        String returnedAction = response.path("action").asString("");
        if (!action.equals(returnedAction)) {
            throw required("人机验证 action 与业务不符：" + returnedAction);
        }
        String challengeTs = response.path("challenge_ts").asString("");
        try {
            Instant issuedAt = Instant.parse(challengeTs);
            if (issuedAt.isBefore(Instant.now().minus(PROOF_MAX_AGE).truncatedTo(ChronoUnit.SECONDS))) {
                throw required("人机验证证明已过期");
            }
        } catch (ApiException e) {
            throw e;
        } catch (Exception ignored) {
            // challenge_ts 缺失/不可解析：官方成功响应恒带，缺失按无效处理
            throw required("人机验证证明无效");
        }
        return DigestUtil.sha256Hex(token); // 仅摘要落票据；原文不落库不入日志
    }

    private static ApiException required(String detail) {
        return new ApiException(
                ApiError.HUMAN_VERIFICATION_REQUIRED, org.springframework.http.HttpStatus.BAD_REQUEST, detail);
    }

    private static ApiException unavailable() {
        return new ApiException(
                ApiError.HUMAN_VERIFICATION_UNAVAILABLE,
                org.springframework.http.HttpStatus.SERVICE_UNAVAILABLE,
                "人机验证服务不可用或未就绪（缺部署标识/私钥/网络未获准），拒绝启用");
    }
}
