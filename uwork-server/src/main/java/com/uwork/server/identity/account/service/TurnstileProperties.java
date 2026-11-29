package com.uwork.server.identity.account.service;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/** Turnstile 接入参数（T12；技术配置：私钥 env 注入、siteverify 端点可替身替换）。 */
@Component
public class TurnstileProperties {

    private String secretKey;
    private String siteverifyUrl;

    public TurnstileProperties(
            @Value("${uwork.turnstile.secret-key:}") String secretKey,
            @Value("${uwork.turnstile.siteverify-url:https://challenges.cloudflare.com/turnstile/v0/siteverify}")
                    String siteverifyUrl) {
        this.secretKey = secretKey;
        this.siteverifyUrl = siteverifyUrl;
    }

    public String getSecretKey() {
        return secretKey;
    }

    public void setSecretKey(String secretKey) {
        this.secretKey = secretKey;
    }

    public String getSiteverifyUrl() {
        return siteverifyUrl;
    }

    public void setSiteverifyUrl(String siteverifyUrl) {
        this.siteverifyUrl = siteverifyUrl;
    }
}
