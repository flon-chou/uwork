package com.uwork.server.identity.environment.service;

import cn.hutool.core.lang.Validator;
import cn.hutool.core.net.Ipv4Util;
import jakarta.annotation.PreDestroy;
import java.io.InputStream;
import java.net.InetAddress;
import org.lionsoul.ip2region.service.Config;
import org.lionsoul.ip2region.service.Ip2Region;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

/**
 * 所在地粗定位：按调用方 IP 离线解析（§7.8，US-PLT-23）。
 *
 * <p>只解析公网地址——私有、链路本地、ULA 与运营商级 NAT 地址一律判为不可解析，
 * 宁可不注入也不给出错误城市。回环地址（客户端与云端同一台机器）按同机回退处理：
 * 取服务端自身公网出口地址后走同一离线库解析（ADR-043）。资源缺失或初始化失败时整体停用
 * （返回 null）。IP 与解析结果不写任何日志。
 */
@Component
public class IpLocationService {

    private static final Logger log = LoggerFactory.getLogger(IpLocationService.class);
    private static final long CGNAT_BEGIN = Ipv4Util.ipv4ToLong("100.64.0.0");
    private static final long CGNAT_END = Ipv4Util.ipv4ToLong("100.127.255.255");
    private static final long RESERVED_BEGIN = Ipv4Util.ipv4ToLong("240.0.0.0");

    private final Ip2Region region;
    private final EgressAddressProbe egress;

    public IpLocationService() {
        this(new EgressAddressProbe());
    }

    IpLocationService(EgressAddressProbe egress) {
        this.region = open();
        this.egress = egress;
    }

    /** 解析调用方 IP；不可解析一律返回 null。 */
    public Location resolve(String ip) {
        if (region == null) {
            return null;
        }
        String lookup = lookupIp(ip);
        if (lookup == null) {
            return null;
        }
        try {
            return parse(region.search(lookup));
        } catch (Exception e) {
            if (e instanceof InterruptedException) {
                Thread.currentThread().interrupt();
            }
            log.debug("ip2region 查询失败：{}", e.getClass().getName());
            return null;
        }
    }

    /** 公网地址直接解析；回环地址按同机回退取服务端公网出口地址；其余私网地址不解析。 */
    private String lookupIp(String ip) {
        if (isPublic(ip)) {
            return ip;
        }
        return isLoopback(ip) ? egress.current() : null;
    }

    static boolean isLoopback(String ip) {
        if (ip == null || (!Validator.isIpv4(ip) && !Validator.isIpv6(ip))) {
            return false;
        }
        try {
            return InetAddress.getByName(ip).isLoopbackAddress();
        } catch (Exception e) {
            return false;
        }
    }

    @PreDestroy
    void close() {
        if (region == null) {
            return;
        }
        try {
            region.close();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    /** 区域串形如 国家|省份|城市|运营商|国家码；前三段全空视为不可用。 */
    static Location parse(String region) {
        if (region == null || region.isBlank()) {
            return null;
        }
        String[] parts = region.split("\\|", -1);
        if (parts.length < 3) {
            return null;
        }
        String country = parts[0].trim();
        String province = parts[1].trim();
        String city = parts[2].trim();
        if (country.isEmpty() && province.isEmpty() && city.isEmpty()) {
            return null;
        }
        return new Location(country, province, city);
    }

    static boolean isPublic(String ip) {
        if (ip == null) {
            return false;
        }
        try {
            if (Validator.isIpv4(ip)) {
                long value = Ipv4Util.ipv4ToLong(ip);
                if ((value >= CGNAT_BEGIN && value <= CGNAT_END) || value >= RESERVED_BEGIN) {
                    return false;
                }
            } else if (!Validator.isIpv6(ip)) {
                return false;
            }
            InetAddress address = InetAddress.getByName(ip);
            if (address.isAnyLocalAddress()
                    || address.isLoopbackAddress()
                    || address.isLinkLocalAddress()
                    || address.isSiteLocalAddress()
                    || address.isMulticastAddress()) {
                return false;
            }
            byte[] raw = address.getAddress();
            // Java 的 isSiteLocalAddress 只覆盖 fec0::/10，不含 ULA fc00::/7
            return raw.length != 16 || (raw[0] & 0xFE) != 0xFC;
        } catch (Exception e) {
            return false;
        }
    }

    private static Ip2Region open() {
        try (InputStream v4 = IpLocationService.class.getResourceAsStream("/ip2region/ip2region_v4.xdb");
                InputStream v6 = IpLocationService.class.getResourceAsStream("/ip2region/ip2region_v6.xdb")) {
            if (v4 == null || v6 == null) {
                log.warn("ip2region 数据文件缺失，所在地解析停用");
                return null;
            }
            // 类路径数据只能走整库内存缓存（官方约定）；查询无磁盘 IO。
            return Ip2Region.create(
                    Config.custom().setCachePolicy(Config.BufferCache).setXdbInputStream(v4).asV4(),
                    Config.custom().setCachePolicy(Config.BufferCache).setXdbInputStream(v6).asV6());
        } catch (Exception e) {
            log.warn("ip2region 初始化失败，所在地解析停用：{}", e.getClass().getName());
            return null;
        }
    }
}
