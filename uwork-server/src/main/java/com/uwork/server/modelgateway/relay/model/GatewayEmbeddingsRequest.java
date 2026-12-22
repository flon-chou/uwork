package com.uwork.server.modelgateway.relay.model;

/**
 * 网关统一嵌入出口请求 DTO（§6.5.6、ADR-031）：白名单 model/input/encoding_format/dimensions；
 * 白名单外字段与 input/encoding_format/dimensions 形状非法由 GatewayCodec.decodeEmbeddings 显式拒绝。
 */
public record GatewayEmbeddingsRequest(
        String model,
        Object input,
        String encoding_format,
        Integer dimensions) {}
