package com.uwork.server.catalog.service;

import com.uwork.server.catalog.dao.CapabilityRepository;
import com.uwork.server.catalog.dto.CapabilityExternalDtos;
import com.uwork.server.catalog.model.CapabilityDO;
import com.uwork.server.common.AuditPort;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.ShortId;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.sql.Timestamp;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 技能同步服务（§3.17「技能第三方同步」目标契约）：搜索/预览经服务端代理；
 * 同步＝下载外部包→CapabilityPackageBuilder 转换为 UWork 能力包→复用 uploadBytes 的
 * 扫描/签名/draft/审计链路。逐项独立事务，单项失败不中断整批；名称唯一冲突映射
 * CAPABILITY_EXTERNAL_DUPLICATE；上游无有效 SemVer 时首次同步回退 1.0.0（warning），非法版本号拒绝改写。
 * 重复同步（2026-12-04 D2）：同来源已存在不拒绝——上游新版本新增草稿版本，无新版本刷新元数据
 * （图标/许可/上游版本/最近同步时间）；运营维护的展示字段与批次分类不被覆盖。
 * 首次入库闸（2026-12-04 D4/C5）：summary 取 SKILL.md frontmatter description；缺 frontmatter 或
 * 缺 description 拒入库（CAPABILITY_EXTERNAL_ITEM_UNSUPPORTED）；refresh 路径不受本闸影响。
 * 批次分类（categories）：单选、整批先校验再执行（非法分类不触达上游），只对成功项落库。
 * 图标与资源（2026-12-02 D4/D8；2026-12-04 D1）：搜索阶段逐条取图登记本地资产（V16 映射去重），
 * 同步优先复用同 source+external_id 已登记键；未命中再下载上游图标落注册表并写
 * capability.json.icon_key（能力级 icon_key 同写；缺失/失败仅 warning 不阻断）；上游包内资源按
 * 扩展名白名单保留入 extraFiles（与 zip 导入同口径，剥单层包装目录）。
 */
@Service
public class CapabilitySyncService {

    private static final int MAX_BATCH = 20;
    private static final String SEMVER = "[0-9]+\\.[0-9]+\\.[0-9]+(-[0-9A-Za-z.-]+)?";
    private static final String FALLBACK_VERSION = "1.0.0";

    private final SkillMarketGateway gateway;
    private final CapabilityRepository capabilities;
    private final CapabilityPackageBuilder packageBuilder;
    private final CapabilityAdminService admin;
    private final CapabilityImportIdempotencyService idempotency;
    private final TransactionTemplate tx;
    private final AuditPort audit;
    private final ClockHolder clock;
    private final CapabilityCategoryService categories;
    private final ExternalIconService externalIcons;
    private final SourceHttpClient sourceHttp;
    private final SkillDraftStore drafts;

    public CapabilitySyncService(
            SkillMarketGateway gateway,
            CapabilityRepository capabilities,
            CapabilityPackageBuilder packageBuilder,
            CapabilityAdminService admin,
            CapabilityImportIdempotencyService idempotency,
            TransactionTemplate tx,
            AuditPort audit,
            ClockHolder clock,
            CapabilityCategoryService categories,
            ExternalIconService externalIcons,
            SourceHttpClient sourceHttp,
            SkillDraftStore drafts) {
        this.gateway = gateway;
        this.capabilities = capabilities;
        this.packageBuilder = packageBuilder;
        this.admin = admin;
        this.idempotency = idempotency;
        this.tx = tx;
        this.audit = audit;
        this.clock = clock;
        this.categories = categories;
        this.externalIcons = externalIcons;
        this.sourceHttp = sourceHttp;
        this.drafts = drafts;
    }

