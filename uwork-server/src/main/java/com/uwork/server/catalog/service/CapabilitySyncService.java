package com.uwork.server.catalog.service;

import com.uwork.server.catalog.dao.CapabilityRepository;
import com.uwork.server.catalog.dto.CapabilityExternalDtos;
import com.uwork.server.catalog.model.CapabilityDO;
import com.uwork.server.common.AuditPort;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.ShortId;
import java.sql.Timestamp;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 技能同步服务（§3.17「技能第三方同步」目标契约）：搜索/预览经服务端代理；
 * 同步＝下载外部包→CapabilityPackageBuilder 转换为 UWork 能力包→复用 uploadBytes 的
 * 扫描/签名/draft/审计链路。逐项独立事务，单项失败不中断整批；来源/名称唯一冲突映射
 * CAPABILITY_EXTERNAL_DUPLICATE；上游无有效 SemVer 时首次同步回退 1.0.0（warning），非法版本号拒绝改写。
 * 批次分类（categories）：单选、整批先校验再执行（非法分类不触达上游），只对成功项落库。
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

    public CapabilitySyncService(
            SkillMarketGateway gateway,
            CapabilityRepository capabilities,
            CapabilityPackageBuilder packageBuilder,
            CapabilityAdminService admin,
            CapabilityImportIdempotencyService idempotency,
            TransactionTemplate tx,
            AuditPort audit,
            ClockHolder clock,
            CapabilityCategoryService categories) {
        this.gateway = gateway;
        this.capabilities = capabilities;
        this.packageBuilder = packageBuilder;
        this.admin = admin;
        this.idempotency = idempotency;
        this.tx = tx;
        this.audit = audit;
        this.clock = clock;
        this.categories = categories;
    }

    /** 搜索（服务端代理；返回 icon_key 而非远程图片；exists＝本库同来源 external_id 已存在）。 */
    public CapabilityExternalDtos.ExternalSearchResult search(String source, String keyword, int page) {
        CapabilityExternalDtos.ExternalSearchResult result = gateway.search(source, keyword, page);
        Set<String> existing = capabilities.listSourceExternalIds(result.source());
        List<CapabilityExternalDtos.ExternalSkillItem> annotated = new ArrayList<>();
        for (var item : result.items()) {
            annotated.add(new CapabilityExternalDtos.ExternalSkillItem(
                    item.source(), item.external_id(), item.display_name(), item.publisher(),
                    item.version(), item.summary(), item.license(), item.icon_key(),
                    existing.contains(item.external_id()), item.downloads()));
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
                () -> doSync(source, items, batchCategory), Map.class,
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
            String source, List<Map<String, Object>> items, String batchCategory) {
        List<Map<String, Object>> rows = new ArrayList<>();
        for (Map<String, Object> item : items) {
            rows.add(syncItem(source, item, batchCategory));
        }
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("source", source);
        result.put("items", rows);
        return result;
    }

    /** 单项同步（独立事务；失败不中断整批，错误映射为逐项结果；分类仅成功项落库）。 */
    private Map<String, Object> syncItem(
            String source, Map<String, Object> item, String batchCategory) {
        String externalId = String.valueOf(item.getOrDefault("external_id", ""));
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("external_id", externalId);
        try {
            if (externalId.isBlank()) {
                throw new ApiException(ApiError.CAPABILITY_EXTERNAL_IMPORT_FAILED,
                        HttpStatus.BAD_REQUEST, "external_id 必填");
            }
            // 来源唯一：同来源 external_id 已存在则拒绝覆盖（§3.17 重复导入拒绝）
            if (capabilities.findCapabilityBySource(source, externalId).isPresent()) {
                throw new ApiException(ApiError.CAPABILITY_EXTERNAL_DUPLICATE,
                        HttpStatus.CONFLICT, "来源条目已存在：" + externalId);
            }
            CapabilityExternalDtos.SkillPackage pkg = gateway.download(source, externalId);
            // 版本口径：无有效 SemVer 回退 1.0.0（warning）；非法非空版本拒绝，不静默改写
            String version = pkg.version();
            String warning = null;
            if (version == null || version.isBlank()) {
                version = FALLBACK_VERSION;
                warning = "上游无有效版本，首次同步回退 " + FALLBACK_VERSION;
            } else if (!version.matches(SEMVER)) {
                throw new ApiException(ApiError.CAPABILITY_EXTERNAL_IMPORT_FAILED,
                        HttpStatus.BAD_REQUEST, "上游版本非法且不静默改写：" + version);
            }
            String capabilityId = ShortId.next();
            String displayName = item.get("display_name") != null
                    && !String.valueOf(item.get("display_name")).isBlank()
                    ? String.valueOf(item.get("display_name")) : pkg.display_name();
            final String resolvedVersion = version;
            final String resolvedDisplayName = displayName;
            final String resolvedSummary = pkg.skill_md() == null ? "" : firstLine(pkg.skill_md());
            byte[] packageBytes = packageBuilder.skill(
                    capabilityId,
                    resolvedVersion,
                    resolvedDisplayName,
                    pkg.icon_key(),
                    pkg.source(),
                    List.of(),
                    pkg.skill_md());
            tx.execute(status -> {
                insertCapabilityRow(source, pkg, resolvedDisplayName, resolvedSummary,
                        capabilityId, resolvedVersion);
                admin.uploadBytes(capabilityId, resolvedVersion, packageBytes);
                // 批次分类只对成功项落库（失败项在下载/建行前已中断）
                if (batchCategory != null) {
                    capabilities.updateCapabilityInfo(
                            capabilityId, resolvedDisplayName, resolvedSummary, batchCategory);
                }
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
            row.put("capability_id", capabilityId);
            row.put("version", version);
            if (warning != null) {
                row.put("warning", warning);
            }
            return row;
        } catch (ApiException e) {
            return failedRow(row, e.code(), e.getMessage());
        } catch (DuplicateKeyException e) {
            // 名称唯一键 (kind,publisher,display_name) 冲突 → 来源/名称重复
            return failedRow(row, ApiError.CAPABILITY_EXTERNAL_DUPLICATE,
                    "来源条目或名称已存在：" + externalId);
        } catch (RuntimeException e) {
            return failedRow(row, ApiError.CAPABILITY_EXTERNAL_IMPORT_FAILED,
                    "导入失败：" + e.getMessage());
        }
    }

    private void insertCapabilityRow(
            String source,
            CapabilityExternalDtos.SkillPackage pkg,
            String displayName,
            String summary,
            String capabilityId,
            String version) {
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
                Timestamp.from(clock.now()));
        capabilities.insertCapability(capability);
    }

    private static String firstLine(String markdown) {
        for (String line : markdown.split("\n")) {
            String trimmed = line.trim();
            if (!trimmed.isEmpty()) {
                return trimmed.replaceAll("^#+\\s*", "");
            }
        }
        return "";
    }

    private static Map<String, Object> failedRow(
            Map<String, Object> row, String errorCode, String message) {
        row.put("status", "failed");
        row.put("error_code", errorCode);
        row.put("error", message);
        return row;
    }
}
