package com.uwork.server.catalog.service;

import cn.hutool.json.JSONUtil;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.AuditPort;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.regex.Pattern;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;
import org.springframework.stereotype.Service;

/**
 * 能力分类字典应用服务（软件设计 §3.17，2026-12-02 登记；平台级三域共用）。
 *
 * <p>读面（listPublished）供市场侧栏与表单选择器消费；维护面（manage/create/update/delist/restore）
 * 由平台运营专属端点承载，operator 鉴权由 admin 拦截器收口、写操作落审计。逻辑下架不硬删：
 * unpublished 行仍可解名，存量持有 code 校验豁免。
 */
@Service
public class CapabilityCategoryService {

    /** kind 闭集（与 business_capability.kind 同口径）；applies_to 为其子集。 */
    private static final Set<String> KINDS = Set.of("skill", "connector", "plugin");

    /** code 稳定机器码：小写字母数字连字符（列宽 32）。 */
    private static final Pattern CODE_PATTERN = Pattern.compile("^[a-z0-9][a-z0-9-]{0,31}$");

    private final CapabilityCategoryStore store;
    private final AuditPort audit;

    public CapabilityCategoryService(CapabilityCategoryStore store, AuditPort audit) {
        this.store = store;
        this.audit = audit;
    }

    /** 字典行（referenceCount 仅维护面读面携带；新建/编辑/上下架响应为 null）。 */
    public record CategoryRow(
            String code,
            String label,
            String description,
            List<String> appliesTo,
            int sortOrder,
            String status,
            Long referenceCount) {}

    /** 字典读面：仅 published；kind 为空返回全部，否则按 applies_to 过滤。 */
    public List<CategoryRow> listPublished(String kind) {
        return store.listPublished(normalizeKind(kind));
    }

    /** 维护面读面：全量含 unpublished＋referenceCount（business_capability.category_code 计数）。 */
    public List<CategoryRow> manage() {
        return store.listAll();
    }

    /** 新建类别：code 唯一、显示名必填、applies_to 非空且为 kind 闭集子集；新行即 published。 */
    public CategoryRow create(
            String code, String label, String description, List<String> appliesTo, Integer sortOrder) {
        String normalizedCode = code == null ? null : code.trim();
        if (normalizedCode == null || !CODE_PATTERN.matcher(normalizedCode).matches()) {
            throw invalid("类别 code 须为小写字母数字连字符（1-32 位）");
        }
        if (store.findByCode(normalizedCode).isPresent()) {
            throw invalid("类别 code 已存在: " + normalizedCode);
        }
        CategoryRow row = new CategoryRow(
                normalizedCode,
                requireLabel(label),
                normalizeDescription(description),
                normalizeAppliesTo(appliesTo),
                sortOrder == null ? 0 : sortOrder,
                "published",
                null);
        store.insert(row);
        audit.write(
                "admin.capability_category.created",
                "capability_category",
                row.code(),
                null,
                auditView(row));
        return row;
    }

    /** 编辑展示元数据（code 以路径为准不可改，调用方在控制器层拒绝 code 变更）。 */
    public CategoryRow update(
            String code, String label, String description, List<String> appliesTo, Integer sortOrder) {
        CategoryRow existing = requireCategory(code);
        CategoryRow row = new CategoryRow(
                existing.code(),
                requireLabel(label),
                normalizeDescription(description),
                normalizeAppliesTo(appliesTo),
                sortOrder == null ? existing.sortOrder() : sortOrder,
                existing.status(),
                existing.referenceCount());
        store.updateMeta(row.code(), row.label(), row.description(), row.appliesTo(), row.sortOrder());
        audit.write(
                "admin.capability_category.updated",
                "capability_category",
                row.code(),
                auditView(existing),
                auditView(row));
        return row;
    }

    /** 逻辑下架（status=unpublished；禁硬删；存量持有 code 校验豁免，新选择不可用）。 */
    public CategoryRow delist(String code) {
        return setStatus(code, "unpublished", "admin.capability_category.delisted");
    }

