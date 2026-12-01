package com.uwork.server.catalog.service;

import java.util.Set;
import org.springframework.stereotype.Component;

/**
 * 本地能力图标键白名单（§3.17「图标与来源」）：icon_key 只命中本地图标注册表，禁远程 URL。
 * 与控制台 capabilityIconRegistry 同源维护（键集一致；控制台缺资产时按类型回退默认图标）。
 */
@Component
public class CapabilityIconRegistry {

    /** 初始白名单：外部来源品牌键；后续品牌图标随资产入库扩充。 */
    private static final Set<String> ICON_KEYS = Set.of("skillhub", "modelscope");

    public boolean isValid(String iconKey) {
        return iconKey != null && ICON_KEYS.contains(iconKey);
    }

    public Set<String> keys() {
        return Set.copyOf(ICON_KEYS);
    }
}
