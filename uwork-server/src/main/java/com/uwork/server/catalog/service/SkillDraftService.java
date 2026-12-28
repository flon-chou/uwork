package com.uwork.server.catalog.service;

import cn.hutool.crypto.digest.DigestUtil;
import com.uwork.server.catalog.dao.CapabilityRepository;
import com.uwork.server.catalog.model.CapabilityDO;
import com.uwork.server.catalog.model.CapabilityVersionDO;
import com.uwork.server.catalog.storage.ArtifactMissingException;
import com.uwork.server.catalog.storage.ArtifactStorage;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.AuditPort;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.ShortId;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.sql.Timestamp;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.multipart.MultipartFile;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 技能草稿服务（§3.17 skills/draft、import-zip、draft/files、draft/revert、draft/publish）：
 * 草稿文件本体在 SkillDraftStore 工作区，能力行与版本行走既有统一链路。
 *
 * <p>口径要点（2026-12-02 登记）：空白创建生成占位 frontmatter（照 AC :1080-1095）；zip 导入剥共同
 * 顶层包装目录、必含 frontmatter 开头且带 name 的 SKILL.md，不建版本；编辑仅草稿态（published 须先
 * revert 生成基线）；revert 从最新 published 制品解出 SKILL.md 与资源；publish 组包（capability.json＋
 * SKILL.md＋工作区资源）→uploadBytes（扫描＋Ed25519 签名）→publish→清草稿；扫描/签名失败不清草稿。
 * SKILL.md 是事实源：保存时按 frontmatter 刷新能力级派生 name/summary（不触碰运营展示/覆盖字段）。
 */
@Service
public class SkillDraftService {

    /** 手工创建技能的发布者（平台主体；与 sync 的来源发布者区分）。 */
    private static final String MANUAL_PUBLISHER = "uwork";

    private static final String SKILL_MD = "SKILL.md";
    private static final String MANIFEST = "capability.json";
    private static final String UNNAMED_DISPLAY_PREFIX = "未命名技能-";

    private static final long MAX_ZIP_BYTES = 100L * 1024 * 1024;
    private static final long MAX_ENTRY_BYTES = 100L * 1024 * 1024;
    private static final long MAX_TOTAL_UNCOMPRESSED_BYTES = 200L * 1024 * 1024;
    private static final int MAX_ENTRIES = 10_000;
    private static final int MAX_DECLARED_NAME_LENGTH = 128;
    private static final String SEMVER = "[0-9]+\\.[0-9]+\\.[0-9]+(-[0-9A-Za-z.-]+)?";
    private static final Pattern FRONTMATTER_LINE = Pattern.compile("^([\\w-]+):\\s*(.*)$");

    private final CapabilityRepository capabilities;
    private final CapabilityAdminService admin;
    private final CapabilityCategoryService categories;
    private final SkillDraftStore store;
    private final ArtifactStorage storage;
    private final CapabilityPackageBuilder packageBuilder;
    private final TransactionTemplate tx;
    private final AuditPort audit;
    private final ClockHolder clock;
    private final ObjectMapper mapper;

    public SkillDraftService(
            CapabilityRepository capabilities,
            CapabilityAdminService admin,
            CapabilityCategoryService categories,
            SkillDraftStore store,
            ArtifactStorage storage,
            CapabilityPackageBuilder packageBuilder,
            TransactionTemplate tx,
            AuditPort audit,
            ClockHolder clock,
            ObjectMapper mapper) {
        this.capabilities = capabilities;
        this.admin = admin;
        this.categories = categories;
        this.store = store;
        this.storage = storage;
        this.packageBuilder = packageBuilder;
        this.tx = tx;
        this.audit = audit;
        this.clock = clock;
        this.mapper = mapper;
    }

