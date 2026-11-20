package com.uwork.server.catalog.dto;

import jakarta.validation.constraints.NotBlank;

/** 制品目录域请求 DTO（端点登记=§3.17）。 */
public final class CapabilityDtos {

    private CapabilityDtos() {}

    public record CapabilityCreateRequest(
            @NotBlank String kind,
            @NotBlank String publisher,
            @NotBlank String display_name,
            String summary) {}
}
