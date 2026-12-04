package com.uwork.server.config;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.context.annotation.Configuration;

/**
 * 阿里云 OSS 制品存储配置（uwork.artifacts.oss.*）。
 * 仅 uwork.artifacts.storage.type=oss 时绑定：local 模式不因缺 OSS 凭证启动失败，
 * oss 模式缺凭证在构造期立即失败，不降级到本地目录。
 */
@Configuration
@ConditionalOnProperty(name = "uwork.artifacts.storage.type", havingValue = "oss")
@ConfigurationProperties(prefix = "uwork.artifacts.oss")
public class ArtifactOssProperties {

    /** 公网 endpoint（如 https://oss-cn-hangzhou.aliyuncs.com）。 */
    private String endpoint;

    /** AccessKey ID（最小权限 RAM 子账号：PutObject/GetObject/DeleteObject/ListObjects）。 */
    private String accessKeyId;

    /** AccessKey Secret。 */
    private String accessKeySecret;

    /** Bucket 名。 */
    private String bucket;

    /** 桶内命名空间前缀（可选；非空时所有键前置）。 */
    private String keyPrefix;

    /** 内网 endpoint（VPC），非空时优先。 */
    private String internalEndpoint;

    public String getEndpoint() { return endpoint; }

    public void setEndpoint(String endpoint) { this.endpoint = endpoint; }

    public String getAccessKeyId() { return accessKeyId; }

    public void setAccessKeyId(String accessKeyId) { this.accessKeyId = accessKeyId; }

    public String getAccessKeySecret() { return accessKeySecret; }

    public void setAccessKeySecret(String accessKeySecret) { this.accessKeySecret = accessKeySecret; }

    public String getBucket() { return bucket; }

    public void setBucket(String bucket) { this.bucket = bucket; }

    public String getKeyPrefix() { return keyPrefix; }

    public void setKeyPrefix(String keyPrefix) { this.keyPrefix = keyPrefix; }

    public String getInternalEndpoint() { return internalEndpoint; }

    public void setInternalEndpoint(String internalEndpoint) { this.internalEndpoint = internalEndpoint; }

    /** 端点选择：内网非空优先，否则公网。 */
    public String resolveEndpoint() {
        return internalEndpoint != null && !internalEndpoint.isBlank() ? internalEndpoint : endpoint;
    }
}