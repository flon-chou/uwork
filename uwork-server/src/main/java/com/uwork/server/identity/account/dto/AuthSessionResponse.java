package com.uwork.server.identity.account.dto;

public record AuthSessionResponse(
        String account_id,
        String display_name,
        String access_token,
        String refresh_token,
        long expires_in) {}
