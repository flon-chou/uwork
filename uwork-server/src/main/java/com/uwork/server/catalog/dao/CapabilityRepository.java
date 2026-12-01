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

    /** 显式列映射（禁止 SELECT *）：与 V12 后 business_capability 列序一致。 */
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
                    rs.getTimestamp("created_at"));

    private static final String CAPABILITY_COLUMNS =
            "capability_id, kind, publisher, display_name, summary, status, source_type,"
                    + " source_external_id, source_url, source_license, upstream_version,"
                    + " last_synced_at, created_at";

    private final JdbcTemplate jdbc;

    public CapabilityRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void insertCapability(CapabilityDO row) {
        jdbc.update(
                "INSERT INTO business_capability (capability_id, kind, publisher, display_name,"
                        + " summary, status, source_type, source_external_id, source_url,"
                        + " source_license, upstream_version, last_synced_at)"
                        + " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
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
                row.lastSyncedAt());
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

    /** 能力级展示字段更新（编辑信息与插件确认合并共用；身份锚点列不在更新面）。 */
    public int updateCapabilityInfo(
            String capabilityId, String displayName, String summary, String categoryCode) {
        return jdbc.update(
                "UPDATE business_capability SET display_name = ?, summary = ?, category_code = ?"
                        + " WHERE capability_id = ?",
                displayName,
                summary,
                categoryCode,
                capabilityId);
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
