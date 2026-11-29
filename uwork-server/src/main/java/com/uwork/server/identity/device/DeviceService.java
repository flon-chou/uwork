package com.uwork.server.identity.device;

import org.springframework.stereotype.Service;

/**
 * 设备域服务门面（包结构整改 T2）：审计与诊断的 ingestion 控制器经此校验设备归属，
 * 不直接依赖仓库（消 audit↔gateway 包级环；分层规则「dao 只被 service 访问」同步满足）。
 */
@Service
public class DeviceService {

    private final DeviceRepository devices;

    public DeviceService(DeviceRepository devices) {
        this.devices = devices;
    }

    /** 要求设备存在、属登录账号且 active；任一不满足抛 IllegalArgumentException（与原内联过滤语义一致）。 */
    public void requireActiveDeviceOwnedBy(String deviceId, String accountId) {
        devices.findById(deviceId)
                .filter(row -> accountId.equals(row.accountId()))
                .filter(row -> "active".equals(row.status()))
                .orElseThrow(() -> new IllegalArgumentException("设备与登录账号不一致"));
    }
}