    /** 新建草稿：空白生成占位 frontmatter；带 skill_md_raw 时按 frontmatter 预填展示字段。
     * iconKey（2026-12-04 R4）：可选，须命中本地注册表，随创建一次写入。 */
    public Map<String, Object> createDraft(
            String actor, String skillMdRaw, String displayName, String categoryCode, String iconKey) {
        requireActor(actor);
        // 原始 SKILL.md 是事实源，保留原文不 trim；仅用空白判定走占位生成
        String raw = skillMdRaw == null || skillMdRaw.isBlank() ? null : skillMdRaw;
        String capabilityId = ShortId.next();
        Frontmatter fm;
        String resolvedDisplay;
        String mdContent;
        if (raw != null) {
            fm = parseFrontmatter(raw);
            if (!fm.hasFrontmatter()) {
                throw skillMdInvalid("SKILL.md 必须以 YAML frontmatter（---）开头");
            }
            if (fm.name() == null || fm.name().isBlank()) {
                throw skillMdInvalid("SKILL.md frontmatter 缺 name 字段");
            }
            requireFrontmatterNameLimits(fm);
            resolvedDisplay = firstNonBlank(
                    displayName, fm.displayName(), fm.name(),
                    UNNAMED_DISPLAY_PREFIX + capabilityId.substring(6));
            mdContent = raw;
        } else {
            resolvedDisplay = firstNonBlank(
                    displayName, UNNAMED_DISPLAY_PREFIX + capabilityId.substring(6));
            mdContent = placeholderSkillMd(resolvedDisplay, null);
            // 入库 name/summary 与占位 SKILL.md 同口径（解析回读，避免两处平行定义）
            fm = parseFrontmatter(mdContent);
        }
        String summary = trimToNull(fm.description());
        String category = normalizeCategory(categoryCode);
        categories.validateSingle("skill", category, null);
        String resolvedIcon = admin.requireOptionalIconKey(iconKey);

        final String finalDisplay = resolvedDisplay;
        tx.execute(status -> {
            insertCapabilityRow(capabilityId, fm.name(), finalDisplay, summary, category, resolvedIcon);
            return null;
        });
        store.open(capabilityId, null, actor);
        store.write(capabilityId, SKILL_MD, mdContent);
        audit.write(
                "admin.capability.skill.draft.created",
                "capability",
                capabilityId,
                null,
                Map.of("display_name", finalDisplay, "has_raw_md", raw != null));
        return createdView(capabilityId, finalDisplay, summary, category, resolvedIcon);
    }

    /** zip 导入：≤100MB、拒路径穿越/绝对路径/符号链接、剥共同顶层包装目录、必含 frontmatter 开头 SKILL.md。
     * iconKey（2026-12-04 R4）：可选，须命中本地注册表，随导入一次写入。 */
    public Map<String, Object> importZip(
            String actor, MultipartFile file, String categoryCode, String iconKey) {
        requireActor(actor);
        byte[] bytes = readMultipart(file);
        if (bytes.length == 0) {
            throw new IllegalArgumentException("技能包不能为空");
        }
        if (bytes.length > MAX_ZIP_BYTES) {
            throw new IllegalArgumentException("技能包大小超过 100MB 上限");
        }
        ParsedZip parsed = parseSkillZip(bytes);
        Frontmatter fm = parseFrontmatter(parsed.skillMd());
        if (!fm.hasFrontmatter()) {
            throw skillMdInvalid("SKILL.md 必须以 YAML frontmatter（---）开头");
        }
        if (fm.name() == null || fm.name().isBlank()) {
            throw skillMdInvalid("SKILL.md frontmatter 缺 name 字段");
        }
        requireFrontmatterNameLimits(fm);
        String category = normalizeCategory(categoryCode);
        categories.validateSingle("skill", category, null);
        String resolvedIcon = admin.requireOptionalIconKey(iconKey);
        String capabilityId = ShortId.next();
        String display = firstNonBlank(fm.displayName(), fm.name());
        String summary = trimToNull(fm.description());

        tx.execute(status -> {
            insertCapabilityRow(capabilityId, fm.name(), display, summary, category, resolvedIcon);
            return null;
        });
        store.open(capabilityId, null, actor);
        store.writeImported(capabilityId, SKILL_MD, parsed.skillMd().getBytes(StandardCharsets.UTF_8));
        for (ZipFile zipFile : parsed.files()) {
            store.writeImported(capabilityId, zipFile.path(), zipFile.content());
        }
        audit.write(
                "admin.capability.skill.draft.imported",
                "capability",
                capabilityId,
                null,
                Map.of("display_name", display, "file_count", parsed.files().size()));
        return createdView(capabilityId, display, summary, category, resolvedIcon);
    }

