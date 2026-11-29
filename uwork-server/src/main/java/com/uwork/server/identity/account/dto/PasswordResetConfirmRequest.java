package com.uwork.server.identity.account.dto;

import jakarta.validation.constraints.NotBlank;

public record PasswordResetConfirmRequest(
        @NotBlank String token, @NotBlank String new_password) {}
