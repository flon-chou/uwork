package com.uwork.server.catalog.storage;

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
        String prefix = properties.getKeyPrefix();
        this.namespace = prefix == null || prefix.isBlank() ? "" : prefix.replaceAll("/+$", "") + "/";
        LOG.info("制品存储就绪（oss）：endpoint={} bucket={} namespace={}",
                properties.resolveEndpoint(), properties.getBucket(), namespace);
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
        ObjectMetadata metadata = new ObjectMetadata();
        metadata.setContentLength(content.length);
        oss.putObject(properties.getBucket(), objectKey(key), new ByteArrayInputStream(content), metadata);
        return key;
    }

    @Override
    public InputStream open(String key) {
        try {
            return oss.getObject(properties.getBucket(), objectKey(key)).getObjectContent();
        } catch (OSSException e) {
            throw new ArtifactMissingException(key, e);
        }
    }

    @Override
    public byte[] getBytes(String key) {
        try (InputStream in = open(key)) {
            ByteArrayOutputStream buffer = new ByteArrayOutputStream();
            in.transferTo(buffer);
            return buffer.toByteArray();
        } catch (IOException e) {
            throw new ArtifactMissingException(key, e);
        }
    }

    @Override
    public long size(String key) {
        try {
            return oss.getObjectMetadata(properties.getBucket(), objectKey(key)).getContentLength();
        } catch (OSSException e) {
            throw new ArtifactMissingException(key, e);
        }
    }

    @Override
    public boolean exists(String key) {
        return oss.doesObjectExist(properties.getBucket(), objectKey(key));
    }

    @Override
    public void delete(String key) {
        oss.deleteObject(properties.getBucket(), objectKey(key));
    }

    @Override
    public List<ObjectInfo> list(String prefix) {
        String fullPrefix = objectKey(prefix) + "/";
        List<ObjectInfo> files = new ArrayList<>();
        String continuation = null;
        do {
            ListObjectsV2Request request = new ListObjectsV2Request(properties.getBucket())
                    .withPrefix(fullPrefix).withMaxKeys(1000);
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
    }

    @Override
    public void deleteByPrefix(String prefix) {
        String fullPrefix = objectKey(prefix) + "/";
        List<String> keys = new ArrayList<>();
        String continuation = null;
        do {
            ListObjectsV2Request request = new ListObjectsV2Request(properties.getBucket())
                    .withPrefix(fullPrefix).withMaxKeys(1000);
            if (continuation != null) {
                request.setContinuationToken(continuation);
            }
            ListObjectsV2Result result = oss.listObjectsV2(request);
            result.getObjectSummaries().forEach(summary -> keys.add(summary.getKey()));
            continuation = result.isTruncated() ? result.getNextContinuationToken() : null;
        } while (continuation != null);
        if (!keys.isEmpty()) {
            oss.deleteObjects(new DeleteObjectsRequest(properties.getBucket()).withKeys(keys));
        }
    }

    private String objectKey(String key) {
        return namespace + ArtifactKeys.requireValid(key);
    }

    private static boolean isBlank(String value) {
        return value == null || value.isBlank();
    }
}