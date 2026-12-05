package com.uwork.server.catalog.service;

import com.uwork.server.catalog.model.CapabilityDO;
import com.uwork.server.catalog.model.CapabilityVersionDO;
import com.uwork.server.catalog.storage.ArtifactMissingException;
import com.uwork.server.catalog.storage.ArtifactStorage;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

/**
 * 版本入口内容读（§3.17 C1/C2，D3）：经 ArtifactStorage 以流式逐条扫描制品 zip，只读固定入口文件，
 * 不接受 path 参数、不开放任意条目读取；单文件上限 256KB，超限截断并置 truncated。
 * size 为入口文件实读字节数（不依赖 zip 中央目录声明尺寸）。
 * 管理面可读任意当前版本；消费面仅 published 能力与 published 版本（与市场 list/detail 同口径）。
 * 错误码复用 CAPABILITY_NOT_FOUND（能力/版本不存在或未发布）、CAPABILITY_MANIFEST_MISSING（制品缺类型
 * 入口文件）与 CAPABILITY_ARTIFACT_MISSING（制品对象缺失或不可读，500），不新增其他错误码；detail 不回显服务器路径。
 */
@Service
public class CapabilityContentService {

    private static final Logger LOG = LoggerFactory.getLogger(CapabilityContentService.class);

    /** 单文件返回上限；超限只回前缀并置 truncated=true。 */
    static final int MAX_CONTENT_BYTES = 256 * 1024;

    /** 类型入口文件（§3.3.1；与 ArtifactScanner.ENTRY_FILES 同口径）。 */
    private static final Map<String, String> ENTRY_FILES = Map.of(
            "skill", "SKILL.md",
            "connector", "connector.json",
            "plugin", "plugin.json");

    private final CapabilityAdminService capabilities;
    private final ArtifactStorage storage;

    public CapabilityContentService(CapabilityAdminService capabilities, ArtifactStorage storage) {
        this.capabilities = capabilities;
        this.storage = storage;
    }

    /** 管理面读：能力与版本存在即可（含 draft/retired 版本），鉴权由 AdminAuthInterceptor 收口。 */
    public Map<String, Object> readAdmin(String capabilityId, String version) {
        CapabilityDO capability = capabilities.findCapability(capabilityId)
                .orElseThrow(() -> notFound(capabilityId, version));
        CapabilityVersionDO row = capabilities.findVersion(capabilityId, version)
                .orElseThrow(() -> notFound(capabilityId, version));
        return render(capability, row);
    }

    /** 消费面读：仅 published 能力与 published 版本，过滤口径同市场 list/detail。 */
    public Map<String, Object> readPublished(String capabilityId, String version) {
        CapabilityDO capability = capabilities.findCapability(capabilityId)
                .filter(capabilityRow -> "published".equals(capabilityRow.status()))
                .orElseThrow(() -> notFound(capabilityId, version));
        CapabilityVersionDO row = capabilities.findVersion(capabilityId, version)
                .filter(versionRow -> "published".equals(versionRow.status()))
                .orElseThrow(() -> notFound(capabilityId, version));
        return render(capability, row);
    }

    private Map<String, Object> render(CapabilityDO capability, CapabilityVersionDO row) {
        String entryFile = ENTRY_FILES.get(capability.kind());
        if (entryFile == null) {
            throw new ApiException(ApiError.CAPABILITY_MANIFEST_MISSING, HttpStatus.NOT_FOUND,
                    "能力类型无固定入口文件：" + capability.kind());
        }
        EntryContent entry = readEntry(resolveArchiveKey(capability, row), entryFile, capability, row);
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("capability_id", capability.capabilityId());
        view.put("version", row.version());
        view.put("kind", capability.kind());
        view.put("entry_file", entryFile);
        view.put("content", new String(entry.head(), StandardCharsets.UTF_8));
        view.put("size", entry.size());
        view.put("truncated", entry.truncated());
        return view;
    }

    /** 制品对象键（与 archive 下载同款）：缺失、空键或非法键统一按「制品对象缺失」口径，不回显键。 */
    private String resolveArchiveKey(CapabilityDO capability, CapabilityVersionDO row) {
        String archiveUrl = row.archiveUrl();
        boolean present;
        try {
            present = archiveUrl != null && !archiveUrl.isBlank() && storage.exists(archiveUrl);
        } catch (IllegalArgumentException e) {
            present = false;
        }
        if (!present) {
            throw artifactMissing(capability, row);
        }
        return archiveUrl;
    }

    /**
     * 流式顺序扫描读取固定入口文件：只保留不超过 256KB 的前缀，同时累计完整字节数；
     * size 为入口文件实读字节数，content 为不超过 256KB 的 UTF-8 前缀。
     */
    private EntryContent readEntry(
            String archiveKey, String entryFile, CapabilityDO capability, CapabilityVersionDO row) {
        try (InputStream in = storage.open(archiveKey);
             ZipInputStream zip = new ZipInputStream(in)) {
            ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                if (entry.isDirectory() || !entryFile.equals(entry.getName())) {
                    zip.closeEntry();
                    continue;
                }
                ByteArrayOutputStream head = new ByteArrayOutputStream();
                long total = 0;
                byte[] buffer = new byte[8192];
                int bytes;
                while ((bytes = zip.read(buffer)) > 0) {
                    total += bytes;
                    if (head.size() < MAX_CONTENT_BYTES) {
                        head.write(buffer, 0, Math.min(bytes, MAX_CONTENT_BYTES - head.size()));
                    }
                }
                return new EntryContent(head.toByteArray(), total, total > MAX_CONTENT_BYTES);
            }
            throw new ApiException(ApiError.CAPABILITY_MANIFEST_MISSING, HttpStatus.NOT_FOUND,
                    "制品缺少类型入口文件：" + entryFile);
        } catch (ArtifactMissingException | IOException e) {
            throw artifactMissing(capability, row);
        }
    }

    private static ApiException notFound(String capabilityId, String version) {
        return new ApiException(ApiError.CAPABILITY_NOT_FOUND, HttpStatus.NOT_FOUND,
                "能力或版本不存在/未发布：" + capabilityId + "@" + version);
    }

    private static ApiException artifactMissing(CapabilityDO capability, CapabilityVersionDO row) {
        LOG.warn("制品对象缺失：capability={} version={}", capability.capabilityId(), row.version());
        return new ApiException(ApiError.CAPABILITY_ARTIFACT_MISSING, HttpStatus.INTERNAL_SERVER_ERROR,
                "制品文件缺失：" + capability.capabilityId() + "@" + row.version());
    }

    /** 入口文件读取结果：内容前缀、完整字节数、是否截断。 */
    private record EntryContent(byte[] head, long size, boolean truncated) {}
}