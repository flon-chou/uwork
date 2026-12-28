package com.uwork.server.catalog.service;

import cn.hutool.crypto.digest.DigestUtil;
import com.uwork.server.catalog.dao.CapabilityRepository;
import com.uwork.server.catalog.storage.ArtifactStorage;
import com.uwork.server.common.AuditPort;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.catalog.model.CapabilityDO;
import com.uwork.server.catalog.model.CapabilityListRow;
import com.uwork.server.catalog.model.CapabilityVersionDO;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.ShortId;
import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.multipart.MultipartFile;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 制品上架流水线（US-PLT-02/03 后端）：建草稿→上传（落盘→sha256→解析三分类→结构校验→签名→draft 版本行）
 * →发布（HAZARD-05 版本不可变）→退役/下架（P-11：纯状态机操作，不删制品与版本行）。全部写操作落 operator 审计。
 */
@Service
public class CapabilityAdminService {

    private static final Set<String> KINDS = Set.of("skill", "connector", "plugin");
    private static final Set<String> CAPABILITY_STATUSES = Set.of("draft", "published", "retired");

    private final CapabilityRepository capabilities;

    /** 能力列表（T5 门面：控制器不直用仓库）。 */
    public java.util.List<CapabilityDO> listCapabilities(String kind) {
        return capabilities.listCapabilities(kind);
    }

    /**
     * 消费面市场能力行（§3.17 消费面下发分类，2026-12-25）：published 能力＋分类 code＋需授权标记；
     * 排序 latest＝created_at desc，与既有市场列表一致。
     */
    public java.util.List<CapabilityListRow> listMarketCapabilities(String kind) {
        return capabilities.listCapabilityRows(kind, "published", null, null, null, "latest");
    }

    /** 消费面单能力行（市场详情下发分类与需授权标记；未发布由调用方过滤）。 */
    public java.util.Optional<CapabilityListRow> findMarketCapability(String capabilityId) {
        return capabilities.findCapabilityListRow(capabilityId);
    }

    /** 消费面分类字典读面（§3.17，2026-12-25）：仅 published；kind 为空返回全部。 */
    public java.util.List<CapabilityCategoryService.CategoryRow> listPublishedCategories(String kind) {
        return categories.listPublished(kind);
    }

    /** 管理面能力列表：keyword/source/category/sort 筛选（sort 白名单校验后下推 SQL）。 */
    public java.util.List<CapabilityListRow> listCapabilities(
            String kind, String status, String keyword, String source, String category, String sort) {
        return capabilities.listCapabilityRows(kind, status, keyword, source, category, requireSort(sort));
    }

    /** 版本详情（T5 门面）。 */
    public java.util.Optional<CapabilityVersionDO> findVersion(String capabilityId, String version) {
        return capabilities.findVersion(capabilityId, version);
    }

    /** 能力详情（T5 门面）。 */
    public java.util.Optional<CapabilityDO> findCapability(String capabilityId) {
        return capabilities.findCapability(capabilityId);
    }

    /** 版本列表（T5 门面：控制器不直用仓库；publishedOnly 仅供市场视图过滤）。 */
    public java.util.List<CapabilityVersionDO> listVersions(String capabilityId, boolean publishedOnly) {
        return capabilities.listVersions(capabilityId, publishedOnly);
    }

    /** 已发布能力 ID 集合（T3 门面：控制器不直用仓库）。 */
    public java.util.Set<String> listPublishedCapabilityIds() {
        return capabilities.listCapabilities(null).stream()
                .filter(row -> "published".equals(row.status()))
                .map(row -> row.capabilityId())
                .collect(java.util.stream.Collectors.toSet());
    }

    private final org.springframework.transaction.support.TransactionTemplate tx;
    private final ArtifactStorage storage;
    private final ArtifactScanner scanner;
    private final ArtifactSigner signer;
    private final AuditPort audit;
    private final ClockHolder clock;
    private final ObjectMapper mapper;
    private final CapabilityCategoryService categories;
    private final CapabilityIconRegistry icons;
    private final SkillDraftStore drafts;

