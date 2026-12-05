package com.uwork.server.catalog.storage;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.aliyun.oss.ClientException;
import com.aliyun.oss.OSS;
import com.aliyun.oss.OSSException;
import com.aliyun.oss.model.DeleteObjectsRequest;
import com.aliyun.oss.model.ListObjectsV2Request;
import com.aliyun.oss.model.ListObjectsV2Result;
import com.aliyun.oss.model.OSSObject;
import com.aliyun.oss.model.OSSObjectSummary;
import com.aliyun.oss.model.ObjectMetadata;
import com.uwork.server.config.ArtifactOssProperties;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.jupiter.api.Test;

class OssArtifactStorageTest {

    private static ArtifactOssProperties properties() {
        ArtifactOssProperties properties = new ArtifactOssProperties();
        properties.setEndpoint("https://oss-cn-hangzhou.aliyuncs.com");
        properties.setAccessKeyId("ak");
        properties.setAccessKeySecret("sk");
        properties.setBucket("bucket");
        properties.setKeyPrefix("uwork");
        return properties;
    }

    @Test
    void 写入读出与删除走对象键() {
        OSS oss = mock(OSS.class);
        ArtifactStorage storage = new OssArtifactStorage(properties(), oss);

        storage.put("a/b.zip", "hi".getBytes(StandardCharsets.UTF_8));
        verify(oss).putObject(anyString(), anyString(), any(ByteArrayInputStream.class), any(ObjectMetadata.class));

        OSSObject object = mock(OSSObject.class);
        when(object.getObjectContent()).thenReturn(new ByteArrayInputStream("hi".getBytes(StandardCharsets.UTF_8)));
        when(oss.getObject("bucket", "uwork/a/b.zip")).thenReturn(object);
        assertThat(storage.getBytes("a/b.zip")).isEqualTo("hi".getBytes(StandardCharsets.UTF_8));

        when(oss.doesObjectExist("bucket", "uwork/a/b.zip")).thenReturn(true);
        assertThat(storage.exists("a/b.zip")).isTrue();

        storage.delete("a/b.zip");
        verify(oss).deleteObject("bucket", "uwork/a/b.zip");
    }

    @Test
    void 缺失对象抛缺失异常() {
        OSS oss = mock(OSS.class);
        ArtifactStorage storage = new OssArtifactStorage(properties(), oss);
        when(oss.getObject(anyString(), anyString()))
                .thenThrow(new OSSException("no such key", "NoSuchKey", null, null, null, null, null));
        assertThatThrownBy(() -> storage.getBytes("x.zip")).isInstanceOf(ArtifactMissingException.class);
    }

    @Test
    void 非缺失服务端错误映射存储故障而非缺失() {
        OSS oss = mock(OSS.class);
        ArtifactStorage storage = new OssArtifactStorage(properties(), oss);
        when(oss.getObject(anyString(), anyString()))
                .thenThrow(new OSSException("denied", "AccessDenied", null, null, null, null, null));
        assertThatThrownBy(() -> storage.getBytes("x.zip"))
                .isInstanceOf(IllegalStateException.class)
                .isNotInstanceOf(ArtifactMissingException.class);
    }

    @Test
    void 网络客户端异常映射存储故障() {
        OSS oss = mock(OSS.class);
        ArtifactStorage storage = new OssArtifactStorage(properties(), oss);
        when(oss.getObject(anyString(), anyString())).thenThrow(new ClientException("connection reset"));
        assertThatThrownBy(() -> storage.getBytes("x.zip"))
                .isInstanceOf(IllegalStateException.class)
                .isNotInstanceOf(ArtifactMissingException.class);
    }

    @Test
    void 前缀删除按千键分批() {
        OSS oss = mock(OSS.class);
        ArtifactStorage storage = new OssArtifactStorage(properties(), oss);
        List<OSSObjectSummary> summaries = new java.util.ArrayList<>();
        for (int i = 0; i < 1500; i++) {
            OSSObjectSummary summary = new OSSObjectSummary();
            summary.setKey("uwork/drafts/x/f" + i + ".md");
            summary.setSize(1L);
            summaries.add(summary);
        }
        ListObjectsV2Result result = mock(ListObjectsV2Result.class);
        when(result.getObjectSummaries()).thenReturn(summaries);
        when(result.isTruncated()).thenReturn(false);
        when(oss.listObjectsV2(any(ListObjectsV2Request.class))).thenReturn(result);

        storage.deleteByPrefix("drafts/x");

        verify(oss, times(2)).deleteObjects(any(DeleteObjectsRequest.class));
    }

    @Test
    void 非法命名空间前缀启动即拒() {
        ArtifactOssProperties properties = properties();
        properties.setKeyPrefix("../evil");
        assertThatThrownBy(() -> new OssArtifactStorage(properties, mock(OSS.class)))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void 列举按前缀去命名空间() {
        OSS oss = mock(OSS.class);
        ArtifactStorage storage = new OssArtifactStorage(properties(), oss);
        OSSObjectSummary summary = mock(OSSObjectSummary.class);
        when(summary.getKey()).thenReturn("uwork/drafts/x/SKILL.md");
        when(summary.getSize()).thenReturn(3L);
        ListObjectsV2Result result = mock(ListObjectsV2Result.class);
        when(result.getObjectSummaries()).thenReturn(List.of(summary));
        when(result.isTruncated()).thenReturn(false);
        when(oss.listObjectsV2(any(ListObjectsV2Request.class))).thenReturn(result);

        assertThat(storage.list("drafts/x"))
                .containsExactly(new ArtifactStorage.ObjectInfo("SKILL.md", 3L));
    }

    @Test
    void 缺凭证启动即失败不降级() {
        ArtifactOssProperties properties = properties();
        properties.setAccessKeySecret(" ");
        assertThatThrownBy(() -> new OssArtifactStorage(properties, mock(OSS.class)))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("OSS 配置缺失");
    }

    @Test
    void 非法键拒写() {
        ArtifactStorage storage = new OssArtifactStorage(properties(), mock(OSS.class));
        assertThatThrownBy(() -> storage.put("../x.zip", new byte[] {1}))
                .isInstanceOf(IllegalArgumentException.class);
    }
}