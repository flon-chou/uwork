package com.uwork.server.identity.account.dto;

import jakarta.validation.constraints.NotBlank;

/** 邮箱格式校验在服务端归一（去空格、小写）后进行（US-CLI-01 归一口径）。
 * T12：human_verification_token＝受控验证页回传证明（配置关可空）。 */
public record RequestCodeRequest(@NotBlank String email, String human_verification_token) {}