    public CapabilityAdminService(
            CapabilityRepository capabilities,
            org.springframework.transaction.support.TransactionTemplate tx,
            ArtifactStorage storage,
            ArtifactScanner scanner,
            ArtifactSigner signer,
            AuditPort audit,
            ClockHolder clock,
            ObjectMapper mapper,
            CapabilityCategoryService categories,
            CapabilityIconRegistry icons,
            SkillDraftStore drafts) {
        this.capabilities = capabilities;
        this.tx = tx;
        this.storage = storage;
        this.scanner = scanner;
        this.signer = signer;
        this.audit = audit;
        this.clock = clock;
        this.mapper = mapper;
        this.categories = categories;
        this.icons = icons;
        this.drafts = drafts;
    }

    public CapabilityDO create(String kind, String publisher, String displayName, String summary) {
        if (!KINDS.contains(kind)) {
            throw new IllegalArgumentException("kind 仅允许 skill/connector/plugin");
        }
        requireText(publisher, "publisher");
        requireText(displayName, "display_name");
        CapabilityDO row =
                new CapabilityDO(ShortId.next(), kind, publisher, displayName, summary, "draft",
                        "manual", null, null, null, null, null,
                        java.sql.Timestamp.from(clock.now()));
        capabilities.insertCapability(row);
        audit.write(
                "admin.capability.created",
                "capability",
                row.capabilityId(),
                null,
                Map.of("kind", kind, "publisher", publisher, "display_name", displayName));
        return row;
    }

    public CapabilityVersionDO uploadVersion(String capabilityId, String version, MultipartFile archive) {
        byte[] bytes;
        try {
            bytes = archive == null ? new byte[0] : archive.getBytes();
        } catch (IOException e) {
            throw new IllegalArgumentException("制品读取失败：" + e.getMessage());
        }
        return uploadBytes(capabilityId, version, bytes);
    }

    /**
     * 内部字节上传入口（T5 统一上传流水线）：与 multipart 上传共用扫描/签名/落盘/draft/审计链路。
     * 第三方同步转换后的包字节经此入口落 draft。
     */
    public CapabilityVersionDO uploadBytes(String capabilityId, String version, byte[] bytes) {
        CapabilityDO capability = requireCapability(capabilityId);
        if (version == null || !version.matches("[0-9]+\\.[0-9]+\\.[0-9]+(-[0-9A-Za-z.-]+)?")) {
            throw new IllegalArgumentException("version 必填且须为语义化版本（如 1.2.0）");
        }
        if (bytes == null || bytes.length == 0) {
            throw new IllegalArgumentException("制品 zip 不能为空");
        }
        String sha256 = DigestUtil.sha256Hex(bytes);
        // 三分类在扫描内（缺清单/字段非法/含符号链接；深路径与尺寸阈值按参数非法拒绝）
        ArtifactScanner.ScanResult scan = scanner.scan(bytes, capability.kind());
        verifyManifestIdentity(capability, version, scan.capabilityJson());
        String signature = signer.signDigest(sha256);
        // m1：落盘键经引用带出事务回调——commit 异常时回调已返回，仍需按同一键补偿
        java.util.concurrent.atomic.AtomicReference<String> storedArchive =
                new java.util.concurrent.atomic.AtomicReference<>();
        try {
            return tx.execute(status -> {
                // M3：上传与删除/发布共用能力行锁；锁内复核能力存在与版本唯一
                capabilities.findCapabilityForUpdate(capabilityId).orElseThrow(
                        () -> new ApiException(
                                ApiError.CAPABILITY_NOT_FOUND,
                                HttpStatus.NOT_FOUND,
                                "能力不存在（可能已被删除）：" + capabilityId));
                if (capabilities.versionExists(capabilityId, version)) {
                    throw new ApiException(
                            ApiError.CAPABILITY_VERSION_EXISTS,
                            HttpStatus.CONFLICT,
                            "同版本已存在（HAZARD-05 版本不可变）：" + capabilityId + "@" + version);
                }
                String archiveUrl;
                try {
                    // 落盘在锁内：同版本并发上传串行（不覆盖他事务已提交的归档）
                    archiveUrl = storage.put(capabilityId + "/" + version + "/" + sha256 + ".zip", bytes);
                } catch (RuntimeException e) {
                    throw new IllegalStateException("制品落盘失败：" + e.getMessage(), e);
                }
                storedArchive.set(archiveUrl);
                CapabilityVersionDO created =
                        new CapabilityVersionDO(
                                ShortId.next(),
                                capabilityId,
                                version,
                                sha256,
                                archiveUrl,
                                signature,
                                readPermissions(scan.capabilityJson()),
                                scan.capabilityJson(),
                                "draft",
                                null,
                                java.sql.Timestamp.from(clock.now()));
                capabilities.insertVersion(created);
                // 制品派生镜像回写（V38）：name 与派生 summary 随制品写入刷新，不触碰运营展示/覆盖字段
                if (scan.declaredName() != null || scan.derivedSummary() != null) {
                    capabilities.updateCapabilityDerived(
                            capabilityId, scan.declaredName(), scan.derivedSummary());
                }
                // 「需授权」标记随最近一次上传扫描更新（仅连接器；key_ref 清单任一非空）
                if ("connector".equals(capability.kind())) {
                    capabilities.updateRequiresCredential(capabilityId, scan.requiresCredential());
                }
                audit.write(
                        "admin.capability.version.uploaded",
                        "capability_version",
                        capabilityId + "@" + version,
                        null,
                        Map.of(
                                "archive_sha256", sha256,
                                "scan_verdict", "structural-pass",
                                "entry_count", scan.entryCount()));
                return created;
            });
        } catch (RuntimeException e) {
            // m1：外层恢复 commit 异常边界——回调内异常与提交失败都经此补偿；
            // 补偿前新事务锁能力行重读版本，仅确认未落库才删（提交结果不明时保留文件）
            compensateArchive(capabilityId, version, storedArchive.get());
            throw e;
        }
    }

