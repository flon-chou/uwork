package com.uwork.server.identity.environment.service;

import cn.hutool.core.lang.Validator;
import cn.hutool.http.HttpUtil;
import java.util.List;
import java.util.function.Function;
import java.util.function.LongSupplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * 同机回退：探测本机公网出口地址（ADR-043）。
 *
 * <p>仅在调用方为回环地址（客户端与云端同一台机器）时使用——此时两者共用同一公网出口，
 * 用服务端出口地址解析所在地。回显结果须为合法公网 IP 才采用；探测失败返回 null 且不写缓存，
 * 出口地址与错误不写入日志。
 */
public class EgressAddressProbe {

    private static final Logger log = LoggerFactory.getLogger(EgressAddressProbe.class);
    // 先国内直连回显、再国际回显；两者均为纯文本 IP 回显。
    private static final List<String> DEFAULT_ENDPOINTS =
            List.of("https://ip.3322.net", "https://icanhazip.com");
    private static final long CACHE_TTL_MS = 30 * 60 * 1000L;
    private static final int TIMEOUT_MS = 2000;

    private final List<String> endpoints;
    private final long ttlMs;
    private final Function<String, String> httpGet;
    private final LongSupplier clock;
    private String cached;
    private long expiresAt;

    public EgressAddressProbe() {
        this(DEFAULT_ENDPOINTS, CACHE_TTL_MS, url -> HttpUtil.get(url, TIMEOUT_MS),
                System::currentTimeMillis);
    }

    EgressAddressProbe(
            List<String> endpoints,
            long ttlMs,
            Function<String, String> httpGet,
            LongSupplier clock) {
        this.endpoints = endpoints;
        this.ttlMs = ttlMs;
        this.httpGet = httpGet;
        this.clock = clock;
    }

    /** 返回本机公网出口 IP（合法公网地址）；取不到返回 null。 */
    public synchronized String current() {
        long now = clock.getAsLong();
        if (cached != null && now < expiresAt) {
            return cached;
        }
        for (String endpoint : endpoints) {
            String ip = probe(endpoint);
            if (ip != null) {
                cached = ip;
                expiresAt = now + ttlMs;
                return ip;
            }
        }
        return null;
    }

    private String probe(String endpoint) {
        try {
            String body = httpGet.apply(endpoint);
            if (body == null) {
                return null;
            }
            String candidate = body.trim();
            if (!Validator.isIpv4(candidate) && !Validator.isIpv6(candidate)) {
                return null;
            }
            return IpLocationService.isPublic(candidate) ? candidate : null;
        } catch (Exception e) {
            log.debug("出口地址探测失败：{}", e.getClass().getName());
            return null;
        }
    }
}
