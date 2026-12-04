package com.uwork.server.catalog.service;

import com.uwork.server.catalog.storage.ArtifactMissingException;
import com.uwork.server.catalog.storage.ArtifactStorage;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.nio.charset.StandardCharsets;
import java.sql.Timestamp;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;
import org.springframework.stereotype.Service;

/**
 * 技能草稿工作区存储（§3.17 draft 端点、V14 登记）：文件本体经 ArtifactStorage 以
 * {@code drafts/{capability_id}/} 相对键读写，键校验在 ArtifactKeys；
 * 草稿行（business_capability_draft）只登记存在性、基线版本与最近操作人。
 *
 * <p>路径安全：拒绝绝对路径与 {@code ..}/{@code .}/空路径段；写入口按 AC 白名单校验扩展名
 * （脚本/文档数据/静态资源，大小写不敏感；不含可执行二进制）。zip 导入的附件走
 * {@link #writeImported} 保留无扩展名资源（LICENSE 等），路径安全同一口径。
 */
@Service
public class SkillDraftStore {

    /** 草稿工作区根前缀（制品相对键）。 */
    private static final String DRAFTS_ROOT = "drafts";

    /**
     * 上传文件扩展名白名单（照 AC SkillDraftService:1032-1038 口径）：脚本、文档与数据、
     * 常见静态资源；不包含可直接加载执行的二进制（exe/dll/so/jar/bat/cmd 等）。
     */
    private static final Set<String> ALLOWED_EXTENSIONS = Set.of(
            // 脚本（仅存储不执行；未来执行入口必须经沙箱）
            "py", "sh", "js", "ts", "sql", "r",
            // 文档与数据
            "md", "txt", "json", "yaml", "yml", "csv", "xml", "html", "pdf",
            // 静态资源
            "png", "jpg", "jpeg", "gif", "svg", "webp", "ico", "css");

    private static final int MAX_PATH_SEGMENTS = 32;

    private final ArtifactStorage artifacts;
    private final CapabilityDraftRowStore rows;

    public SkillDraftStore(ArtifactStorage artifacts, CapabilityDraftRowStore rows) {
        this.artifacts = artifacts;
        this.rows = rows;
    }

    /** 草稿行（存在性＋基线版本＋最近操作人）。 */
    public record DraftRow(String capabilityId, String baseVersion, String updatedBy, Timestamp updatedAt) {}

    /** 文件树条目（path 为工作区相对路径，'/' 分隔）。 */
    public record FileEntry(String path, long size) {}

    /** 登记草稿工作区（新建/整包导入/revert 基线共用；已有行则刷新基线版本与操作人）。 */
    public void open(String capabilityId, String baseVersion, String actor) {
        requireCapabilityId(capabilityId);
        rows.upsert(capabilityId, baseVersion, actor);
    }

    public Optional<DraftRow> find(String capabilityId) {
        return rows.find(capabilityId);
    }

    /** 编辑器写入口：路径安全＋扩展名白名单（SKILL.md→md 命中）。 */
    public void write(String capabilityId, String relPath, String content) {
        String normalized = normalizePath(relPath);
        validateExtension(normalized);
        writeBytes(capabilityId, normalized, content.getBytes(StandardCharsets.UTF_8));
    }

    /** 编辑器二进制写入口（D7 multipart）：字节无损＋扩展名白名单＋路径安全（与文本写同口径）。 */
    public void writeBinary(String capabilityId, String relPath, byte[] content) {
        String normalized = normalizePath(relPath);
        validateExtension(normalized);
        writeBytes(capabilityId, normalized, content);
    }

    /** zip 导入与 revert 解包入口：保留无扩展名资源，仍强制路径安全（AC 原样保留目录结构口径）。 */
    public void writeImported(String capabilityId, String relPath, byte[] content) {
        writeBytes(capabilityId, normalizePath(relPath), content);
    }

    public byte[] read(String capabilityId, String relPath) {
        String key = workspaceKey(capabilityId, normalizePath(relPath));
        try {
            return artifacts.getBytes(key);
        } catch (ArtifactMissingException e) {
            throw draftNotFound("草稿文件不存在：" + relPath);
        }
    }

    public void delete(String capabilityId, String relPath) {
        String key = workspaceKey(capabilityId, normalizePath(relPath));
        if (!artifacts.exists(key)) {
            throw draftNotFound("草稿文件不存在：" + relPath);
        }
        artifacts.delete(key);
    }

    /** 工作区文件树（相对路径字典序；目录不存在返回空表）。 */
    public List<FileEntry> list(String capabilityId) {
        requireCapabilityId(capabilityId);
        return artifacts.list(DRAFTS_ROOT + "/" + capabilityId).stream()
                .map(info -> new FileEntry(info.path(), info.size()))
                .sorted(Comparator.comparing(FileEntry::path))
                .toList();
    }

