package com.uwork.server.catalog.storage;

/** 制品对象缺失或不可读；服务层映射为 CAPABILITY_ARTIFACT_MISSING。 */
public class ArtifactMissingException extends RuntimeException {

    public ArtifactMissingException(String key) {
        super("制品对象缺失：" + key);
    }

    public ArtifactMissingException(String key, Throwable cause) {
        super("制品对象缺失：" + key, cause);
    }
}