    /** 上传身份校验：制品清单 capability_id/version/kind 须与目标一致，防错包落入他能力。 */
    private void verifyManifestIdentity(
            CapabilityDO capability, String version, String manifestJson) {
        JsonNode manifest;
        try {
            manifest = mapper.readTree(manifestJson);
        } catch (Exception e) {
            throw manifestInvalid("capability.json 不是合法 JSON");
        }
        if (!manifest.isObject()) {
            throw manifestInvalid("capability.json 必须是 JSON 对象");
        }
        String manifestId = textual(manifest, "capability_id");
        if (!capability.capabilityId().equals(manifestId)) {
            throw manifestInvalid("capability.json capability_id 与目标能力不一致：" + manifestId);
        }
        String manifestVersion = textual(manifest, "version");
        if (!version.equals(manifestVersion)) {
            throw manifestInvalid("capability.json version 与上传版本不一致：" + manifestVersion);
        }
        String manifestKind = textual(manifest, "kind");
        if (!capability.kind().equals(manifestKind)) {
            throw manifestInvalid("capability.json kind 与目标能力不一致：" + manifestKind);
        }
    }

    private static String textual(JsonNode root, String field) {
        JsonNode node = root.path(field);
        return node.isTextual() ? node.asString() : "";
    }

    private static ApiException manifestInvalid(String reason) {
        return new ApiException(
                ApiError.CAPABILITY_MANIFEST_INVALID, HttpStatus.BAD_REQUEST,
                "制品清单非法：" + reason);
    }

    /**
     * m1/FINAL M3：上传补偿（回调失败或 commit 失败后的归档清理）。
     * 在探针事务的能力行锁内完成「锁行→重读 versionExists→确认不存在即删」：删除发生在
     * ``versionExists=false`` 之后、行锁释放之前，并发同内容重传被同一把锁串行——不会在
     * 赢家提交后误删其归档；已落库（提交实际成功/他事务已提交）即保留文件；探针事务失败
     * 同样保留：宁可孤儿文件待对账，不误删已提交行引用的制品。
     */
    private void compensateArchive(String capabilityId, String version, String archiveUrl) {
        if (archiveUrl == null) {
            return;
        }
        try {
            tx.execute(status -> {
                capabilities.findCapabilityForUpdate(capabilityId);
                if (!capabilities.versionExists(capabilityId, version)) {
                    // FINAL M3：删除在探针事务内、行锁释放前完成（同内容重传被锁串行）
                    storage.delete(archiveUrl);
                }
                return null;
            });
        } catch (RuntimeException probeFailure) {
            // 探针/删除失败不掩盖原始错误（对账另行处理）
        }
    }

