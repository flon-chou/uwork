package com.uwork.server.gateway.dto;

import com.uwork.server.gateway.ParamMapping;

/** 供应商预设只读视图：仅公开默认连接与参数映射，不含任何凭证。 */
public record ChannelPresetView(
        String provider,
        String label,
        String base_url,
        ParamMapping param_mapping,
        String thinking) {}
