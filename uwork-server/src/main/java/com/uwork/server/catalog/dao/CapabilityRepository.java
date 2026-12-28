package com.uwork.server.catalog.dao;

import com.uwork.server.catalog.model.CapabilityVersionDO;
import com.uwork.server.catalog.model.CapabilityDO;
import com.uwork.server.catalog.model.CapabilityListRow;
import java.sql.Timestamp;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business_capability / business_capability_version 读写（DDL 真源=软件设计 §2.7.1）。 */
@Repository
public class CapabilityRepository {

    /** 显式列映射（禁止 SELECT *）：与 V38 后 business_capability 列序一致（name/summary_override 尾列）。 */
    private static final org.springframework.jdbc.core.RowMapper<CapabilityDO> CAPABILITY_MAPPER =
            (rs, i) -> new CapabilityDO(
                    rs.getString("capability_id"),
                    rs.getString("kind"),
                    rs.getString("publisher"),
                    rs.getString("display_name"),
                    rs.getString("summary"),
                    rs.getString("status"),
                    rs.getString("source_type"),
                    rs.getString("source_external_id"),
                    rs.getString("source_url"),
                    rs.getString("source_license"),
                    rs.getString("upstream_version"),
                    rs.getTimestamp("last_synced_at"),
                    rs.getTimestamp("created_at"),
                    rs.getString("icon_key"),
                    rs.getString("name"),
                    rs.getString("summary_override"));

    private static final String CAPABILITY_COLUMNS =
            "capability_id, kind, publisher, display_name, summary, status, source_type,"
                    + " source_external_id, source_url, source_license, upstream_version,"
                    + " last_synced_at, created_at, icon_key, name, summary_override";

    private final JdbcTemplate jdbc;

    public CapabilityRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void insertCapability(CapabilityDO row) {
        jdbc.update(
                "INSERT INTO business_capability (capability_id, kind, publisher, display_name,"
                        + " summary, status, source_type, source_external_id, source_url,"
                        + " source_license, upstream_version, last_synced_at, icon_key, name,"
                        + " summary_override) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                row.capabilityId(),
                row.kind(),
                row.publisher(),
                row.displayName(),
                row.summary(),
                row.status(),
                row.sourceType(),
                row.sourceExternalId(),
                row.sourceUrl(),
                row.sourceLicense(),
                row.upstreamVersion(),
                row.lastSyncedAt(),
                row.iconKey(),
                row.name(),
                row.summaryOverride());
    }

    /**
     * 事务内锁定能力行（M3：发布/上传/删除统一锁；须在事务中调用，MySQL SELECT ... FOR UPDATE）。
     */
    public Optional<CapabilityDO> findCapabilityForUpdate(String capabilityId) {
        return jdbc.query(
                        "SELECT " + CAPABILITY_COLUMNS
                                + " FROM business_capability WHERE capability_id = ? FOR UPDATE",
                        CAPABILITY_MAPPER,
                        capabilityId)
                .stream()
                .findFirst();
    }

    public Optional<CapabilityDO> findCapability(String capabilityId) {
        return jdbc.query(
                        "SELECT " + CAPABILITY_COLUMNS
                                + " FROM business_capability WHERE capability_id = ?",
                        CAPABILITY_MAPPER,
                        capabilityId)
                .stream()
                .findFirst();
    }

    public List<CapabilityDO> listCapabilities(String kind) {
        return jdbc.query(
                "SELECT " + CAPABILITY_COLUMNS + " FROM business_capability"
                        + (kind == null || kind.isBlank() ? "" : " WHERE kind = ?")
                        + " ORDER BY created_at DESC, capability_id",
                CAPABILITY_MAPPER,
                kind == null || kind.isBlank() ? new Object[0] : new Object[] {kind});
    }

