package com.uwork.server.modelgateway.relay.model;

import java.util.List;

/** 网关统一重排出口请求 DTO（§6.5.7）：白名单 model/query/documents/top_n。 */
public record GatewayRerankRequest(
        String model,
        String query,
        List<String> documents,
        Integer top_n) {}