    /** 恢复启用。 */
    public CategoryRow restore(String code) {
        return setStatus(code, "published", "admin.capability_category.restored");
    }

    /**
     * 分类单选校验（§3.17 终裁口径）：空放行＝未分类；新选 code 须存在＋published＋applies_to 覆盖
     * kind；与存量已持有 code 相同则豁免（字典下架不锁死存量）。单选 size≤1 由调用方 DTO 只收单值保证。
     */
    public void validateSingle(String kind, String code, String existingCode) {
        if (code == null || code.isBlank()) {
            return;
        }
        String normalizedKind = requireKind(kind);
        String normalizedCode = code.trim();
        if (normalizedCode.equals(existingCode)) {
            return;
        }
        CategoryRow row =
                store.findByCode(normalizedCode)
                        .orElseThrow(() -> invalid("分类不存在: " + normalizedCode));
        if (!"published".equals(row.status())) {
            throw invalid("分类已下架: " + normalizedCode);
        }
        if (!row.appliesTo().contains(normalizedKind)) {
            throw invalid("分类不适用于该能力类型: " + normalizedCode);
        }
    }

    private CategoryRow setStatus(String code, String status, String action) {
        CategoryRow existing = requireCategory(code);
        CategoryRow row = new CategoryRow(
                existing.code(),
                existing.label(),
                existing.description(),
                existing.appliesTo(),
                existing.sortOrder(),
                status,
                existing.referenceCount());
        store.updateStatus(row.code(), status);
        audit.write(action, "capability_category", row.code(), auditView(existing), auditView(row));
        return row;
    }

    private CategoryRow requireCategory(String code) {
        String normalizedCode = code == null ? null : code.trim();
        if (normalizedCode == null || normalizedCode.isBlank()) {
            throw invalid("类别 code 不能为空");
        }
        return store.findByCode(normalizedCode)
                .orElseThrow(() -> invalid("类别不存在: " + normalizedCode));
    }

    private static String normalizeKind(String kind) {
        if (kind == null || kind.isBlank()) {
            return null;
        }
        return requireKind(kind);
    }

    private static String requireKind(String kind) {
        String normalized = kind == null ? "" : kind.trim();
        if (!KINDS.contains(normalized)) {
            throw invalid("未知能力类型: " + normalized);
        }
        return normalized;
    }

    private static String requireLabel(String label) {
        if (label == null || label.isBlank()) {
            throw invalid("类别显示名不能为空");
        }
        String normalized = label.trim();
        if (normalized.length() > 64) {
            throw invalid("类别显示名过长（最多 64 字符）");
        }
        return normalized;
    }

    private static String normalizeDescription(String description) {
        if (description == null) {
            return null;
        }
        String normalized = description.trim();
        if (normalized.isEmpty()) {
            return null;
        }
        if (normalized.length() > 255) {
            throw invalid("类别判定口径过长（最多 255 字符）");
        }
        return normalized;
    }

    private static List<String> normalizeAppliesTo(List<String> appliesTo) {
        if (appliesTo == null || appliesTo.isEmpty()) {
            throw invalid("类别至少适用一种能力类型");
        }
        Set<String> normalized = new LinkedHashSet<>();
        for (String kind : appliesTo) {
            normalized.add(requireKind(kind));
        }
        return List.copyOf(normalized);
    }

    private static Map<String, Object> auditView(CategoryRow row) {
        if (row == null) {
            return null;
        }
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("code", row.code());
        view.put("label", row.label());
        view.put("applies_to", row.appliesTo());
        view.put("sort_order", row.sortOrder());
        view.put("status", row.status());
        return view;
    }

    private static ApiException invalid(String detail) {
        return new ApiException(ApiError.CAPABILITY_CATEGORY_INVALID, HttpStatus.BAD_REQUEST, detail);
    }
}

/** 分类字典持久化端口（单测注入内存夹具；Jdbc 实现见本文件尾部）。 */
interface CapabilityCategoryStore {