    /**
     * 管理面列表查询（§3.17：keyword 对 display_name/summary LIKE；source＝source_type；
     * category＝category_code，`unclassified` 哨兵＝IS NULL；sort latest＝created_at desc、name＝display_name asc）。
     */
    public List<CapabilityListRow> listCapabilityRows(
            String kind, String status, String keyword, String source, String category, String sort) {
        StringBuilder sql = new StringBuilder("SELECT " + CAPABILITY_COLUMNS
                + ", category_code, requires_credential FROM business_capability");
        List<String> conditions = new java.util.ArrayList<>();
        List<Object> args = new java.util.ArrayList<>();
        if (cn.hutool.core.util.StrUtil.isNotBlank(kind)) {
            conditions.add("kind = ?");
            args.add(kind);
        }
        if (cn.hutool.core.util.StrUtil.isNotBlank(status)) {
            conditions.add("status = ?");
            args.add(status);
        }
        if (cn.hutool.core.util.StrUtil.isNotBlank(keyword)) {
            conditions.add("(display_name LIKE ? OR summary LIKE ?)");
            String pattern = "%" + keyword.trim() + "%";
            args.add(pattern);
            args.add(pattern);
        }
        if (cn.hutool.core.util.StrUtil.isNotBlank(source)) {
            conditions.add("source_type = ?");
            args.add(source);
        }
        if (cn.hutool.core.util.StrUtil.isNotBlank(category)) {
            if ("unclassified".equals(category)) {
                conditions.add("category_code IS NULL");
            } else {
                conditions.add("category_code = ?");
                args.add(category);
            }
        }
        if (!conditions.isEmpty()) {
            sql.append(" WHERE ").append(String.join(" AND ", conditions));
        }
        sql.append("name".equals(sort)
                ? " ORDER BY display_name ASC, capability_id"
                : " ORDER BY created_at DESC, capability_id");
        return jdbc.query(
                sql.toString(),
                (rs, i) -> new CapabilityListRow(
                        CAPABILITY_MAPPER.mapRow(rs, i),
                        rs.getString("category_code"),
                        rs.getInt("requires_credential") != 0),
                args.toArray());
    }

    /** 「需授权」标记回写（连接器上传扫描后按 connector.json 的 key_ref 清单更新）。 */
    public int updateRequiresCredential(String capabilityId, boolean required) {
        return jdbc.update(
                "UPDATE business_capability SET requires_credential = ? WHERE capability_id = ?",
                required ? 1 : 0,
                capabilityId);
    }

    /**
     * 消费面能力行投影（能力＋分类＋需授权标记；单行读，§3.17 消费面下发分类）。
     * 与管理面列表投影同源，published 过滤在服务层做。
     */
    public Optional<CapabilityListRow> findCapabilityListRow(String capabilityId) {
        return jdbc.query(
                        "SELECT " + CAPABILITY_COLUMNS
                                + ", category_code, requires_credential FROM business_capability"
                                + " WHERE capability_id = ?",
                        (rs, i) -> new CapabilityListRow(
                                CAPABILITY_MAPPER.mapRow(rs, i),
                                rs.getString("category_code"),
                                rs.getInt("requires_credential") != 0),
                        capabilityId)
                .stream()
                .findFirst();
    }

    /** 能力行＋分类 code 联合投影（插件既有能力回带与编辑信息存量豁免共用）。 */
    public record CapabilityInfoRow(CapabilityDO capability, String categoryCode) {}

    public Optional<CapabilityInfoRow> findCapabilityInfo(String capabilityId) {
        return jdbc.query(
                        "SELECT " + CAPABILITY_COLUMNS + ", category_code FROM business_capability"
                                + " WHERE capability_id = ?",
                        (rs, i) -> new CapabilityInfoRow(
                                CAPABILITY_MAPPER.mapRow(rs, i), rs.getString("category_code")),
                        capabilityId)
                .stream()
                .findFirst();
    }

    /**
     * 能力级运营展示列更新（编辑信息与插件确认合并共用）：仅 display_name/category_code；
     * 身份锚点、派生 name/summary 与运营覆盖 summary_override 不在本更新面。
     */
    public int updateCapabilityInfo(
            String capabilityId, String displayName, String categoryCode) {
        return jdbc.update(
                "UPDATE business_capability SET display_name = ?, category_code = ?"
                        + " WHERE capability_id = ?",
                displayName,
                categoryCode,
                capabilityId);
    }

