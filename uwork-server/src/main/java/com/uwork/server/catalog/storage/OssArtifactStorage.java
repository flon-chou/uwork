package com.uwork.server.catalog.storage;

import cn.hutool.core.collection.CollUtil;
import com.aliyun.oss.ClientException;
import com.aliyun.oss.OSS;
import com.aliyun.oss.OSSClientBuilder;
import com.aliyun.oss.OSSException;
import com.aliyun.oss.model.DeleteObjectsRequest;
import com.aliyun.oss.model.ListObjectsV2Request;
import com.aliyun.oss.model.ListObjectsV2Result;
import com.aliyun.oss.model.OSSObject;
import com.aliyun.oss.model.OSSObjectSummary;
import com.aliyun.oss.model.ObjectMetadata;
import com.uwork.server.config.ArtifactOssProperties;
import jakarta.annotation.PreDestroy;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

/** 阿里云 OSS 制品后端（uwork.artifacts.storage.type=oss）。 */
@Component
@ConditionalOnProperty(name = "uwork.artifacts.storage.type", havingValue = "oss")
public class OssArtifactStorage implements ArtifactStorage {

    private static final Logger LOG = LoggerFactory.getLogger(OssArtifactStorage.class);

    /** OSS 批量删除单请求键数硬上限（SDK DeleteObjectsRequest.setKeys 超限即拒）。 */
    private static final int DELETE_BATCH_SIZE = 1000;

    private final ArtifactOssProperties properties;
    private final String namespace;
    private final OSS oss;

    @Autowired
    public OssArtifactStorage(ArtifactOssProperties properties) {
        this(properties, null);
    }

    /** 测试接缝：client 非空时直接使用；生产路径在构造期校验凭证后构建。 */
    OssArtifactStorage(ArtifactOssProperties properties, OSS ossClient) {
        requireConfigured(properties);
        this.properties = properties;
        this.oss = ossClient != null ? ossClient : new OSSClientBuilder().build(
                properties.resolveEndpoint(), properties.getAccessKeyId(), properties.getAccessKeySecret());
        this.namespace = resolveNamespace(properties.getKeyPrefix());
        LOG.info("制品存储就绪（oss）：endpoint={} bucket={} namespace={}",
                properties.resolveEndpoint(), properties.getBucket(), namespace);
    }

    /** 桶内命名空间：去首尾斜杠后复用制品键校验（拒 ..／空段／反斜杠／盘符），非法即启动失败。 */
    private static String resolveNamespace(String keyPrefix) {
        if (keyPrefix == null || keyPrefix.isBlank()) {
            return "";
        }
        String trimmed = keyPrefix.replaceAll("^/+", "").replaceAll("/+$", "");
        return trimmed.isEmpty() ? "" : ArtifactKeys.requireValid(trimmed) + "/";
    }

    /** 凭证完整性启动校验：oss 档激活但配置为空时立即失败，不静默降级到其他后端。 */
    private static void requireConfigured(ArtifactOssProperties properties) {
        List<String> missing = new ArrayList<>();
        if (isBlank(properties.getAccessKeyId())) {
            missing.add("access-key-id (UWORK_ARTIFACTS_OSS_ACCESS_KEY_ID)");
        }
        if (isBlank(properties.getAccessKeySecret())) {
            missing.add("access-key-secret (UWORK_ARTIFACTS_OSS_ACCESS_KEY_SECRET)");
        }
        if (isBlank(properties.getBucket())) {
            missing.add("bucket (UWORK_ARTIFACTS_OSS_BUCKET)");
        }
        if (isBlank(properties.resolveEndpoint())) {
            missing.add("endpoint (UWORK_ARTIFACTS_OSS_ENDPOINT / UWORK_ARTIFACTS_OSS_INTERNAL_ENDPOINT)");
        }
        if (!missing.isEmpty()) {
            throw new IllegalStateException("uwork.artifacts.storage.type=oss 但 OSS 配置缺失: " + missing);
        }
    }

    @PreDestroy
    void shutdown() {
        oss.shutdown();
        LOG.info("制品存储关闭（oss）");
    }

    @Override
    public String put(String key, byte[] content) {
        String objectKey = objectKey(key);
        try {
            ObjectMetadata metadata = new ObjectMetadata();
            metadata.setContentLength(content.length);
            oss.putObject(properties.getBucket(), objectKey, new ByteArrayInputStream(content), metadata);
            return key;
        } catch (OSSException | ClientException e) {
            throw storageFailure(key, e);
        }
    }