    /** 编辑器首屏：能力投影＋草稿存在性＋文件树（published 无草稿时返回空树供前端渲染 revert 入口）。 */
    public Map<String, Object> listFiles(String capabilityId) {
        CapabilityRepository.CapabilityInfoRow info = capabilities.findCapabilityInfo(capabilityId)
                .orElseThrow(() -> capabilityNotFound(capabilityId));
        if (!"skill".equals(info.capability().kind())) {
            throw capabilityNotFound(capabilityId);
        }
        Optional<SkillDraftStore.DraftRow> draft = store.find(capabilityId);
        Map<String, Object> capability = new LinkedHashMap<>();
        capability.put("capability_id", info.capability().capabilityId());
        capability.put("kind", info.capability().kind());
        capability.put("publisher", info.capability().publisher());
        capability.put("name", info.capability().name());
        capability.put("display_name", info.capability().displayName());
        capability.put("summary", info.capability().effectiveSummary());
        capability.put("summary_override", info.capability().summaryOverride());
        capability.put("status", info.capability().status());
        capability.put("category_code", info.categoryCode());
        // M10：能力级 icon_key 随投影下发——编辑信息保存不得清空已有图标
        capability.put("icon_key", info.capability().iconKey());
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("capability", capability);
        view.put("has_draft", draft.isPresent());
        view.put("base_version", draft.map(SkillDraftStore.DraftRow::baseVersion).orElse(null));
        view.put("files", draft.isPresent() ? store.list(capabilityId) : List.of());
        // 已发布无草稿：编辑器展示最新已发布版本的只读文件树（内容预览走 readVersionContent）
        String publishedVersion = null;
        List<Map<String, Object>> publishedFiles = List.of();
        if (draft.isEmpty() && "published".equals(info.capability().status())) {
            Optional<CapabilityVersionDO> latest = capabilities.listVersions(capabilityId, true)
                    .stream()
                    .max((left, right) -> compareSemver(left.version(), right.version()));
            if (latest.isPresent()) {
                publishedVersion = latest.get().version();
                publishedFiles = publishedArchiveFiles(latest.get().archiveUrl());
            }
        }
        view.put("published_version", publishedVersion);
        view.put("published_files", publishedFiles);
        return view;
    }

    /** 已发布版本只读文件清单（SKILL.md 与资源，不含 capability.json）；制品缺失/非法返回空表。 */
    private List<Map<String, Object>> publishedArchiveFiles(String archiveUrl) {
        byte[] archive;
        try {
            archive = storage.getBytes(archiveUrl);
        } catch (ArtifactMissingException | IllegalArgumentException e) {
            return List.of();
        }
        ParsedZip parsed;
        try {
            parsed = parseSkillZip(archive);
        } catch (RuntimeException e) {
            return List.of();
        }
        List<Map<String, Object>> files = new ArrayList<>();
        Map<String, Object> skillMd = new LinkedHashMap<>();
        skillMd.put("path", SKILL_MD);
        skillMd.put("size", parsed.skillMd().getBytes(StandardCharsets.UTF_8).length);
        files.add(skillMd);
        for (ZipFile file : parsed.files()) {
            if (MANIFEST.equals(file.path())) {
                continue;
            }
            Map<String, Object> entry = new LinkedHashMap<>();
            entry.put("path", file.path());
            entry.put("size", file.content().length);
            files.add(entry);
        }
        return files;
    }

    public Map<String, Object> readFile(String capabilityId, String path) {
        requireDraftWorkspace(requireSkill(capabilityId));
        String content = new String(store.read(capabilityId, path), StandardCharsets.UTF_8);
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("path", path);
        view.put("content", content);
        return view;
    }

    /** 保存草稿文件；SKILL.md 保存时按 frontmatter 刷新派生 name/summary（不触碰运营展示/覆盖字段）。 */
    public Map<String, Object> writeFile(String capabilityId, String path, String content) {
        requireDraftWorkspace(requireSkill(capabilityId));
        if (content == null) {
            throw new IllegalArgumentException("content 必填");
        }
        boolean skillMd = SKILL_MD.equals(SkillDraftStore.normalizePath(path));
        Frontmatter fm = null;
        if (skillMd) {
            // 校验先于落盘：超长声明名拒绝时不得覆盖工作区既有文件
            fm = parseFrontmatter(content);
            if (fm.hasFrontmatter()) {
                requireDeclaredNameLimit(fm);
            }
        }
        store.write(capabilityId, path, content);
        if (fm != null && fm.hasFrontmatter()) {
            capabilities.updateCapabilityDerived(
                    capabilityId, trimToNull(fm.name()), trimToNull(fm.description()));
        }
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("path", path);
        view.put("size", content.getBytes(StandardCharsets.UTF_8).length);
        return view;
    }