    /**
     * 搜索（服务端代理；返回本地 icon_key 而非远程图片；exists＝本库同来源 external_id 已存在）。
     * 图标（2026-12-04 D1）：逐条取上游地址下载→注册本地资产→回 icon_key；同 source+external_id
     * 已登记则复用；取图失败/无图/超时不阻断搜索（条目 icon_key 为 null，前端回退类型默认）。
     */
    public CapabilityExternalDtos.ExternalSearchResult search(String source, String keyword, int page) {
        CapabilityExternalDtos.ExternalSearchResult result = gateway.search(source, keyword, page);
        Set<String> existing = capabilities.listSourceExternalIds(result.source());
        Map<String, String> iconKeys = externalIcons.resolveForSearch(
                result.source(),
                result.items().stream()
                        .map(item -> new ExternalIconService.IconCandidate(
                                item.external_id(), item.icon_url()))
                        .toList());
        List<CapabilityExternalDtos.ExternalSkillItem> annotated = new ArrayList<>();
        for (var item : result.items()) {
            annotated.add(new CapabilityExternalDtos.ExternalSkillItem(
                    item.source(), item.external_id(), item.display_name(), item.publisher(),
                    item.version(), item.summary(), item.license(),
                    iconKeys.getOrDefault(item.external_id(), item.icon_key()),
                    existing.contains(item.external_id()), item.downloads(),
                    item.has_upstream_icon(), item.icon_url()));
        }
        return new CapabilityExternalDtos.ExternalSearchResult(
                result.source(), result.keyword(), result.page(), result.total(), annotated);
    }

    /** 预览（SKILL.md 原文由前端净化后渲染）。 */
    public CapabilityExternalDtos.ExternalSkillPreview preview(String source, String externalId) {
        return gateway.preview(source, externalId);
    }

    /**
     * 批量同步（Idempotency-Key 必填，单批 ≤20；幂等服务包整批，逐项独立事务）。
     * 批次分类（categories）单选且整批先校验：非法分类在触达上游前整批拒绝；
     * 合法分类只对成功项落库（失败项无能力行）。响应逐项 success/error；行状态按整批结果声明
     * succeeded/partial/failed。
     */
    public Map<String, Object> sync(
            String actorAccountId,
            String idempotencyKey,
            String source,
            List<Map<String, Object>> items,
            List<String> categories) {
        if (idempotencyKey == null || idempotencyKey.isBlank()) {
            throw new IllegalArgumentException("Idempotency-Key 必填");
        }
        if (items == null || items.isEmpty()) {
            throw new IllegalArgumentException("同步清单不能为空");
        }
        if (items.size() > MAX_BATCH) {
            throw new IllegalArgumentException("单批同步最多 " + MAX_BATCH + " 项");
        }
        String batchCategory = resolveBatchCategory(categories);
        Map<String, Object> request = new LinkedHashMap<>();
        request.put("source", source);
        request.put("items", items);
        request.put("categories", batchCategory == null ? List.of() : List.of(batchCategory));
        return idempotency.execute(actorAccountId, idempotencyKey, source, request,
                () -> doSync(source, items, batchCategory, actorAccountId), Map.class,
                result -> {
                    @SuppressWarnings("unchecked")
                    List<Map<String, Object>> rows =
                            (List<Map<String, Object>>) result.get("items");
                    long failed = rows.stream()
                            .filter(r -> !"succeeded".equals(r.get("status"))).count();
                    return failed == 0 ? "succeeded"
                            : failed == rows.size() ? "failed" : "partial";
                });
    }

