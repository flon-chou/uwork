package com.uwork.server.modelgateway.relay.manager;

import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.net.Inet4Address;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import okhttp3.Dns;
import org.springframework.http.HttpStatus;

/** 渠道 DNS 解析与地址分类：校验后把同一地址列表交给 HTTP 客户端直连，避免二次解析。 */
public final class SafeDns implements Dns {

    private static final Set<String> METADATA_HOSTS = Set.of(
            "metadata.google.internal", "metadata.google", "metadata.azure.com");

    @FunctionalInterface
    public interface Lookup {
        List<InetAddress> resolve(String hostname) throws UnknownHostException;
    }

    private final Lookup lookup;
    private final boolean strict;

    public SafeDns() {
        this(hostname -> Arrays.asList(InetAddress.getAllByName(hostname)), false);
    }

    public SafeDns(Lookup lookup) {
        this(lookup, false);
    }

    public SafeDns(Lookup lookup, boolean strict) {
        this.lookup = lookup;
        this.strict = strict;
    }

    Lookup lookupOf() {
        return lookup;
    }

    @Override
    public List<InetAddress> lookup(String hostname) throws UnknownHostException {
        String normalized = hostname == null ? "" : hostname.toLowerCase(Locale.ROOT);
        if (METADATA_HOSTS.contains(normalized)) {
            throw new UnknownHostException("渠道地址指向云元数据服务");
        }
        List<InetAddress> resolved = lookup.resolve(hostname);
        if (resolved == null || resolved.isEmpty()) {
            throw new UnknownHostException("渠道地址未解析出可用 IP");
        }
        for (InetAddress address : resolved) {
            validateAddress(address, strict);
        }
        return List.copyOf(resolved);
    }

    public static void validateLiteral(String host) {
        String normalized = host == null ? "" : host;
        if (normalized.startsWith("[") && normalized.endsWith("]")) {
            normalized = normalized.substring(1, normalized.length() - 1);
        }
        if (normalized.contains("%")) {
            throw parameterRejected();
        }
        if (!isNumericHost(normalized)) {
            return;
        }
        if (isIpv4Alias(normalized)) {
            throw parameterRejected();
        }
        try {
            validateAddress(InetAddress.getByName(normalized));
        } catch (UnknownHostException e) {
            throw parameterRejected();
        }
    }

    private static void validateAddress(InetAddress address) {
        validateAddress(address, false);
    }

    private static void validateAddress(InetAddress address, boolean strict) {
        if (address instanceof Inet6Address ipv6) {
            validateIpv6(ipv6);
            if (strict && ipv6.isLoopbackAddress()) {
                throw parameterRejected();
            }
            return;
        }
        if (!(address instanceof Inet4Address ipv4)) {
            throw parameterRejected();
        }
        if (strict && (ipv4.isLoopbackAddress() || ipv4.isSiteLocalAddress())) {
            throw parameterRejected();
        }
        byte[] bytes = ipv4.getAddress();
        int first = bytes[0] & 0xff;
        int second = bytes[1] & 0xff;
        if (ipv4.isAnyLocalAddress()
                || ipv4.isMulticastAddress()
                || ipv4.isLinkLocalAddress()
                || first == 0
                || first == 255
                || first == 169 && second == 254
                || first == 100 && second == 100 && (bytes[2] & 0xff) == 100 && (bytes[3] & 0xff) == 200
                || first == 192 && second == 0 && (bytes[2] & 0xff) == 0 && (bytes[3] & 0xff) == 192) {
            throw parameterRejected();
        }
    }

    /** 字面量主机是否为内网或本机；非字面量返回 false，交由严格 DNS 在解析时裁决。 */
    public static boolean isPrivateLiteral(String host) {
        String normalized = host == null ? "" : host;
        if (normalized.startsWith("[") && normalized.endsWith("]")) {
            normalized = normalized.substring(1, normalized.length() - 1);
        }
        if (!isNumericHost(normalized)) {
            return false;
        }
        try {
            InetAddress address = InetAddress.getByName(normalized);
            return address.isLoopbackAddress() || address.isSiteLocalAddress();
        } catch (UnknownHostException e) {
            return true;
        }
    }

    private static void validateIpv6(Inet6Address address) {
        if (address.isAnyLocalAddress()
                || address.isMulticastAddress()
                || address.isLinkLocalAddress()
                || address.isSiteLocalAddress()
                || isIpv4Mapped(address)
                || (address.isIPv4CompatibleAddress() && !address.isLoopbackAddress())) {
            throw parameterRejected();
        }
        byte[] bytes = address.getAddress();
        if ((bytes[0] == 0x20 && (bytes[1] & 0xf0) == 0x00)
                || bytes[0] == 0 && bytes[1] == 0x64 && bytes[2] == (byte) 0xff && bytes[3] == (byte) 0x9b
                || bytes[0] == (byte) 0xfd && bytes[1] == 0
                        && bytes[2] == 0x0e && bytes[3] == (byte) 0xc2) {
            throw parameterRejected();
        }
    }

    private static boolean isIpv4Mapped(Inet6Address address) {
        byte[] bytes = address.getAddress();
        for (int index = 0; index < 10; index++) {
            if (bytes[index] != 0) {
                return false;
            }
        }
        return (bytes[10] & 0xff) == 0xff && (bytes[11] & 0xff) == 0xff;
    }

    private static boolean isNumericHost(String host) {
        return host.contains(":")
                || host.matches("[0-9.]+")
                || host.toLowerCase(Locale.ROOT).startsWith("0x")
                || host.matches("[0-9a-fA-F]+") && host.chars().anyMatch(Character::isDigit);
    }

    private static boolean isIpv4Alias(String host) {
        if (host.contains(":")) {
            return false;
        }
        if (!host.matches("[0-9.]+")) {
            return true;
        }
        String[] parts = host.split("\\.");
        if (parts.length != 4) {
            return true;
        }
        for (String part : parts) {
            if (part.length() > 1 && part.startsWith("0")) {
                return true;
            }
            int value = Integer.parseInt(part);
            if (value < 0 || value > 255) {
                return true;
            }
        }
        return false;
    }

    private static ApiException parameterRejected() {
        return new ApiException(
                ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST,
                "渠道地址命中链路本地、云元数据或 IPv4/IPv6 别名禁段");
    }
}