    /**
     * 草稿二进制单文件上传（§3.17 draft/files/upload，D7）：字节无损写工作区
     * （复用扩展名白名单与路径越界校验）；文件夹上传由前端逐文件调本端点。
     * SKILL.md 走文本保存面（事实源需 frontmatter 解析回写），此端点拒绝。
     */
    public Map<String, Object> uploadFile(
            String capabilityId, String path, MultipartFile file) {
        requireDraftWorkspace(requireSkill(capabilityId));
        if (file == null || file.isEmpty()) {
            throw new IllegalArgumentException("文件不能为空");
        }
        if (SKILL_MD.equals(SkillDraftStore.normalizePath(path))) {
            throw new ApiException(
                    ApiError.CAPABILITY_DRAFT_STATE_INVALID,
                    HttpStatus.CONFLICT,
                    "SKILL.md 走文本保存（frontmatter 为事实源）");
        }
        byte[] bytes;
        try {
            bytes = file.getBytes();
        } catch (IOException e) {
            throw new IllegalArgumentException("文件读取失败：" + e.getMessage(), e);
        }
        if (bytes.length > MAX_ENTRY_BYTES) {
            throw new ApiException(
                    ApiError.CAPABILITY_DRAFT_PATH_INVALID,
                    HttpStatus.BAD_REQUEST,
                    "单文件超过上限（" + MAX_ENTRY_BYTES + "B）：" + path);
        }
        store.writeBinary(capabilityId, path, bytes);
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("path", path);
        view.put("size", bytes.length);
        view.put("sha256", DigestUtil.sha256Hex(bytes));
        return view;
    }

    /** 删除草稿文件（SKILL.md 为技能入口文件，禁止单独删除）。 */
    public Map<String, Object> deleteFile(String capabilityId, String path) {
        requireDraftWorkspace(requireSkill(capabilityId));
        if (SKILL_MD.equals(SkillDraftStore.normalizePath(path))) {
            throw new ApiException(
                    ApiError.CAPABILITY_DRAFT_STATE_INVALID,
                    HttpStatus.CONFLICT,
                    "SKILL.md 是技能入口文件，不能单独删除");
        }
        store.delete(capabilityId, path);
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("files", store.list(capabilityId));
        return view;
    }

    /** published→草稿基线：解最新 published 制品（SKILL.md 与资源）回工作区；重复调用幂等。 */
    public Map<String, Object> revert(String actor, String capabilityId) {
        requireActor(actor);
        CapabilityDO capability = requireSkill(capabilityId);
        Optional<SkillDraftStore.DraftRow> existing = store.find(capabilityId);
        if (existing.isPresent()) {
            return revertView(capability, existing.get().baseVersion());
        }
        if (!"published".equals(capability.status())) {
            throw stateInvalid("仅已发布能力可 revert 生成草稿基线（当前 " + capability.status() + "）");
        }
        CapabilityVersionDO latest = capabilities.listVersions(capabilityId, true).stream()
                .max((left, right) -> compareSemver(left.version(), right.version()))
                .orElseThrow(() -> new ApiException(
                        ApiError.CAPABILITY_NOT_FOUND,
                        HttpStatus.NOT_FOUND,
                        "能力无已发布版本可用于 revert：" + capabilityId));
        byte[] archive;
        try {
            archive = storage.getBytes(latest.archiveUrl());
        } catch (ArtifactMissingException | IllegalArgumentException e) {
            throw new IllegalStateException("已发布制品读取失败：" + e.getMessage(), e);
        }
        store.open(capabilityId, latest.version(), actor);
        extractArchiveToWorkspace(capabilityId, archive);
        audit.write(
                "admin.capability.skill.draft.reverted",
                "capability",
                capabilityId,
                null,
                Map.of("base_version", latest.version()));
        return revertView(capability, latest.version());
    }

