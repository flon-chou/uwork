package com.uwork.server.identity.device.model;

import com.uwork.server.identity.device.dao.DeviceRepository;

/** business_device 行领域模型（包结构整改 T4 提前件：原 DeviceRepository 内嵌 DeviceRow）。 */
public record DeviceDO(
        String id,
        String accountId,
        String fingerprint,
        String name,
        String platform,
        String status) {}