    /** 发布（T10 发布-2：合法前态 draft/retired→published；CAS 影响行数判定，冲突＝
     * PUBLISH_STATE_CONFLICT；版本状态/父实体状态/成功审计同事务）。 */
    public CapabilityVersionDO publish(String capabilityId, String version) {
        return tx.execute(status -> {
            // M3：发布先锁能力行（与删除/上传串行）；锁内重读版本避免陈旧前态
            capabilities.findCapabilityForUpdate(capabilityId).orElseThrow(
                    () -> new ApiException(
                            ApiError.CAPABILITY_NOT_FOUND,
                            HttpStatus.NOT_FOUND,
                            "能力不存在（可能已被删除）：" + capabilityId));
            CapabilityVersionDO row = requireVersion(capabilityId, version);
            int updated = capabilities.casVersionStatus(
                    capabilityId, version, java.util.List.of("draft", "retired"), "published");
            if (updated == 0) {
                throw new ApiException(
                        ApiError.PUBLISH_STATE_CONFLICT,
                        HttpStatus.CONFLICT,
                        "发布状态冲突（合法前态 draft/retired→published）：" + capabilityId + "@"
                                + version + "，当前 " + row.status());
            }
            // 能力整体随首个发布版本进入 published（下架 retired 保持，直至再发布）
            capabilities.findCapability(capabilityId)
                    .filter(c -> "draft".equals(c.status()))
                    .ifPresent(c -> capabilities.casCapabilityStatus(
                            capabilityId, java.util.List.of("draft"), "published"));
            audit.write(
                    "admin.capability.version.published",
                    "capability_version",
                    capabilityId + "@" + version,
                    Map.of("status", row.status()),
                    Map.of("status", "published", "archive_sha256", row.archiveSha256()));
            return requireVersion(capabilityId, version);
        });
    }

    /** 版本退役（T10：合法前态 published/draft→retired；CAS＋同事务审计）。 */
    public CapabilityVersionDO retireVersion(String capabilityId, String version) {
        requireCapability(capabilityId);
        CapabilityVersionDO row = requireVersion(capabilityId, version);
        return tx.execute(status -> {
            int updated = capabilities.casVersionStatus(
                    capabilityId, version, java.util.List.of("published", "draft"), "retired");
            if (updated == 0) {
                throw new ApiException(
                        ApiError.PUBLISH_STATE_CONFLICT,
                        HttpStatus.CONFLICT,
                        "退役状态冲突（retired 为终态）：" + capabilityId + "@" + version);
            }
            audit.write(
                    "admin.capability.version.retired",
                    "capability_version",
                    capabilityId + "@" + version,
                    Map.of("status", row.status()),
                    Map.of("status", "retired"));
            return requireVersion(capabilityId, version);
        });
    }

    /** 下架（T10：CAS draft/published→retired；版本行与制品文件不动，US-PLT-03；同事务审计）。 */
    public CapabilityDO retireCapability(String capabilityId) {
        CapabilityDO row = requireCapability(capabilityId);
        return tx.execute(status -> {
            int updated = capabilities.casCapabilityStatus(
                    capabilityId, java.util.List.of("draft", "published"), "retired");
            if (updated == 0) {
                throw new ApiException(
                        ApiError.PUBLISH_STATE_CONFLICT,
                        HttpStatus.CONFLICT,
                        "下架状态冲突（retired 为终态）：" + capabilityId);
            }
            audit.write(
                    "admin.capability.retired",
                    "capability",
                    capabilityId,
                    Map.of("status", row.status()),
                    Map.of("status", "retired", "note", "制品与版本行保留（审计需要）"));
            return requireCapability(capabilityId);
        });
    }

    /**
     * 可选图标键归一与校验（2026-12-04 R4 创建/导入/confirm 共用）：
     * 空白归一为 null（无图标）；非空须命中本地注册表，否则拒 CAPABILITY_ICON_KEY_INVALID。
     */
    public String requireOptionalIconKey(String iconKey) {
        String normalized = iconKey == null || iconKey.isBlank() ? null : iconKey.trim();
        if (normalized != null && !icons.isValid(normalized)) {
            throw new ApiException(
                    ApiError.CAPABILITY_ICON_KEY_INVALID,
                    HttpStatus.BAD_REQUEST,
                    "图标键不在本地注册表：" + normalized);
        }
        return normalized;
    }