    /**
     * 发布草稿：SemVer 严格递增→组包（capability.json＋SKILL.md＋工作区资源）→uploadBytes
     * （扫描＋签名→draft 版本）→publish→清草稿。扫描/签名失败不清草稿；发布步骤失败回收刚建的
     * 草稿版本行，保证同版本可重试。
     */
    public Map<String, Object> publish(
            String actor, String capabilityId, String version, String changelog) {
        requireActor(actor);
        CapabilityDO capability = requireSkill(capabilityId);
        Optional<SkillDraftStore.DraftRow> draft = store.find(capabilityId);
        if (draft.isEmpty()) {
            if ("published".equals(capability.status())) {
                throw stateInvalid("已发布能力须先 revert 生成草稿基线再发布");
            }
            throw draftNotFound(capabilityId);
        }
        if ("retired".equals(capability.status())) {
            throw stateInvalid("已下架能力不可发布草稿");
        }
        if (version == null || !version.matches(SEMVER)) {
            throw new IllegalArgumentException("version 必填且须为语义化版本（如 1.2.0）");
        }
        String skillMd = new String(store.read(capabilityId, SKILL_MD), StandardCharsets.UTF_8);
        Frontmatter fm = parseFrontmatter(skillMd);
        // 发布闸（C4/D4）：与官方 LocalSkillLoader 同判据——name 与 description 缺一即跳过技能
        if (!fm.hasFrontmatter() || fm.name() == null || fm.name().isBlank()
                || fm.description() == null || fm.description().isBlank()) {
            throw skillMdInvalid("SKILL.md 缺 frontmatter 或 name/description 缺失");
        }
        List<CapabilityVersionDO> versions = capabilities.listVersions(capabilityId, false);
        for (CapabilityVersionDO row : versions) {
            if (version.equals(row.version())) {
                throw new ApiException(
                        ApiError.CAPABILITY_VERSION_EXISTS,
                        HttpStatus.CONFLICT,
                        "同版本已存在（HAZARD-05 版本不可变）：" + capabilityId + "@" + version);
            }
        }
        String latestVersion = versions.stream()
                .map(CapabilityVersionDO::version)
                .max(SkillDraftService::compareSemver)
                .orElse(null);
        if (latestVersion != null && compareSemver(version, latestVersion) <= 0) {
            throw new IllegalArgumentException(
                    "新版本必须严格大于当前最新版本 " + latestVersion + "（当前提交 " + version + "）");
        }
        // 展示名归属运营（V38）：制品清单写能力行既有 display_name，派生摘要取 frontmatter description
        String displayName = capability.displayName();
        Map<String, byte[]> extras = new LinkedHashMap<>();
        for (SkillDraftStore.FileEntry file : store.list(capabilityId)) {
            if (SKILL_MD.equals(file.path()) || MANIFEST.equals(file.path())) {
                continue;
            }
            extras.put(file.path(), store.read(capabilityId, file.path()));
        }
        byte[] packageBytes = packageBuilder.skill(
                capabilityId, version, displayName, fm.description(), capability.iconKey(), null,
                List.of(), skillMd, extras);
        CapabilityVersionDO uploaded = admin.uploadBytes(capabilityId, version, packageBytes);
        try {
            admin.publish(capabilityId, version);
        } catch (RuntimeException e) {
            capabilities.deleteVersion(capabilityId, version);
            throw e;
        }
        store.clear(capabilityId);
        audit.write(
                "admin.capability.skill.draft.published",
                "capability_version",
                capabilityId + "@" + version,
                null,
                Map.of(
                        "archive_sha256", uploaded.archiveSha256(),
                        "changelog", changelog == null ? "" : changelog));
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("capability_id", capabilityId);
        result.put("version", version);
        result.put("status", "published");
        result.put("scan_verdict", scanVerdict(uploaded.manifestJson()));
        result.put("archive_sha256", uploaded.archiveSha256());
        return result;
    }

    // ---- 内部 ----

    private void extractArchiveToWorkspace(String capabilityId, byte[] archive) {
        ParsedZip parsed;
        try {
            parsed = parseSkillZip(archive);
        } catch (ApiException e) {
            throw new IllegalStateException("已发布制品内容非法：" + e.getMessage(), e);
        }
        store.writeImported(capabilityId, SKILL_MD, parsed.skillMd().getBytes(StandardCharsets.UTF_8));
        for (ZipFile file : parsed.files()) {
            if (MANIFEST.equals(file.path())) {
                continue; // 包清单不是技能内容，不进工作区
            }
            store.writeImported(capabilityId, file.path(), file.content());
        }
    }

