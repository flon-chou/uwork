package com.uwork.server.identity.account.dto;

import jakarta.validation.constraints.NotBlank;

/** 邮箱格式校验在服务端归一（去空格、小写）后进行（US-CLI-01 归一口径）。 */
public record RegisterRequest(
        @NotBlank String email, @NotBlank String code, @NotBlank String password) {}