    /**
     * 制品派生镜像刷新（V38）：name/派生 summary 随制品写入必定刷新（镜像语义，非合并）；
     * name 缺省回退 display_name，summary 允许写 NULL（制品无描述即清空派生）；
     * 不触碰运营维护的 display_name/summary_override/category/icon。
     */
    public int updateCapabilityDerived(String capabilityId, String name, String summary) {
        return jdbc.update(
                "UPDATE business_capability SET name = COALESCE(?, display_name),"
                        + " summary = ? WHERE capability_id = ?",
                name, summary, capabilityId);
    }

    /** 运营描述覆盖（V38）：override 为 null＝清除覆盖恢复自动派生；空串由服务层归一为 null。 */
    public int updateCapabilityOverride(String capabilityId, String override) {
        return jdbc.update(
                "UPDATE business_capability SET summary_override = ? WHERE capability_id = ?",
                override, capabilityId);
    }

    /** 能力级图标键更新（V15；空值＝清除）。 */
    public int updateCapabilityIconKey(String capabilityId, String iconKey) {
        return jdbc.update(
                "UPDATE business_capability SET icon_key = ? WHERE capability_id = ?",
                iconKey, capabilityId);
    }

    /** 图标资产注册行（V15；V17 起资产本体 base64 入库，不落盘）。 */
    public record CapabilityIconRow(
            String iconKey, String contentBase64, String contentType, int byteSize,
            String sha256, String origin, Timestamp createdAt) {}

    public void insertIcon(CapabilityIconRow row) {
        jdbc.update(
                "INSERT INTO business_capability_icon (icon_key, content_base64, content_type,"
                        + " byte_size, sha256, origin) VALUES (?, ?, ?, ?, ?, ?)",
                row.iconKey(), row.contentBase64(), row.contentType(), row.byteSize(),
                row.sha256(), row.origin());
    }

    public Optional<CapabilityIconRow> findIcon(String iconKey) {
        return jdbc.query(
                        "SELECT icon_key, content_base64, content_type, byte_size, sha256,"
                                + " origin, created_at FROM business_capability_icon"
                                + " WHERE icon_key = ?",
                        (rs, i) -> new CapabilityIconRow(
                                rs.getString("icon_key"), rs.getString("content_base64"),
                                rs.getString("content_type"), rs.getInt("byte_size"),
                                rs.getString("sha256"), rs.getString("origin"),
                                rs.getTimestamp("created_at")),
                        iconKey)
                .stream()
                .findFirst();
    }

