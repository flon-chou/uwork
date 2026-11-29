package com.uwork.server.identity.account.dto;

import jakarta.validation.constraints.NotBlank;

/** 运营改密请求（软件设计 §7.8：`PUT /api/v1/admin/me/password`）。 */
public record AdminPasswordChangeRequest(
        @NotBlank String old_password, @NotBlank String new_password) {}
