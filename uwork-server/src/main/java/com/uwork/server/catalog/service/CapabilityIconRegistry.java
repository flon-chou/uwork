package com.uwork.server.catalog.service;

import com.uwork.server.catalog.dao.CapabilityRepository;
import java.util.LinkedHashSet;
import java.util.Set;
import java.util.regex.Pattern;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

/**
 * 本地能力图标键注册表（§3.17「图标与来源」／V15 动态表）：icon_key 只命中本地图标注册表，
 * 禁远程 URL（命名约束 ^[a-z0-9-]{1,64}$ 先行兜底）。键集＝business_capability_icon 动态行
 * ∪ 品牌键 skillhub/modelscope（沿用；品牌资产未入库时展示端回退类型默认）。
 * 与控制台消费面同源：资产经 GET /api/v1/capability-icons/{key} 读取（三端同源）。
 */
@Component
public class CapabilityIconRegistry {

    /** 品牌键（V15 前后沿用；无资产行亦有效，展示回退类型默认，上传校验不被破坏）。 */
    private static final Set<String> BRAND_KEYS = Set.of("skillhub", "modelscope");

    /** 键命名（V15 登记）：仅小写字母/数字/连字符，禁 URL 与路径字符。 */
    static final Pattern ICON_KEY = Pattern.compile("[a-z0-9-]{1,64}");

    private final CapabilityRepository capabilities;

    /** 单测/无库上下文：仅品牌键（既有 ArtifactScanner/PluginUpload 测试沿用）。 */
    public CapabilityIconRegistry() {
        this(null);
    }

    @Autowired
    public CapabilityIconRegistry(CapabilityRepository capabilities) {
        this.capabilities = capabilities;
    }

    public boolean isValid(String iconKey) {
        if (iconKey == null || !ICON_KEY.matcher(iconKey).matches()) {
            return false;
        }
        return BRAND_KEYS.contains(iconKey)
                || (capabilities != null && capabilities.iconExists(iconKey));
    }

    public Set<String> keys() {
        Set<String> keys = new LinkedHashSet<>(BRAND_KEYS);
        if (capabilities != null) {
            keys.addAll(capabilities.listIconKeys());
        }
        return Set.copyOf(keys);
    }
}