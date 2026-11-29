package com.uwork.server.identity.device.service;

import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.ShortId;
import com.uwork.server.identity.account.dao.AuthSessionRepository;
import com.uwork.server.identity.device.dao.DeviceRepository;
import com.uwork.server.identity.device.model.DeviceDO;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

/**
 * 设备域服务（包结构整改 T2/T3）：设备归属校验（审计与诊断 ingestion 经此，不直用仓库）与
 * 设备注册核心流程（幂等回读、吊销不复活、会话绑定），控制器只做输入校验与装配。
 */
@Service
public class DeviceService implements com.uwork.server.common.DevicePort {

    private final DeviceRepository devices;
    private final AuthSessionRepository sessions;

    public DeviceService(DeviceRepository devices, AuthSessionRepository sessions) {
        this.devices = devices;
        this.sessions = sessions;
    }

    /** 要求设备存在、属登录账号且 active；任一不满足抛 IllegalArgumentException（与原内联过滤语义一致）。 */
    @Override
    public void requireActiveDeviceOwnedBy(String deviceId, String accountId) {
        devices.findById(deviceId)
                .filter(row -> accountId.equals(row.accountId()))
                .filter(row -> "active".equals(row.status()))
                .orElseThrow(() -> new IllegalArgumentException("设备与登录账号不一致"));
    }

    @Override
    public boolean isActiveOwnedBy(String deviceId, String accountId) {
        return devices.findById(deviceId)
                .filter(row -> accountId.equals(row.accountId()))
                .filter(row -> "active".equals(row.status()))
                .isPresent();
    }

    /**
     * 注册设备：同账号同指纹已注册则回读既有行（§7.14 同设备重装场景）；
     * 吊销不复活（T03/§7.14）：revoked 行拒绝回读、拒绝新建（换新密钥重新登记）。
     * 返回设备行与「是否新建」（供控制器组装响应）。
     */
    public DeviceDO registerOrReadback(String accountId, String fingerprint, String name, String platform) {
        DeviceDO existing = devices.findByAccountAndFingerprint(accountId, fingerprint).orElse(null);
        if (existing != null && "revoked".equals(existing.status())) {
            throw new ApiException(
                    ApiError.DEVICE_REVOKED,
                    HttpStatus.CONFLICT,
                    "该设备已被吊销，不能重新登记；请使用新设备密钥");
        }
        return existing != null
                ? existing
                : devices.insert(ShortId.next(), accountId, fingerprint, name, platform);
    }

    /** 登录会话绑定设备（§2.7.1「桌面会话必填」），转发账号域会话仓库。 */
    public void bindSession(String authSessionId, String deviceId) {
        sessions.bindDevice(authSessionId, deviceId);
    }
}
