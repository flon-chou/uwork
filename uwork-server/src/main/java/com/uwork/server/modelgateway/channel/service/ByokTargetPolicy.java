package com.uwork.server.modelgateway.channel.service;

import com.uwork.server.modelgateway.relay.manager.SafeDns;
import com.uwork.server.modelgateway.relay.model.ChannelUpstreamRequest;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.net.URI;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/** BYOK 目标地址策略：公网部署只放行公网地址，政务网部署经部署配置放开内网。 */
@Component
public class ByokTargetPolicy {

    private final boolean allowPrivate;

    public ByokTargetPolicy(@Value("${uwork.byok.allow-private-network:false}") boolean allowPrivate) {
        this.allowPrivate = allowPrivate;
    }

    public boolean strict() {
        return !allowPrivate;
    }

    public void requireAllowed(String baseUrl) {
        ChannelUpstreamRequest.validateBaseUrl(baseUrl);
        if (allowPrivate) {
            return;
        }
        String host = URI.create(baseUrl).getHost();
        if (host != null && SafeDns.isPrivateLiteral(host)) {
            throw new ApiException(
                    ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST,
                    "自定义模型地址不允许指向内网或本机");
        }
    }
}