    /** 编辑信息（V15 前口径：不带图标变更；既有调用与测试沿用；summary 视为携带）。 */
    public CapabilityDO updateInfo(
            String capabilityId, String displayName, String summary, String categoryCode) {
        return updateInfo(capabilityId, displayName, summary, categoryCode, true, false, null);
    }

    /**
     * 编辑信息（§3.17 PUT info；D5 2026-12-02；V38 2026-12-28）：运营面 display_name/category_code/
     * icon_key 与描述覆盖 summary_override；身份锚点（capability_id/kind/publisher/manifest）与派生
     * name/summary 禁改。summaryPresent=false（请求未携带 summary 键）＝保持既有覆盖不变；
     * 携带且空＝清除覆盖恢复自动派生；携带非空＝写覆盖。分类校验含存量豁免；
     * iconKeyPresent=false（请求未携带）＝不改图标；携带且空＝清除；携带值须命中本地注册表。
     */
    public CapabilityDO updateInfo(
            String capabilityId, String displayName, String summary, String categoryCode,
            boolean summaryPresent, boolean iconKeyPresent, String iconKey) {
        CapabilityDO existing = requireCapability(capabilityId);
        requireText(displayName, "display_name");
        String currentCategory = capabilities.findCapabilityInfo(capabilityId)
                .map(CapabilityRepository.CapabilityInfoRow::categoryCode)
                .orElse(null);
        String normalizedCategory =
                categoryCode == null || categoryCode.isBlank() ? null : categoryCode.trim();
        categories.validateSingle(existing.kind(), normalizedCategory, currentCategory);
        // 运营编辑写覆盖列（携带且空＝清除恢复自动派生；未携带＝保持既有覆盖），不直接改写派生 summary
        String normalizedOverride = summary == null || summary.isBlank() ? null : summary.trim();
        String normalizedName = displayName.trim();
        String normalizedIcon = null;
        if (iconKeyPresent) {
            normalizedIcon = iconKey == null || iconKey.isBlank() ? null : iconKey.trim();
            if (normalizedIcon != null && !icons.isValid(normalizedIcon)) {
                throw new ApiException(
                        ApiError.CAPABILITY_ICON_KEY_INVALID,
                        HttpStatus.BAD_REQUEST,
                        "图标键不在本地注册表：" + normalizedIcon);
            }
        }
        capabilities.updateCapabilityInfo(capabilityId, normalizedName, normalizedCategory);
        if (summaryPresent) {
            capabilities.updateCapabilityOverride(capabilityId, normalizedOverride);
        }
        if (iconKeyPresent) {
            capabilities.updateCapabilityIconKey(capabilityId, normalizedIcon);
        }
        Map<String, Object> before = new LinkedHashMap<>();
        before.put("display_name", existing.displayName());
        before.put("category_code", currentCategory == null ? "" : currentCategory);
        before.put("icon_key", existing.iconKey() == null ? "" : existing.iconKey());
        Map<String, Object> after = new LinkedHashMap<>();
        after.put("display_name", normalizedName);
        after.put("category_code", normalizedCategory == null ? "" : normalizedCategory);
        if (summaryPresent) {
            before.put("summary_override", existing.summaryOverride() == null ? "" : existing.summaryOverride());
            after.put("summary_override", normalizedOverride == null ? "" : normalizedOverride);
        }
        if (iconKeyPresent) {
            after.put("icon_key", normalizedIcon == null ? "" : normalizedIcon);
        }
        audit.write("admin.capability.info.updated", "capability", capabilityId, before, after);
        return requireCapability(capabilityId);
    }