    public boolean iconExists(String iconKey) {
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability_icon WHERE icon_key = ?",
                Integer.class, iconKey);
        return count != null && count > 0;
    }

    /** 已注册图标键全集（注册表读面；品牌键在 CapabilityIconRegistry 侧并集）。 */
    public java.util.Set<String> listIconKeys() {
        return new java.util.HashSet<>(jdbc.queryForList(
                "SELECT icon_key FROM business_capability_icon", String.class));
    }

    /**
     * 已发布消费面是否引用该图标（资产读取面访问控制，§3.17/§5.4）：
     * 能力级 icon_key 命中已发布能力，或已发布版本 capability_json（manifest 列）的
     * icon_key 命中（展示解析第二层）。
     */
    public boolean hasPublishedIconReference(String iconKey) {
        Integer capabilityLevel = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability"
                        + " WHERE icon_key = ? AND status = 'published'",
                Integer.class, iconKey);
        if (capabilityLevel != null && capabilityLevel > 0) {
            return true;
        }
        Integer versionLevel = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability_version v"
                        + " JOIN business_capability c ON c.capability_id = v.capability_id"
                        + " WHERE v.status = 'published' AND c.status = 'published'"
                        + " AND JSON_UNQUOTE(JSON_EXTRACT(v.manifest, '$.icon_key')) = ?",
                Integer.class, iconKey);
        return versionLevel != null && versionLevel > 0;
    }

    /** 能力删除（D3）：删该能力全部版本行（能力行删除由调用方同事务执行）。 */
    public int deleteVersions(String capabilityId) {
        return jdbc.update(
                "DELETE FROM business_capability_version WHERE capability_id = ?", capabilityId);
    }

    /** 能力删除（D3）：删能力行（先删版本行，无外键约束亦保持顺序）。 */
    public int deleteCapabilityRow(String capabilityId) {
        return jdbc.update(
                "DELETE FROM business_capability WHERE capability_id = ?", capabilityId);
    }

    /** 删除版本行（插件两阶段上传的草稿行内替换专用；已发布/已退役行不在此面）。 */
    public int deleteVersion(String capabilityId, String version) {
        return jdbc.update(
                "DELETE FROM business_capability_version WHERE capability_id = ? AND version = ?"
                        + " AND status = 'draft'",
                capabilityId,
                version);
    }

    /** 来源寻址（§3.17 (source_type,source_external_id) 唯一；同步重复判定与 exists 标记）。 */
    public Optional<CapabilityDO> findCapabilityBySource(String sourceType, String sourceExternalId) {
        return jdbc.query(
                        "SELECT " + CAPABILITY_COLUMNS + " FROM business_capability"
                                + " WHERE source_type = ? AND source_external_id = ?",
                        CAPABILITY_MAPPER,
                        sourceType,
                        sourceExternalId)
                .stream()
                .findFirst();
    }

    /** 某来源全部已导入 external_id（搜索结果 exists 标记）。 */
    public java.util.Set<String> listSourceExternalIds(String sourceType) {
        return new java.util.HashSet<>(jdbc.queryForList(
                "SELECT source_external_id FROM business_capability"
                        + " WHERE source_type = ? AND source_external_id IS NOT NULL",
                String.class,
                sourceType));
    }

    /**
     * 第三方条目图标登记读取（V16；搜索/导入复用同一映射）。
     * source_type 取来源标识（skillhub/modelscope），external_id 为上游条目标识。
     */
    public Optional<String> findExternalIcon(String sourceType, String externalId) {
        return jdbc.query(
                        "SELECT icon_key FROM business_capability_external_icon"
                                + " WHERE source_type = ? AND external_id = ?",
                        (rs, i) -> rs.getString("icon_key"),
                        sourceType,
                        externalId)
                .stream()
                .findFirst();
    }

    /** 第三方条目图标登记写入（V16；同 source+external_id 以最新注册键覆盖）。 */
    public int upsertExternalIcon(String sourceType, String externalId, String iconKey) {
        return jdbc.update(
                "INSERT INTO business_capability_external_icon (source_type, external_id, icon_key)"
                        + " VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE icon_key = VALUES(icon_key)",
                sourceType,
                externalId,
                iconKey);
    }

    /**
     * 重复同步的元数据刷新（§3.17 2026-12-04 D2）：空值保持原列，最近同步时间恒更新；
     * 展示字段（display_name/summary/category_code）不在本更新面（运营维护值不被覆盖）。
     */
    public int updateCapabilitySyncMeta(
            String capabilityId, String iconKey, String sourceLicense, String upstreamVersion) {
        return jdbc.update(
                "UPDATE business_capability SET"
                        + " icon_key = COALESCE(?, icon_key),"
                        + " source_license = COALESCE(?, source_license),"
                        + " upstream_version = COALESCE(?, upstream_version),"
                        + " last_synced_at = NOW(6) WHERE capability_id = ?",
                iconKey,
                sourceLicense,
                upstreamVersion,
                capabilityId);
    }

    public int updateCapabilityStatus(String capabilityId, String status) {
        return jdbc.update(
                "UPDATE business_capability SET status = ? WHERE capability_id = ?", status, capabilityId);
    }

    public void insertVersion(CapabilityVersionDO row) {
        jdbc.update(
                "INSERT INTO business_capability_version (id, capability_id, version, archive_sha256,"
                        + " archive_url, signature, permissions, manifest, status) VALUES (?, ?, ?, ?,"
                        + " ?, ?, ?, ?, ?)",
                row.id(),
                row.capabilityId(),
                row.version(),
                row.archiveSha256(),
                row.archiveUrl(),
                row.signature(),
                row.permissionsJson(),
                row.manifestJson(),
                row.status());
    }

    public boolean versionExists(String capabilityId, String version) {
        Boolean found =
                jdbc.queryForObject(
                        "SELECT COUNT(*) > 0 FROM business_capability_version WHERE capability_id = ?"
                                + " AND version = ?",
                        Boolean.class,
                        capabilityId,
                        version);
        return Boolean.TRUE.equals(found);
    }

    public Optional<CapabilityVersionDO> findVersion(String capabilityId, String version) {
        return jdbc.query(
                        "SELECT id, capability_id, version, archive_sha256, archive_url, signature,"
                                + " permissions, manifest, status, published_at, created_at FROM"
                                + " business_capability_version WHERE capability_id = ? AND version = ?",
                        (rs, i) -> new CapabilityVersionDO(
                                rs.getString(1),
                                rs.getString(2),
                                rs.getString(3),
                                rs.getString(4),
                                rs.getString(5),
                                rs.getString(6),
                                rs.getString(7),
                                rs.getString(8),
                                rs.getString(9),
                                rs.getTimestamp(10),
                                rs.getTimestamp(11)),
                        capabilityId,
                        version)
                .stream()
                .findFirst();
    }

    public List<CapabilityVersionDO> listVersions(String capabilityId, boolean publishedOnly) {
        return jdbc.query(
                "SELECT id, capability_id, version, archive_sha256, archive_url, signature,"
                        + " permissions, manifest, status, published_at, created_at FROM"
                        + " business_capability_version WHERE capability_id = ?"
                        + (publishedOnly ? " AND status = 'published'" : "")
                        + " ORDER BY created_at DESC, version DESC",
                (rs, i) -> new CapabilityVersionDO(
                        rs.getString(1),
                        rs.getString(2),
                        rs.getString(3),
                        rs.getString(4),
                        rs.getString(5),
                        rs.getString(6),
                        rs.getString(7),
                        rs.getString(8),
                        rs.getString(9),
                        rs.getTimestamp(10),
                        rs.getTimestamp(11)),
                capabilityId);
    }

    /** 条件状态更新（T10 发布 CAS；expected 为合法前态集合，IN 匹配）。 */
    public int casVersionStatus(String capabilityId, String version, List<String> expected, String next) {
        String inClause = expected.stream().map(e -> "?").collect(java.util.stream.Collectors.joining(","));
        Object[] args = new Object[expected.size() + 4];
        args[0] = next;
        args[1] = next; // CASE WHEN ? = 'published' 复用
        args[2] = capabilityId;
        args[3] = version;
        for (int i = 0; i < expected.size(); i++) {
            args[4 + i] = expected.get(i);
        }
        return jdbc.update(
                "UPDATE business_capability_version SET status = ?, published_at = CASE WHEN ?"
                        + " = 'published' THEN NOW(6) ELSE published_at END WHERE capability_id = ?"
                        + " AND version = ? AND status IN (" + inClause + ")",
                args);
    }

    /** 能力级条件状态更新。 */
    public int casCapabilityStatus(String capabilityId, List<String> expected, String next) {
        String inClause = expected.stream().map(e -> "?").collect(java.util.stream.Collectors.joining(","));
        Object[] args = new Object[expected.size() + 2];
        args[0] = next;
        args[1] = capabilityId;
        for (int i = 0; i < expected.size(); i++) {
            args[2 + i] = expected.get(i);
        }
        return jdbc.update(
                "UPDATE business_capability SET status = ? WHERE capability_id = ? AND status IN ("
                        + inClause + ")",
                args);
    }

    public int updateVersionStatus(String capabilityId, String version, String status) {
        return jdbc.update(
                "UPDATE business_capability_version SET status = ?,"
                        + " published_at = IF(? = 'published', NOW(6), published_at)"
                        + " WHERE capability_id = ? AND version = ?",
                status,
                status,
                capabilityId,
                version);
    }
}
