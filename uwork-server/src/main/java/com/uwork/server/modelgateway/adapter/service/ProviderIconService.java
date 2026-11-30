package com.uwork.server.modelgateway.adapter.service;

import java.util.Map;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.stereotype.Service;
import org.springframework.web.servlet.support.ServletUriComponentsBuilder;

/** 供应商品牌图标静态资源映射。 */
@Service
public class ProviderIconService {

    private static final Map<String, String> ASSETS = Map.of(
            "dashscope", "dashscope.svg",
            "deepseek", "deepseek.svg",
            "moonshot", "moonshot.svg",
            "zhipu", "zhipu.svg",
            "minimax", "minimax.svg",
            "volcengine", "volcengine.svg",
            "openai", "openai.png",
            "openrouter", "openrouter.svg",
            "anthropic", "anthropic.svg");

    public String asset(String provider) {
        return provider == null ? null : ASSETS.get(provider);
    }

    public String iconUrl(String provider, HttpServletRequest request) {
        String asset = asset(provider);
        if (asset == null || request == null) {
            return null;
        }
        return ServletUriComponentsBuilder.fromRequestUri(request)
                .replacePath("/model-icons")
                .pathSegment(asset)
                .build()
                .toUriString();
    }
}
