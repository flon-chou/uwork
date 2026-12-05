package com.uwork.server.config;

import org.springframework.context.annotation.Configuration;
import org.springframework.core.env.Environment;

/** 制品存储后端选择校验：仅 local/oss，非法值启动即失败并给出明确口径（避免无 bean 的晦涩装配错误）。 */
@Configuration
public class ArtifactStorageTypeGuard {

    public ArtifactStorageTypeGuard(Environment environment) {
        String type = environment.getProperty("uwork.artifacts.storage.type", "local");
        if (!"local".equals(type) && !"oss".equals(type)) {
            throw new IllegalStateException(
                    "uwork.artifacts.storage.type 仅允许 local/oss，当前=" + type);
        }
    }
}