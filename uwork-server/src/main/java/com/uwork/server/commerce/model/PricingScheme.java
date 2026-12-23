package com.uwork.server.commerce.model;

public enum PricingScheme {
    TOKEN_FOUR_DIM,
    INPUT_TOKEN_ONLY;

    public String code() {
        return name().toLowerCase();
    }
}
