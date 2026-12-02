package com.uwork.server.catalog.service;

import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Timestamp;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Stream;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;
import org.springframework.stereotype.Service;

/**
 * 技能草稿工作区存储（§3.17 draft 端点、V14 登记）：文件本体落 ArtifactStore baseDir 下
 * {@code drafts/{capability_id}/} 相对键，经 {@link ArtifactStore#resolve} 越界校验后读写；
 * 草稿行（business_capability_draft）只登记存在性、基线版本与最近操作人。
 *
 * <p>路径安全：拒绝绝对路径与 {@code ..}/{@code .}/空路径段；写入口按 AC 白名单校验扩展名
 * （脚本/文档数据/静态资源，大小写不敏感；不含可执行二进制）。zip 导入的附件走
 * {@link #writeImported} 保留无扩展名资源（LICENSE 等），路径安全同一口径。
 */
@Service
public class SkillDraftStore {

    /** 草稿工作区根前缀（ArtifactStore 相对键）。 */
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

    private final ArtifactStore artifacts;
    private final CapabilityDraftRowStore rows;

    public SkillDraftStore(ArtifactStore artifacts, CapabilityDraftRowStore rows) {
        this.artifacts = artifacts;
        this.rows = rows;
    }

    /** 草稿行（存在性＋基线版本＋最近操作人）。 */
    public record DraftRow(String capabilityId, String baseVersion, String updatedBy, Timestamp updatedAt) {}

    /** 文件树条目（path 为工作区相对路径，'/' 分隔）。 */
    public record FileEntry(String path, long size) {}

    /** 登记草稿工作区（新建/整包导入/revert 基线共用；已有行则刷新基线版本与操作人）。 */
    public void open(String capabilityId, String baseVersion, String actor) {
        Path workspace = workspaceDir(capabilityId);
        try {
            Files.createDirectories(workspace);
        } catch (IOException e) {
            throw new IllegalStateException("草稿工作区创建失败：" + e.getMessage(), e);
        }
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
        Path target = artifacts.resolve(workspaceKey(capabilityId, normalizePath(relPath)));
        if (!Files.isRegularFile(target)) {
            throw draftNotFound("草稿文件不存在：" + relPath);
        }
        try {
            return Files.readAllBytes(target);
        } catch (IOException e) {
            throw new IllegalStateException("草稿文件读取失败：" + e.getMessage(), e);
        }
    }

    public void delete(String capabilityId, String relPath) {
        Path target = artifacts.resolve(workspaceKey(capabilityId, normalizePath(relPath)));
        try {
            if (!Files.deleteIfExists(target)) {
                throw draftNotFound("草稿文件不存在：" + relPath);
            }
        } catch (IOException e) {
            throw new IllegalStateException("草稿文件删除失败：" + e.getMessage(), e);
        }
    }

    /** 工作区文件树（相对路径字典序；目录不存在返回空表）。 */
    public List<FileEntry> list(String capabilityId) {
        Path workspace = workspaceDir(capabilityId);
        if (!Files.isDirectory(workspace)) {
            return List.of();
        }
        try (Stream<Path> walk = Files.walk(workspace)) {
            return walk.filter(Files::isRegularFile)
                    .map(file -> new FileEntry(
                            workspace.relativize(file).toString().replace('\\', '/'),
                            sizeOf(file)))
                    .sorted(Comparator.comparing(FileEntry::path))
                    .toList();
        } catch (IOException e) {
            throw new IllegalStateException("草稿工作区读取失败：" + e.getMessage(), e);
        }
    }

    /** 清空工作区文件与草稿行（publish 成功与显式清理共用；幂等）。 */
    public void clear(String capabilityId) {
        deleteRecursively(workspaceDir(capabilityId));
        rows.delete(capabilityId);
    }

    /** 工作区目录（供 revert/publish 解包与组包遍历；capability id 非法即拒）。 */
    public Path workspaceDir(String capabilityId) {
        if (capabilityId == null || !capabilityId.matches("[a-z2-7]{12}")) {
            throw new IllegalArgumentException("capability_id 非法：" + capabilityId);
        }
        return artifacts.resolve(DRAFTS_ROOT + "/" + capabilityId);
    }

    // ---- 内部 ----

    private void writeBytes(String capabilityId, String relPath, byte[] content) {
        Path target = artifacts.resolve(workspaceKey(capabilityId, relPath));
        try {
            Files.createDirectories(target.getParent());
            Files.write(target, content);
        } catch (IOException e) {
            throw new IllegalStateException("草稿文件落盘失败：" + e.getMessage(), e);
        }
    }

    private String workspaceKey(String capabilityId, String relPath) {
        // resolve 内再次做规范化＋越界校验（双保险；路径段校验在 normalizePath）
        workspaceDir(capabilityId);
        return DRAFTS_ROOT + "/" + capabilityId + "/" + relPath;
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

    private static long sizeOf(Path file) {
        try {
            return Files.size(file);
        } catch (IOException e) {
            return 0L;
        }
    }

    private static void deleteRecursively(Path root) {
        if (!Files.exists(root)) {
            return;
        }
        try (Stream<Path> walk = Files.walk(root)) {
            for (Path path : walk.sorted(Comparator.reverseOrder()).toList()) {
                Files.deleteIfExists(path);
            }
        } catch (IOException e) {
            throw new IllegalStateException("草稿工作区清理失败：" + e.getMessage(), e);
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