    /** 清空工作区文件与草稿行（publish 成功与显式清理共用；幂等）。 */
    public void clear(String capabilityId) {
        requireCapabilityId(capabilityId);
        artifacts.deleteByPrefix(DRAFTS_ROOT + "/" + capabilityId);
        rows.delete(capabilityId);
    }

    // ---- 内部 ----

    private void writeBytes(String capabilityId, String relPath, byte[] content) {
        artifacts.put(workspaceKey(capabilityId, relPath), content);
    }

    private String workspaceKey(String capabilityId, String relPath) {
        requireCapabilityId(capabilityId);
        return DRAFTS_ROOT + "/" + capabilityId + "/" + relPath;
    }

    private static void requireCapabilityId(String capabilityId) {
        if (capabilityId == null || !capabilityId.matches("[a-z2-7]{12}")) {
            throw new IllegalArgumentException("capability_id 非法：" + capabilityId);
        }
    }

    /**
     * 路径规范化与安全校验：反斜杠归一为 '/'；拒绝绝对路径、空路径段、'.' 与 '..'；
     * 段数上限 32（与制品扫描深路径阈值同口径）。
     */
    static String normalizePath(String relPath) {
        if (relPath == null || relPath.isBlank()) {
            throw pathInvalid("文件路径不能为空");
        }
        String normalized = relPath.replace('\\', '/');
        if (normalized.startsWith("/")) {
            throw pathInvalid("禁止绝对路径：" + relPath);
        }
        String[] segments = normalized.split("/", -1);
        if (segments.length > MAX_PATH_SEGMENTS) {
            throw pathInvalid("路径深度超过阈值：" + relPath);
        }
        for (String segment : segments) {
            if (segment.isEmpty() || ".".equals(segment) || "..".equals(segment)) {
                throw pathInvalid("路径含非法段：" + relPath);
            }
        }
        return String.join("/", segments);
    }

    private static void validateExtension(String relPath) {
        String fileName = relPath.substring(relPath.lastIndexOf('/') + 1);
        int dot = fileName.lastIndexOf('.');
        String ext = dot >= 0 && dot < fileName.length() - 1
                ? fileName.substring(dot + 1).toLowerCase(Locale.ROOT) : "";
        if (ext.isEmpty() || !ALLOWED_EXTENSIONS.contains(ext)) {
            throw pathInvalid("文件类型不在白名单内，拒绝写入：" + fileName);
        }
    }

    private static ApiException pathInvalid(String detail) {
        return new ApiException(ApiError.CAPABILITY_DRAFT_PATH_INVALID, HttpStatus.BAD_REQUEST, detail);
    }

    private static ApiException draftNotFound(String detail) {
        return new ApiException(ApiError.CAPABILITY_DRAFT_NOT_FOUND, HttpStatus.NOT_FOUND, detail);
    }
}

/** 草稿行持久化端口（单测注入内存夹具；Jdbc 实现见本文件尾部）。 */
interface CapabilityDraftRowStore {

    Optional<SkillDraftStore.DraftRow> find(String capabilityId);

    void upsert(String capabilityId, String baseVersion, String actor);

    void delete(String capabilityId);
}

/** business_capability_draft 读写（V14；行只登记存在性与基线版本，正文不入库）。 */
@Repository
class JdbcCapabilityDraftRowStore implements CapabilityDraftRowStore {

    private static final RowMapper<SkillDraftStore.DraftRow> MAPPER = (rs, i) ->
            new SkillDraftStore.DraftRow(
                    rs.getString("capability_id"),
                    rs.getString("base_version"),
                    rs.getString("updated_by"),
                    rs.getTimestamp("updated_at"));

    private final JdbcTemplate jdbc;

    JdbcCapabilityDraftRowStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public Optional<SkillDraftStore.DraftRow> find(String capabilityId) {
        return jdbc.query(
                        "SELECT capability_id, base_version, updated_by, updated_at"
                                + " FROM business_capability_draft WHERE capability_id = ?",
                        MAPPER,
                        capabilityId)
                .stream()
                .findFirst();
    }

    @Override
    public void upsert(String capabilityId, String baseVersion, String actor) {
        jdbc.update(
                "INSERT INTO business_capability_draft (capability_id, base_version, updated_by)"
                        + " VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE base_version = ?, updated_by = ?",
                capabilityId,
                baseVersion,
                actor,
                baseVersion,
                actor);
    }

    @Override
    public void delete(String capabilityId) {
        jdbc.update("DELETE FROM business_capability_draft WHERE capability_id = ?", capabilityId);
    }
}