    /**
     * 批次分类解析（§3.17 2026-12-02）：空＝未分类；多选拒 CAPABILITY_CATEGORY_INVALID；
     * 新选 code 按技能类型校验（存在＋published＋applies_to 覆盖）。
     */
    private String resolveBatchCategory(List<String> requested) {
        if (requested == null || requested.isEmpty()) {
            return null;
        }
        if (requested.size() > 1) {
            throw new ApiException(
                    ApiError.CAPABILITY_CATEGORY_INVALID,
                    HttpStatus.BAD_REQUEST,
                    "批次分类单选：一次同步只能选择一个分类");
        }
        String code = requested.get(0) == null ? null : requested.get(0).trim();
        if (code == null || code.isBlank()) {
            return null;
        }
        categories.validateSingle("skill", code, null);
        return code;
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> doSync(
            String source, List<Map<String, Object>> items, String batchCategory, String actor) {
        List<Map<String, Object>> rows = new ArrayList<>();
        for (Map<String, Object> item : items) {
            rows.add(syncItem(source, item, batchCategory, actor));
        }
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("source", source);
        result.put("items", rows);
        return result;
    }

    /**
     * 单项同步（独立事务；失败不中断整批，错误映射为逐项结果；分类仅成功项落库）。
     * 重复同步（2026-12-04 D2）：同来源已存在不再拒绝——上游新版本→新增草稿版本；
     * 无新版本→刷新元数据（图标/许可/上游版本/最近同步时间），运营维护的展示字段不被覆盖。
     */
    private Map<String, Object> syncItem(
            String source, Map<String, Object> item, String batchCategory, String actor) {
        String externalId = String.valueOf(item.getOrDefault("external_id", ""));
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("external_id", externalId);
        try {
            if (externalId.isBlank()) {
                throw new ApiException(ApiError.CAPABILITY_EXTERNAL_IMPORT_FAILED,
                        HttpStatus.BAD_REQUEST, "external_id 必填");
            }
            CapabilityExternalDtos.SkillPackage pkg = gateway.download(source, externalId);
            List<String> warnings = new ArrayList<>();
            // 版本口径：无有效 SemVer 视为上游未声明（首次同步回退 1.0.0；重复同步走元数据刷新）；
            // 非法非空版本拒绝，不静默改写
            String upstreamVersion = resolveUpstreamVersion(pkg);
            java.util.Optional<CapabilityDO> existing =
                    capabilities.findCapabilityBySource(source, externalId);
            if (existing.isPresent()) {
                return refreshKnownItem(
                        source, externalId, existing.get(), pkg, upstreamVersion, row, warnings);
            }
            String version = upstreamVersion == null ? FALLBACK_VERSION : upstreamVersion;
            if (upstreamVersion == null) {
                warnings.add("上游无有效版本，首次同步回退 " + FALLBACK_VERSION);
            }
            // 首次入库闸（C5/D4）：summary 取 frontmatter description；缺 frontmatter 或缺
            // description 拒入库（与官方 LocalSkillLoader 判据一致），逐条计入不中断整批
            SkillDraftService.Frontmatter fm = SkillDraftService.parseFrontmatter(pkg.skill_md());
            if (!fm.hasFrontmatter() || fm.description() == null || fm.description().isBlank()) {
                throw new ApiException(ApiError.CAPABILITY_EXTERNAL_ITEM_UNSUPPORTED,
                        HttpStatus.BAD_REQUEST, "SKILL.md 缺 description");
            }
            final String resolvedSummary = fm.description();
            // 图标（D4）：搜索阶段已登记则复用，否则下载字节（网络在事务外），注册随业务事务提交
            String cachedIconKey = externalIcons.findRegistered(source, externalId).orElse(null);
            byte[] iconBytes = cachedIconKey == null ? downloadIcon(source, externalId, warnings) : null;
            // 资源保留（D8）：白名单扩展名随包，与 zip 导入同口径
            Map<String, byte[]> extraFiles = syncResources(pkg.archive(), warnings);
            String capabilityId = ShortId.next();
            String displayName = item.get("display_name") != null
                    && !String.valueOf(item.get("display_name")).isBlank()
                    ? String.valueOf(item.get("display_name")) : pkg.display_name();
            final String resolvedVersion = version;
            final String resolvedDisplayName = displayName;
            final String reusedIconKey = cachedIconKey;
            tx.execute(status -> {
                // m4：图标注册纳入业务事务（业务回滚时行回滚＋文件经同步器删除）；
                // 校验拒绝/登记失败仅降级为 warning（图标可选，不阻断同步）
                String iconKey;
                if (reusedIconKey != null) {
                    iconKey = reusedIconKey;
                } else if (iconBytes == null) {
                    iconKey = null;
                } else {
                    try {
                        iconKey = externalIcons.registerImported(source, externalId, iconBytes);
                    } catch (RuntimeException e) {
                        iconKey = null;
                        warnings.add("上游图标登记失败，icon_key 缺省：" + e.getMessage());
                    }
                }
                byte[] packageBytes = packageBuilder.skill(
                        capabilityId,
                        resolvedVersion,
                        resolvedDisplayName,
                        resolvedSummary,
                        iconKey,
                        pkg.source(),
                        List.of(),
                        pkg.skill_md(),
                        extraFiles);
                insertCapabilityRow(source, pkg, resolvedDisplayName, resolvedSummary,
                        capabilityId, resolvedVersion, iconKey);
                admin.uploadBytes(capabilityId, resolvedVersion, packageBytes);
                // 批次分类只对成功项落库（失败项在下载/建行前已中断）
                if (batchCategory != null) {
                    capabilities.updateCapabilityInfo(
                            capabilityId, resolvedDisplayName, resolvedSummary, batchCategory);
                }
                // M4：同步资源进草稿工作区（编辑器首屏可见 SKILL.md＋resources/scripts）
                openDraftWorkspace(capabilityId, pkg, extraFiles, actor);
                return null;
            });
            Map<String, Object> auditAfter = new LinkedHashMap<>();
            auditAfter.put("source", source);
            auditAfter.put("external_id", externalId);
            auditAfter.put("version", version);
            if (batchCategory != null) {
                auditAfter.put("category_code", batchCategory);
            }
            audit.write(
                    "admin.capability.external.synced", "capability", capabilityId, null, auditAfter);
            row.put("status", "succeeded");
            row.put("result", "created");
            row.put("capability_id", capabilityId);
            row.put("version", version);
            if (!warnings.isEmpty()) {
                row.put("warning", String.join("；", warnings));
            }
            return row;
        } catch (ApiException e) {
            return failedRow(row, e.code(), e.getMessage());
        } catch (DuplicateKeyException e) {
            // 名称唯一键 (kind,publisher,display_name) 冲突（含并发首建同一来源）
            return failedRow(row, ApiError.CAPABILITY_EXTERNAL_DUPLICATE,
                    "名称已存在（同类型/发布者/展示名唯一）：" + externalId);
        } catch (RuntimeException e) {
            return failedRow(row, ApiError.CAPABILITY_EXTERNAL_IMPORT_FAILED,
                    "导入失败：" + e.getMessage());
        }
    }

    /** 上游版本归一：空白视为未声明（null）；非法非空版本拒绝，不静默改写。 */
    private static String resolveUpstreamVersion(CapabilityExternalDtos.SkillPackage pkg) {
        String version = pkg.version();
        if (version == null || version.isBlank()) {
            return null;
        }
        if (!version.matches(SEMVER)) {
            throw new ApiException(ApiError.CAPABILITY_EXTERNAL_IMPORT_FAILED,
                    HttpStatus.BAD_REQUEST, "上游版本非法且不静默改写：" + version);
        }
        return version;
    }

    /**
     * 已导入条目的重复同步（D2）：上游版本与已登记 upstream_version 不同且同版本行不存在
     * →按既有版本机制新增 draft 版本（携带刷新后的图标）；否则只刷新元数据。
     * display_name/summary/category_code 属运营维护展示字段，不在刷新面；批次分类也不覆盖。
     */
    private Map<String, Object> refreshKnownItem(
            String source,
            String externalId,
            CapabilityDO existing,
            CapabilityExternalDtos.SkillPackage pkg,
            String upstreamVersion,
            Map<String, Object> row,
            List<String> warnings) {
        String capabilityId = existing.capabilityId();
        boolean addVersion = upstreamVersion != null
                && !upstreamVersion.equals(existing.upstreamVersion())
                && !capabilities.versionExists(capabilityId, upstreamVersion);
        // 刷新恒重新取上游图标（上游非空才更新；内容同哈希时复用原键）
        byte[] iconBytes = refreshIconBytes(source, externalId, warnings);
        Map<String, byte[]> extraFiles = addVersion
                ? syncResources(pkg.archive(), warnings) : Map.of();
        java.util.concurrent.atomic.AtomicReference<String> resolvedIconKey =
                new java.util.concurrent.atomic.AtomicReference<>(existing.iconKey());
        final boolean versionAdded = addVersion;
        final String versionToAdd = upstreamVersion;
        tx.execute(status -> {
            String iconKey = existing.iconKey();
            if (iconBytes != null) {
                try {
                    iconKey = externalIcons.refresh(
                            source, externalId, existing.iconKey(), iconBytes);
                    resolvedIconKey.set(iconKey);
                } catch (RuntimeException e) {
                    // 上游图标非法/登记失败：保留原图标，仅 warning（不阻断刷新）
                    warnings.add("上游图标登记失败，保留原图标：" + e.getMessage());
                }
            }
            if (versionAdded) {
                // 展示字段不在刷新面：重建制品沿用既有 DB summary（运营维护值）
                byte[] packageBytes = packageBuilder.skill(
                        capabilityId,
                        versionToAdd,
                        existing.displayName(),
                        existing.summary(),
                        iconKey,
                        pkg.source(),
                        List.of(),
                        pkg.skill_md(),
                        extraFiles);
                admin.uploadBytes(capabilityId, versionToAdd, packageBytes);
            }
            capabilities.updateCapabilitySyncMeta(
                    capabilityId,
                    iconBytes == null ? null : iconKey,
                    pkg.license(),
                    versionToAdd);
            return null;
        });
        boolean iconChanged = iconBytes != null
                && !java.util.Objects.equals(resolvedIconKey.get(), existing.iconKey());
        boolean versionChanged = versionToAdd != null
                && !versionToAdd.equals(existing.upstreamVersion());
        boolean licenseChanged = pkg.license() != null && !pkg.license().isBlank()
                && !pkg.license().equals(existing.sourceLicense());
        String result = versionAdded ? "version_added"
                : (iconChanged || versionChanged || licenseChanged ? "refreshed" : "unchanged");
        Map<String, Object> auditAfter = new LinkedHashMap<>();
        auditAfter.put("source", source);
        auditAfter.put("external_id", externalId);
        auditAfter.put("result", result);
        if (versionAdded) {
            auditAfter.put("version", versionToAdd);
        }
        audit.write(versionAdded
                        ? "admin.capability.external.version_added"
                        : "admin.capability.external.refreshed",
                "capability", capabilityId, null, auditAfter);
        row.put("status", "succeeded");
        row.put("result", result);
        row.put("capability_id", capabilityId);
        String currentVersion = versionAdded ? versionToAdd : existing.upstreamVersion();
        if (currentVersion != null) {
            row.put("version", currentVersion);
        }
        if (!warnings.isEmpty()) {
            row.put("warning", String.join("；", warnings));
        }
        return row;
    }

    private void insertCapabilityRow(
            String source,
            CapabilityExternalDtos.SkillPackage pkg,
            String displayName,
            String summary,
            String capabilityId,
            String version,
            String iconKey) {
        CapabilityDO capability = new CapabilityDO(
                capabilityId,
                "skill",
                source,
                displayName,
                summary,
                "draft",
                source,
                pkg.external_id(),
                pkg.source().get("url") == null ? null : String.valueOf(pkg.source().get("url")),
                pkg.license(),
                version,
                Timestamp.from(clock.now()),
                Timestamp.from(clock.now()),
                iconKey);
        capabilities.insertCapability(capability);
    }

    /** 同步图标：取上游地址→下载字节（事务外）；缺失/失败仅 warning（D4；不阻断同步）。 */
    private byte[] downloadIcon(String source, String externalId, List<String> warnings) {
        String iconUrl;
        try {
            iconUrl = gateway.iconUrl(source, externalId);
        } catch (RuntimeException e) {
            warnings.add("上游图标取址失败，icon_key 缺省：" + e.getMessage());
            return null;
        }
        if (iconUrl == null || iconUrl.isBlank()) {
            warnings.add("上游无图标字段，icon_key 缺省");
            return null;
        }
        if (!isHttpUrl(iconUrl)) {
            warnings.add("上游图标地址非法（仅接受 http(s)），icon_key 缺省");
            return null;
        }
        try {
            return sourceHttp.getBytes(iconUrl);
        } catch (RuntimeException e) {
            warnings.add("上游图标下载失败，icon_key 缺省：" + e.getMessage());
            return null;
        }
    }

    /**
     * 刷新图标（D2 重复同步）：上游非空才更新；取址/下载失败保留原图标（warning）。
     * 与首次导入不同，上游无图标不算异常，不产生 warning。
     */
    private byte[] refreshIconBytes(String source, String externalId, List<String> warnings) {
        String iconUrl;
        try {
            iconUrl = gateway.iconUrl(source, externalId);
        } catch (RuntimeException e) {
            warnings.add("上游图标取址失败，保留原图标：" + e.getMessage());
            return null;
        }
        if (iconUrl == null || iconUrl.isBlank()) {
            return null;
        }
        if (!isHttpUrl(iconUrl)) {
            warnings.add("上游图标地址非法（仅接受 http(s)），保留原图标");
            return null;
        }
        try {
            return sourceHttp.getBytes(iconUrl);
        } catch (RuntimeException e) {
            warnings.add("上游图标下载失败，保留原图标：" + e.getMessage());
            return null;
        }
    }

    /**
     * 草稿工作区（M4）：同步成功后按技能草稿口径建工作区，写入 SKILL.md 与白名单资源，
     * 编辑器首屏可直接读取/编辑；事务回滚时补偿清空工作区文件（不留孤儿草稿）。
     */
    private void openDraftWorkspace(
            String capabilityId, CapabilityExternalDtos.SkillPackage pkg,
            Map<String, byte[]> extraFiles, String actor) {
        drafts.open(capabilityId, null, actor);
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(
                    new TransactionSynchronization() {
                        @Override
                        public void afterCompletion(int status) {
                            if (status == STATUS_ROLLED_BACK) {
                                drafts.clear(capabilityId);
                            }
                        }
                    });
        }
        if (pkg.skill_md() != null && !pkg.skill_md().isBlank()) {
            drafts.writeImported(capabilityId, "SKILL.md",
                    pkg.skill_md().getBytes(java.nio.charset.StandardCharsets.UTF_8));
        }
        for (Map.Entry<String, byte[]> entry : extraFiles.entrySet()) {
            drafts.writeImported(capabilityId, entry.getKey(), entry.getValue());
        }
    }

