package com.uwork.server.catalog.dao;

import java.sql.Timestamp;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business_capability / business_capability_version 读写（DDL 真源=软件设计 §2.7.1）。 */
@Repository
public class CapabilityRepository {

    public record CapabilityRow(
            String capabilityId,
            String kind,
            String publisher,
            String displayName,
            String summary,
            String status,
            Timestamp createdAt) {}

    public record VersionRow(
            String id,
            String capabilityId,
            String version,
            String archiveSha256,
            String archiveUrl,
            String signature,
            String permissionsJson,
            String manifestJson,
            String status,
            Timestamp publishedAt,
            Timestamp createdAt) {}

    private final JdbcTemplate jdbc;

    public CapabilityRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void insertCapability(CapabilityRow row) {
        jdbc.update(
                "INSERT INTO business_capability (capability_id, kind, publisher, display_name, summary,"
                        + " status) VALUES (?, ?, ?, ?, ?, ?)",
                row.capabilityId(),
                row.kind(),
                row.publisher(),
                row.displayName(),
                row.summary(),
                row.status());
    }

    public Optional<CapabilityRow> findCapability(String capabilityId) {
        return jdbc.query(
                        "SELECT capability_id, kind, publisher, display_name, summary, status, created_at"
                                + " FROM business_capability WHERE capability_id = ?",
                        (rs, i) -> new CapabilityRow(
                                rs.getString(1),
                                rs.getString(2),
                                rs.getString(3),
                                rs.getString(4),
                                rs.getString(5),
                                rs.getString(6),
                                rs.getTimestamp(7)),
                        capabilityId)
                .stream()
                .findFirst();
    }

    public List<CapabilityRow> listCapabilities(String kind) {
        return jdbc.query(
                "SELECT capability_id, kind, publisher, display_name, summary, status, created_at"
                        + " FROM business_capability"
                        + (kind == null || kind.isBlank() ? "" : " WHERE kind = ?")
                        + " ORDER BY created_at DESC, capability_id",
                (rs, i) -> new CapabilityRow(
                        rs.getString(1),
                        rs.getString(2),
                        rs.getString(3),
                        rs.getString(4),
                        rs.getString(5),
                        rs.getString(6),
                        rs.getTimestamp(7)),
                kind == null || kind.isBlank() ? new Object[0] : new Object[] {kind});
    }

    public int updateCapabilityStatus(String capabilityId, String status) {
        return jdbc.update(
                "UPDATE business_capability SET status = ? WHERE capability_id = ?", status, capabilityId);
    }

    public void insertVersion(VersionRow row) {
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

    public Optional<VersionRow> findVersion(String capabilityId, String version) {
        return jdbc.query(
                        "SELECT id, capability_id, version, archive_sha256, archive_url, signature,"
                                + " permissions, manifest, status, published_at, created_at FROM"
                                + " business_capability_version WHERE capability_id = ? AND version = ?",
                        (rs, i) -> new VersionRow(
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

    public List<VersionRow> listVersions(String capabilityId, boolean publishedOnly) {
        return jdbc.query(
                "SELECT id, capability_id, version, archive_sha256, archive_url, signature,"
                        + " permissions, manifest, status, published_at, created_at FROM"
                        + " business_capability_version WHERE capability_id = ?"
                        + (publishedOnly ? " AND status = 'published'" : "")
                        + " ORDER BY created_at DESC, version DESC",
                (rs, i) -> new VersionRow(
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
