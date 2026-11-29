package com.uwork.server.identity.account.dto;

import jakarta.validation.constraints.NotBlank;

/** T12：human_verification_token＝受控验证页回传证明（配置关可空）。 */
public record PasswordResetRequest(@NotBlank String email, String human_verification_token) {}