    /** 上游图标地址最小校验：仅 http(s) 且主机非空（上游来源即信任锚，与归档下载同口径）。 */
    static boolean isHttpUrl(String url) {
        String lower = url.toLowerCase(Locale.ROOT);
        if (!lower.startsWith("http://") && !lower.startsWith("https://")) {
            return false;
        }
        String rest = lower.substring(lower.indexOf("://") + 3);
        String host = rest.split("[/?#]", 2)[0].split(":", 2)[0];
        return !host.isBlank();
    }

    /**
     * 资源保留（D8）：从上游技能 zip 提取 SKILL.md 之外的白名单扩展名文件，剥单层包装目录，
     * 路径安全（拒 ..／绝对路径／反斜杠／深路径）；解析失败记 warning 返回空表（不阻断）。
     */
    static Map<String, byte[]> syncResources(byte[] archive, List<String> warnings) {
        Map<String, byte[]> files = new LinkedHashMap<>();
        try {
            String root = skillRoot(archive);
            if (root == null) {
                return files;
            }
            long total = 0;
            int entries = 0;
            try (ZipInputStream zip = new ZipInputStream(new ByteArrayInputStream(archive))) {
                ZipEntry entry;
                while ((entry = zip.getNextEntry()) != null) {
                    if (entry.isDirectory()) {
                        continue;
                    }
                    entries++;
                    if (entries > 10_000) {
                        throw new IOException("条目数超限");
                    }
                    String name = entry.getName();
                    if (!name.startsWith(root) || name.contains("\\") || name.startsWith("/")) {
                        continue;
                    }
                    String rel = name.substring(root.length());
                    if (rel.isBlank() || "SKILL.md".equals(rel) || !resourcePathSafe(rel)
                            || !resourceExtensionAllowed(rel)) {
                        continue;
                    }
                    ByteArrayOutputStream kept = new ByteArrayOutputStream();
                    byte[] chunk = new byte[8192];
                    int read;
                    while ((read = zip.read(chunk)) > 0) {
                        total += read;
                        if (total > 200L * 1024 * 1024) {
                            throw new IOException("解压体积超限");
                        }
                        kept.write(chunk, 0, read);
                    }
                    files.put(rel, kept.toByteArray());
                }
            }
        } catch (IOException | RuntimeException e) {
            warnings.add("上游包资源解析失败（仅保留 SKILL.md）：" + e.getMessage());
            return new LinkedHashMap<>();
        }
        return files;
    }

