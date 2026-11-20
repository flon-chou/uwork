package com.uwork.server.auth.dto;

public record AuthSessionResponse(
        String account_id, String access_token, String refresh_token, long expires_in) {}