    /**
     * zip 解析：两遍读取（先路径校验与共同顶层目录探测，再取内容）；条目路径拒穿越/绝对路径，
     * 符号链接按中央目录外部属性拒绝；SKILL.md 取首个 basename 命中（AC 口径），存根目录。
     */
    private ParsedZip parseSkillZip(byte[] bytes) {
        Map<String, Long> attributes;
        try {
            attributes = ArtifactScanner.externalAttributesByEntry(bytes);
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException("技能包 zip 结构无法解析：" + e.getMessage());
        }
        List<String> paths = new ArrayList<>();
        try (ZipInputStream zip = new ZipInputStream(new java.io.ByteArrayInputStream(bytes))) {
            ZipEntry entry;
            int count = 0;
            while ((entry = zip.getNextEntry()) != null) {
                count++;
                if (count > MAX_ENTRIES) {
                    throw new IllegalArgumentException("技能包条目数超过阈值：" + MAX_ENTRIES);
                }
                if (entry.isDirectory()) {
                    continue;
                }
                String name = entry.getName().replace('\\', '/');
                if (name.startsWith("/") || name.contains("..")) {
                    throw pathInvalid("技能包含越界路径条目：" + entry.getName());
                }
                long external = attributes.getOrDefault(entry.getName(), 0L);
                if (((external >>> 16) & 0xF000) == 0xA000L) {
                    throw new ApiException(
                            ApiError.CAPABILITY_SYMLINK_FOUND,
                            HttpStatus.BAD_REQUEST,
                            "技能包含符号链接，拒绝导入：" + entry.getName());
                }
                paths.add(name);
            }
        } catch (IOException e) {
            throw new IllegalArgumentException("技能包 zip 结构无法解析：" + e.getMessage());
        }
        String commonPrefix = detectCommonTopPrefix(paths);
        String skillMd = null;
        long totalBytes = 0;
        List<ZipFile> files = new ArrayList<>();
        try (ZipInputStream zip = new ZipInputStream(new java.io.ByteArrayInputStream(bytes))) {
            ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                if (entry.isDirectory()) {
                    continue;
                }
                byte[] content = readBounded(zip);
                totalBytes += content.length;
                if (totalBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) {
                    throw new IllegalArgumentException("技能包解压尺寸超过阈值（200MB）");
                }
                String name = entry.getName().replace('\\', '/');
                if (commonPrefix != null) {
                    name = name.substring(commonPrefix.length());
                }
                int lastSlash = name.lastIndexOf('/');
                String baseName = lastSlash >= 0 ? name.substring(lastSlash + 1) : name;
                if (baseName.isEmpty()) {
                    continue;
                }
                if (SKILL_MD.equals(baseName)) {
                    if (skillMd == null) {
                        skillMd = new String(content, StandardCharsets.UTF_8);
                    }
                } else {
                    files.add(new ZipFile(name, content));
                }
            }
        } catch (IOException e) {
            throw new IllegalArgumentException("技能包 zip 结构无法解析：" + e.getMessage());
        }
        if (skillMd == null) {
            throw skillMdInvalid("技能包必须包含 SKILL.md");
        }
        return new ParsedZip(skillMd, files);
    }

    /** 所有条目共享同一顶层包装目录时返回前缀（含尾 '/'），否则 null（照 AC SkillZipParser 判定）。 */
    private static String detectCommonTopPrefix(List<String> entryPaths) {
        if (entryPaths.size() < 2) {
            return null;
        }
        String first = entryPaths.get(0);
        int firstSlash = first.indexOf('/');
        if (firstSlash < 0) {
            return null;
        }
        String prefix = first.substring(0, firstSlash + 1);
        for (String path : entryPaths) {
            if (!path.startsWith(prefix)) {
                return null;
            }
        }
        return prefix;
    }

    private static byte[] readBounded(ZipInputStream zip) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        int read;
        while ((read = zip.read(buffer)) > 0) {
            if (out.size() + read > MAX_ENTRY_BYTES) {
                throw new IllegalArgumentException("技能包单文件解压超过 100MB 上限");
            }
            out.write(buffer, 0, read);
        }
        return out.toByteArray();
    }

    private void insertCapabilityRow(
            String capabilityId, String declaredName, String displayName, String summary,
            String categoryCode, String iconKey) {
        CapabilityDO row = new CapabilityDO(
                capabilityId, "skill", MANUAL_PUBLISHER, displayName, summary, "draft",
                "manual", null, null, null, null, null, Timestamp.from(clock.now()), iconKey,
                firstNonBlank(declaredName, displayName), null);
        try {
            capabilities.insertCapability(row);
        } catch (DuplicateKeyException e) {
            throw new ApiException(
                    ApiError.CAPABILITY_EXTERNAL_DUPLICATE,
                    HttpStatus.CONFLICT,
                    "名称已存在（同类型/发布者/展示名唯一，重复创建拒绝覆盖）：" + displayName);
        }
        if (categoryCode != null) {
            capabilities.updateCapabilityInfo(capabilityId, displayName, categoryCode);
        }
    }

    /** 声明名上限（V38；与 ArtifactScanner 同锚，超长拒绝而非落库触发 500）。 */
    private static void requireDeclaredNameLimit(Frontmatter fm) {
        String name = trimToNull(fm.name());
        if (name != null && name.length() > MAX_DECLARED_NAME_LENGTH) {
            throw skillMdInvalid("SKILL.md name 超长（须 ≤128 字符）");
        }
    }

    private static void requireFrontmatterNameLimits(Frontmatter fm) {
        requireDeclaredNameLimit(fm);
        String display = trimToNull(fm.displayName());
        if (display != null && display.length() > MAX_DECLARED_NAME_LENGTH) {
            throw skillMdInvalid("SKILL.md display-name 超长（须 ≤128 字符）");
        }
    }

    private void requireDraftWorkspace(CapabilityDO capability) {
        if (store.find(capability.capabilityId()).isPresent()) {
            return;
        }
        if ("published".equals(capability.status())) {
            throw stateInvalid("已发布能力须先 revert 生成草稿基线再编辑");
        }
        throw draftNotFound(capability.capabilityId());
    }

    private CapabilityDO requireSkill(String capabilityId) {
        CapabilityDO row = capabilities.findCapability(capabilityId)
                .orElseThrow(() -> capabilityNotFound(capabilityId));
        if (!"skill".equals(row.kind())) {
            throw new ApiException(
                    ApiError.CAPABILITY_NOT_FOUND, HttpStatus.NOT_FOUND, "不是技能能力：" + capabilityId);
        }
        return row;
    }

    private Map<String, Object> createdView(
            String capabilityId, String displayName, String summary, String categoryCode,
            String iconKey) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("capability_id", capabilityId);
        view.put("kind", "skill");
        view.put("publisher", MANUAL_PUBLISHER);
        view.put("display_name", displayName);
        view.put("summary", summary);
        view.put("status", "draft");
        view.put("icon_key", iconKey);
        view.put("category_code", categoryCode);
        view.put("has_draft", true);
        return view;
    }

    private Map<String, Object> revertView(CapabilityDO capability, String baseVersion) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("capability_id", capability.capabilityId());
        view.put("status", capability.status());
        view.put("base_version", baseVersion);
        view.put("has_draft", true);
        return view;
    }

    private String scanVerdict(String manifestJson) {
        try {
            JsonNode node = mapper.readTree(manifestJson).path("uwork_scan").path("verdict");
            return node.isTextual() ? node.asString() : "structural-pass";
        } catch (Exception e) {
            return "structural-pass";
        }
    }

    private static byte[] readMultipart(MultipartFile file) {
        try {
            return file == null ? new byte[0] : file.getBytes();
        } catch (IOException e) {
            throw new IllegalArgumentException("技能包读取失败：" + e.getMessage());
        }
    }

    private static String normalizeCategory(String categoryCode) {
        return trimToNull(categoryCode);
    }

    private static void requireActor(String actor) {
        if (actor == null || actor.isBlank()) {
            throw new IllegalArgumentException("操作人不能为空");
        }
    }

    private static String trimToNull(String value) {
        if (value == null) {
            return null;
        }
        String trimmed = value.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }

    private static String firstNonBlank(String... values) {
        for (String value : values) {
            String trimmed = trimToNull(value);
            if (trimmed != null) {
                return trimmed;
            }
        }
        return null;
    }

    /** 占位 SKILL.md（照 AC SkillDraftService:1080-1095）。
     * description 恒生成非空文本（发布闸 C4 要求），空白时写入补充提示占位。 */
    static String placeholderSkillMd(String displayName, String description) {
        String resolvedDescription = description != null && !description.isBlank()
                ? description : "请补充本技能的用途说明";
        StringBuilder sb = new StringBuilder();
        sb.append("---\n");
        sb.append("name: my-skill\n");
        if (displayName != null && !displayName.isBlank()) {
            sb.append("display-name: \"").append(displayName.replace("\"", "\\\"")).append("\"\n");
        }
        sb.append("description: \"").append(resolvedDescription.replace("\"", "\\\"")).append("\"\n");
        sb.append("---\n\n");
        sb.append("# my-skill\n\n");
        sb.append("## When to use this skill\n\n");
        sb.append("Describe when this skill should be used.\n");
        return sb.toString();
    }

    /**
     * SKILL.md frontmatter 解析（顶层 key: value、引号去壳、块标量折叠/保留；metadata 嵌套不消费）。
     * 未闭合或无起始 --- 视为无 frontmatter。
     */
    static Frontmatter parseFrontmatter(String raw) {
        if (raw == null) {
            return Frontmatter.empty();
        }
        String stripped = raw.stripLeading();
        if (!stripped.startsWith("---")) {
            return Frontmatter.empty();
        }
        String[] lines = stripped.split("\\r?\\n", -1);
        if (lines.length == 0 || !"---".equals(lines[0].strip())) {
            return Frontmatter.empty();
        }
        Map<String, String> values = new LinkedHashMap<>();
        int i = 1;
        boolean closed = false;
        while (i < lines.length) {
            String line = lines[i];
            if ("---".equals(line.strip())) {
                closed = true;
                break;
            }
            var matcher = FRONTMATTER_LINE.matcher(line);
            if (matcher.matches()) {
                String key = matcher.group(1);
                String value = matcher.group(2).trim();
                if ("|".equals(value) || "|-".equals(value) || ">".equals(value) || ">-".equals(value)) {
                    boolean folded = value.startsWith(">");
                    boolean chomp = value.endsWith("-");
                    List<String> block = new ArrayList<>();
                    i++;
                    while (i < lines.length && !"---".equals(lines[i].strip())
                            && (lines[i].isBlank() || lines[i].startsWith(" ") || lines[i].startsWith("\t"))) {
                        block.add(lines[i].isBlank() ? "" : lines[i].strip());
                        i++;
                    }
                    if (chomp) {
                        while (!block.isEmpty() && block.get(block.size() - 1).isEmpty()) {
                            block.remove(block.size() - 1);
                        }
                    }
                    values.put(key, folded
                            ? String.join(" ", block.stream().filter(s -> !s.isEmpty()).toList())
                            : String.join("\n", block));
                    continue;
                }
                values.put(key, stripQuotes(value));
            }
            i++;
        }
        if (!closed) {
            return Frontmatter.empty();
        }
        String displayName = values.containsKey("display-name")
                ? values.get("display-name") : values.get("displayName");
        return new Frontmatter(true, trimToNull(values.get("name")), trimToNull(displayName),
                trimToNull(values.get("description")));
    }

    private static String stripQuotes(String value) {
        if (value != null && value.length() >= 2) {
            char first = value.charAt(0);
            char last = value.charAt(value.length() - 1);
            if ((first == '"' && last == '"') || (first == '\'' && last == '\'')) {
                return value.substring(1, value.length() - 1);
            }
        }
        return value;
    }

    /** 简化 SemVer 比较：主版本数值段优先；同主版本时正式版>预发布，预发布段按字典序。 */
    static int compareSemver(String left, String right) {
        String[] leftParts = left.split("-", 2);
        String[] rightParts = right.split("-", 2);
        String[] leftCore = leftParts[0].split("\\.");
        String[] rightCore = rightParts[0].split("\\.");
        for (int i = 0; i < 3; i++) {
            int comparison = Integer.compare(
                    Integer.parseInt(leftCore[i]), Integer.parseInt(rightCore[i]));
            if (comparison != 0) {
                return comparison;
            }
        }
        boolean leftPre = leftParts.length > 1;
        boolean rightPre = rightParts.length > 1;
        if (leftPre != rightPre) {
            return leftPre ? -1 : 1;
        }
        if (!leftPre) {
            return 0;
        }
        String[] leftSegments = leftParts[1].split("\\.");
        String[] rightSegments = rightParts[1].split("\\.");
        for (int i = 0; i < Math.min(leftSegments.length, rightSegments.length); i++) {
            String leftSegment = leftSegments[i];
            String rightSegment = rightSegments[i];
            boolean leftNumeric = leftSegment.chars().allMatch(Character::isDigit);
            boolean rightNumeric = rightSegment.chars().allMatch(Character::isDigit);
            int comparison;
            if (leftNumeric && rightNumeric) {
                comparison = Integer.compare(
                        Integer.parseInt(leftSegment), Integer.parseInt(rightSegment));
            } else if (leftNumeric != rightNumeric) {
                comparison = leftNumeric ? -1 : 1;
            } else {
                comparison = leftSegment.compareTo(rightSegment);
            }
            if (comparison != 0) {
                return comparison;
            }
        }
        return Integer.compare(leftSegments.length, rightSegments.length);
    }

    private static ApiException capabilityNotFound(String capabilityId) {
        return new ApiException(
                ApiError.CAPABILITY_NOT_FOUND, HttpStatus.NOT_FOUND, "能力不存在：" + capabilityId);
    }

    private static ApiException draftNotFound(String capabilityId) {
        return new ApiException(
                ApiError.CAPABILITY_DRAFT_NOT_FOUND,
                HttpStatus.NOT_FOUND,
                "草稿工作区不存在：" + capabilityId);
    }

    private static ApiException stateInvalid(String detail) {
        return new ApiException(
                ApiError.CAPABILITY_DRAFT_STATE_INVALID, HttpStatus.CONFLICT, detail);
    }

    private static ApiException skillMdInvalid(String detail) {
        return new ApiException(
                ApiError.CAPABILITY_SKILL_MD_INVALID, HttpStatus.BAD_REQUEST, detail);
    }

    private static ApiException pathInvalid(String detail) {
        return new ApiException(
                ApiError.CAPABILITY_DRAFT_PATH_INVALID, HttpStatus.BAD_REQUEST, detail);
    }

    /** frontmatter 消费视图（hasFrontmatter=false 时其余字段为空）。 */
    record Frontmatter(boolean hasFrontmatter, String name, String displayName, String description) {

        static Frontmatter empty() {
            return new Frontmatter(false, null, null, null);
        }
    }

    /** zip 解析结果：SKILL.md 原文＋其余资源（相对路径原样保留）。 */
    private record ParsedZip(String skillMd, List<ZipFile> files) {}

    private record ZipFile(String path, byte[] content) {}
}