    @Override
    public InputStream open(String key) {
        String objectKey = objectKey(key);
        try {
            return oss.getObject(properties.getBucket(), objectKey).getObjectContent();
        } catch (OSSException e) {
            throw translate(key, e);
        } catch (ClientException e) {
            throw storageFailure(key, e);
        }
    }

    @Override
    public byte[] getBytes(String key) {
        try (InputStream in = open(key)) {
            ByteArrayOutputStream buffer = new ByteArrayOutputStream();
            in.transferTo(buffer);
            return buffer.toByteArray();
        } catch (IOException e) {
            // 对象已确认存在，流读取中断属存储故障而非缺失
            throw storageFailure(key, e);
        }
    }

    @Override
    public long size(String key) {
        String objectKey = objectKey(key);
        try {
            return oss.getObjectMetadata(properties.getBucket(), objectKey).getContentLength();
        } catch (OSSException e) {
            throw translate(key, e);
        } catch (ClientException e) {
            throw storageFailure(key, e);
        }
    }

    @Override
    public boolean exists(String key) {
        String objectKey = objectKey(key);
        try {
            return oss.doesObjectExist(properties.getBucket(), objectKey);
        } catch (OSSException | ClientException e) {
            throw storageFailure(key, e);
        }
    }

    @Override
    public void delete(String key) {
        String objectKey = objectKey(key);
        try {
            oss.deleteObject(properties.getBucket(), objectKey);
        } catch (OSSException | ClientException e) {
            throw storageFailure(key, e);
        }
    }

    @Override
    public List<ObjectInfo> list(String prefix) {
        String fullPrefix = objectKey(prefix) + "/";
        try {
            List<ObjectInfo> files = new ArrayList<>();
            String continuation = null;
            do {
                ListObjectsV2Request request = new ListObjectsV2Request(properties.getBucket())
                        .withPrefix(fullPrefix).withMaxKeys(DELETE_BATCH_SIZE);
                if (continuation != null) {
                    request.setContinuationToken(continuation);
                }
                ListObjectsV2Result result = oss.listObjectsV2(request);
                for (OSSObjectSummary summary : result.getObjectSummaries()) {
                    if (summary.getKey().endsWith("/")) {
                        continue;
                    }
                    files.add(new ObjectInfo(summary.getKey().substring(fullPrefix.length()), summary.getSize()));
                }
                continuation = result.isTruncated() ? result.getNextContinuationToken() : null;
            } while (continuation != null);
            return files.stream().sorted(Comparator.comparing(ObjectInfo::path)).toList();
        } catch (OSSException | ClientException e) {
            throw storageFailure(prefix, e);
        }
    }

    @Override
    public void deleteByPrefix(String prefix) {
        String fullPrefix = objectKey(prefix) + "/";
        try {
            List<String> keys = new ArrayList<>();
            String continuation = null;
            do {
                ListObjectsV2Request request = new ListObjectsV2Request(properties.getBucket())
                        .withPrefix(fullPrefix).withMaxKeys(DELETE_BATCH_SIZE);
                if (continuation != null) {
                    request.setContinuationToken(continuation);
                }
                ListObjectsV2Result result = oss.listObjectsV2(request);
                result.getObjectSummaries().forEach(summary -> keys.add(summary.getKey()));
                continuation = result.isTruncated() ? result.getNextContinuationToken() : null;
            } while (continuation != null);
            // 分批删除：单请求超过 SDK 1000 键上限会被客户端拒绝
            for (List<String> batch : CollUtil.split(keys, DELETE_BATCH_SIZE)) {
                if (!batch.isEmpty()) {
                    oss.deleteObjects(new DeleteObjectsRequest(properties.getBucket()).withKeys(batch));
                }
            }
        } catch (OSSException | ClientException e) {
            throw storageFailure(prefix, e);
        }
    }

    private String objectKey(String key) {
        return namespace + ArtifactKeys.requireValid(key);
    }

    /** 仅对象真缺失（NoSuchKey）翻译为缺失信号；其余服务端错误属存储故障。 */
    private static RuntimeException translate(String key, OSSException e) {
        if ("NoSuchKey".equals(e.getErrorCode())) {
            return new ArtifactMissingException(key, e);
        }
        return storageFailure(key, e);
    }

    /** 非缺失存储故障统一为 IllegalStateException（既有处理器映射 RFC9457 500 INTERNAL_ERROR）。 */
    private static IllegalStateException storageFailure(String key, Exception e) {
        return new IllegalStateException("制品存储访问失败：" + key, e);
    }

    private static boolean isBlank(String value) {
        return value == null || value.isBlank();
    }
}