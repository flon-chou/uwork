package com.uwork.server.config;

import java.util.Base64;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.Tokens;

/** 安全基建 bean（JWT HMAC 密钥经配置注入；dev 值仅开发容器用）。 */
@Configuration
public class SecurityBeansConfig {

    @Bean
    public ClockHolder clockHolder() {
        return ClockHolder.system();
    }

    @Bean
    public Tokens tokens(
            @Value("${uwork.security.hmac-secret}") String base64Secret, ClockHolder clockHolder) {
        return new Tokens(Base64.getDecoder().decode(base64Secret), clockHolder);
    }
}