    /** 技能根前缀（最浅 SKILL.md 的目录前缀；无 SKILL.md 返回 null）。 */
    private static String skillRoot(byte[] archive) throws IOException {
        String root = null;
        int bestDepth = Integer.MAX_VALUE;
        try (ZipInputStream zip = new ZipInputStream(new ByteArrayInputStream(archive))) {
            ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                String name = entry.getName();
                if (!entry.isDirectory() && (name.equals("SKILL.md") || name.endsWith("/SKILL.md"))) {
                    int depth = name.split("/").length;
                    if (depth < bestDepth) {
                        bestDepth = depth;
                        root = name.equals("SKILL.md")
                                ? "" : name.substring(0, name.length() - "SKILL.md".length());
                    }
                }
            }
        }
        return root;
    }

    private static boolean resourcePathSafe(String rel) {
        String[] segments = rel.split("/");
        if (segments.length > 32) {
            return false;
        }
        for (String segment : segments) {
            if (segment.isEmpty() || ".".equals(segment) || "..".equals(segment)) {
                return false;
            }
        }
        return true;
    }

    /** 资源扩展名白名单（与 SkillDraftStore AC 口径同源：脚本/文档数据/静态资源）。 */
    private static boolean resourceExtensionAllowed(String rel) {
        String fileName = rel.substring(rel.lastIndexOf('/') + 1);
        int dot = fileName.lastIndexOf('.');
        String ext = dot >= 0 && dot < fileName.length() - 1
                ? fileName.substring(dot + 1).toLowerCase(Locale.ROOT) : "";
        return RESOURCE_EXTENSIONS.contains(ext);
    }

    private static final Set<String> RESOURCE_EXTENSIONS = Set.of(
            "py", "sh", "js", "ts", "sql", "r",
            "md", "txt", "json", "yaml", "yml", "csv", "xml", "html", "pdf",
            "png", "jpg", "jpeg", "gif", "svg", "webp", "ico", "css");

    private static Map<String, Object> failedRow(
            Map<String, Object> row, String errorCode, String message) {
        row.put("status", "failed");
        row.put("error_code", errorCode);
        row.put("error", message);
        return row;
    }
}
