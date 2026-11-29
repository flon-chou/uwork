package com.uwork.server.common;

/**
 * 设备端口（包结构整改 T3 倒置）：审计与诊断 ingestion 的设备归属校验只依赖本端口；
 * 实现＝identity 的设备服务（platform→common，platform 不依赖业务上下文，消环）。
 */
public interface DevicePort {

    /** 要求设备存在、属登录账号且 active；任一不满足抛 IllegalArgumentException（审计 ingestion 语义）。 */
    void requireActiveDeviceOwnedBy(String deviceId, String accountId);

    /** 纯判定：设备存在、属登录账号且 active（诊断 ingestion 据此自行抛域异常）。 */
    boolean isActiveOwnedBy(String deviceId, String accountId);
}
