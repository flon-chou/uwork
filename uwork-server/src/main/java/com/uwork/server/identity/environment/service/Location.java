package com.uwork.server.identity.environment.service;

/** 所在地三段值（ip2region 区域串的前三段；空段保留为空串，由调用方决定是否采用）。 */
public record Location(String country, String province, String city) {
}