    Optional<CapabilityCategoryService.CategoryRow> findByCode(String code);

    List<CapabilityCategoryService.CategoryRow> listPublished(String kind);

    List<CapabilityCategoryService.CategoryRow> listAll();

    void insert(CapabilityCategoryService.CategoryRow row);

    void updateMeta(
            String code, String label, String description, List<String> appliesTo, int sortOrder);

    void updateStatus(String code, String status);
}

/** JdbcTemplate 实现：applies_to 列经 Hutool JSONUtil 读写；维护面读面带引用计数子查询。 */
@Repository
class JdbcCapabilityCategoryStore implements CapabilityCategoryStore {

    private static final String COLUMNS = "code, label, description, applies_to, sort_order, status";

    private static final RowMapper<CapabilityCategoryService.CategoryRow> MAPPER = (rs, i) ->
            new CapabilityCategoryService.CategoryRow(
                    rs.getString("code"),
                    rs.getString("label"),
                    rs.getString("description"),
                    JSONUtil.toList(rs.getString("applies_to"), String.class),
                    rs.getInt("sort_order"),
                    rs.getString("status"),
                    null);

    private static final RowMapper<CapabilityCategoryService.CategoryRow> MANAGE_MAPPER = (rs, i) ->
            new CapabilityCategoryService.CategoryRow(
                    rs.getString("code"),
                    rs.getString("label"),
                    rs.getString("description"),
                    JSONUtil.toList(rs.getString("applies_to"), String.class),
                    rs.getInt("sort_order"),
                    rs.getString("status"),
                    rs.getLong("reference_count"));

    private final JdbcTemplate jdbc;

    JdbcCapabilityCategoryStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public Optional<CapabilityCategoryService.CategoryRow> findByCode(String code) {
        return jdbc.query(
                        "SELECT " + COLUMNS + " FROM business_capability_category WHERE code = ?",
                        MAPPER,
                        code)
                .stream()
                .findFirst();
    }

    @Override
    public List<CapabilityCategoryService.CategoryRow> listPublished(String kind) {
        String sql = "SELECT " + COLUMNS + " FROM business_capability_category"
                + " WHERE status = 'published'"
                + (kind == null ? "" : " AND JSON_CONTAINS(applies_to, JSON_QUOTE(?))")
                + " ORDER BY sort_order, code";
        return kind == null ? jdbc.query(sql, MAPPER) : jdbc.query(sql, MAPPER, kind);
    }

    @Override
    public List<CapabilityCategoryService.CategoryRow> listAll() {
        return jdbc.query(
                "SELECT c.code, c.label, c.description, c.applies_to, c.sort_order, c.status,"
                        + " (SELECT COUNT(*) FROM business_capability b"
                        + " WHERE b.category_code = c.code) AS reference_count"
                        + " FROM business_capability_category c ORDER BY c.sort_order, c.code",
                MANAGE_MAPPER);
    }

    @Override
    public void insert(CapabilityCategoryService.CategoryRow row) {
        jdbc.update(
                "INSERT INTO business_capability_category"
                        + " (code, label, description, applies_to, sort_order, status)"
                        + " VALUES (?, ?, ?, ?, ?, ?)",
                row.code(),
                row.label(),
                row.description(),
                JSONUtil.toJsonStr(row.appliesTo()),
                row.sortOrder(),
                row.status());
    }

    @Override
    public void updateMeta(
            String code, String label, String description, List<String> appliesTo, int sortOrder) {
        jdbc.update(
                "UPDATE business_capability_category SET label = ?, description = ?,"
                        + " applies_to = ?, sort_order = ? WHERE code = ?",
                label,
                description,
                JSONUtil.toJsonStr(appliesTo),
                sortOrder,
                code);
    }

    @Override
    public void updateStatus(String code, String status) {
        jdbc.update(
                "UPDATE business_capability_category SET status = ? WHERE code = ?", status, code);
    }
}