    /**
     * 能力删除（§3.17 DELETE /capabilities/{id}，D3）：纯草稿或已下架（retired）可物理删除＝
     * 能力行＋版本行＋制品文件＋草稿工作区；含已发布状态须先下架，否则拒
     * CAPABILITY_DELETE_STATE_INVALID（409）。不触碰客户端已安装实体（设备级目录独立）；
     * 写元数据级审计（不含正文）。制品文件删除失败逐项 warning（行已删除，文件整理另行对账）。
     */
    public Map<String, Object> deleteCapability(String capabilityId) {
        // M3：能力行锁事务内完成 重读状态→列举版本→删行→审计（发布/上传同锁串行）；
        // 文件与草稿工作区在事务外清理，失败逐项 warning（行已删除，另行为对账）
        DeleteOutcome outcome = tx.execute(status -> {
            CapabilityDO row = capabilities.findCapabilityForUpdate(capabilityId).orElseThrow(
                    () -> new ApiException(
                            ApiError.CAPABILITY_NOT_FOUND,
                            HttpStatus.NOT_FOUND,
                            "能力不存在（可能已被删除）：" + capabilityId));
            if ("published".equals(row.status())) {
                throw new ApiException(
                        ApiError.CAPABILITY_DELETE_STATE_INVALID,
                        HttpStatus.CONFLICT,
                        "能力含已发布版本，须先下架（retired）再删除：" + capabilityId);
            }
            java.util.List<CapabilityVersionDO> versions =
                    capabilities.listVersions(capabilityId, false);
            capabilities.deleteVersions(capabilityId);
            capabilities.deleteCapabilityRow(capabilityId);
            Map<String, Object> before = new LinkedHashMap<>();
            before.put("kind", row.kind());
            before.put("publisher", row.publisher());
            before.put("display_name", row.displayName());
            before.put("status", row.status());
            before.put("versions", versions.size());
            audit.write("admin.capability.deleted", "capability", capabilityId, before,
                    Map.of("deleted", true));
            return new DeleteOutcome(versions);
        });
        java.util.List<String> warnings = new java.util.ArrayList<>();
        for (CapabilityVersionDO version : outcome.versions()) {
            try {
                storage.delete(version.archiveUrl());
            } catch (RuntimeException e) {
                warnings.add("制品删除失败（" + version.version() + "）：" + e.getMessage());
            }
        }
        try {
            drafts.clear(capabilityId);  // 草稿工作区目录＋草稿行（幂等）
        } catch (RuntimeException e) {
            warnings.add("草稿工作区清理失败：" + e.getMessage());
        }
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("capability_id", capabilityId);
        result.put("deleted", true);
        result.put("versions_deleted", outcome.versions().size());
        if (!warnings.isEmpty()) {
            result.put("warnings", warnings);
        }
        return result;
    }

    /** 删除持锁事务结果（行元数据＋版本清单；文件清理在事务外）。 */
    private record DeleteOutcome(java.util.List<CapabilityVersionDO> versions) {}

    public CapabilityDO requireCapability(String capabilityId) {
        return capabilities
                .findCapability(capabilityId)
                .orElseThrow(() -> new ApiException(
                        ApiError.CAPABILITY_NOT_FOUND, HttpStatus.NOT_FOUND, "能力不存在：" + capabilityId));
    }

    public CapabilityVersionDO requireVersion(String capabilityId, String version) {
        return capabilities
                .findVersion(capabilityId, version)
                .orElseThrow(() -> new ApiException(
                        ApiError.CAPABILITY_NOT_FOUND,
                        HttpStatus.NOT_FOUND,
                        "能力版本不存在：" + capabilityId + "@" + version));
    }

    public void requireStatus(String status) {
        if (status != null && !CAPABILITY_STATUSES.contains(status)) {
            throw new IllegalArgumentException("status 仅允许 draft/published/retired");
        }
    }

    /** 列表排序白名单（§3.17：latest|name；缺省 latest）。 */
    public String requireSort(String sort) {
        if (sort == null || sort.isBlank()) {
            return "latest";
        }
        if (!"latest".equals(sort) && !"name".equals(sort)) {
            throw new IllegalArgumentException("sort 仅允许 latest/name");
        }
        return sort;
    }

    private String readPermissions(String manifestJson) {
        try {
            JsonNode node = mapper.readTree(manifestJson).path("permissions");
            return node.isMissingNode() || node.isNull() ? "[]" : node.toString();
        } catch (Exception e) {
            return "[]";
        }
    }

    private static void requireText(String value, String field) {
        if (value == null || value.isBlank()) {
            throw new IllegalArgumentException(field + " 必填");
        }
    }
}
