package com.uwork.server.catalog.dao;

import java.sql.Timestamp;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** business_expert / business_expert_version 读写（DDL 真源=软件设计 §2.7.1）。 */
@Repository
public class ExpertRepository {

    public record ExpertRow(
            String expertId,
            String kind,
            String displayName,
            String iconUrl,
            String summary,
            String publisher,
            String status,
            Timestamp createdAt) {}

    public record VersionRow(
            String id,
            String expertId,
            int definitionVersion,
            String definitionHash,
            String bindingsJson,
            String permissionsJson,
            String authorizationRequirementsJson,
            String teamConfigJson,
            String persona,
            String status,
            Timestamp publishedAt,
            Timestamp createdAt) {}

    private final JdbcTemplate jdbc;

    public ExpertRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void insertExpert(ExpertRow row) {
        jdbc.update(
                "INSERT INTO business_expert (expert_id, kind, display_name, icon_url, summary,"
                        + " publisher, status) VALUES (?, ?, ?, ?, ?, ?, ?)",
                row.expertId(),
                row.kind(),
                row.displayName(),
                row.iconUrl(),
                row.summary(),
                row.publisher(),
                row.status());
    }

    public Optional<ExpertRow> findExpert(String expertId) {
        return jdbc.query(
                        "SELECT expert_id, kind, display_name, icon_url, summary, publisher, status,"
                                + " created_at FROM business_expert WHERE expert_id = ?",
                        (rs, i) -> new ExpertRow(
                                rs.getString(1),
                                rs.getString(2),
                                rs.getString(3),
                                rs.getString(4),
                                rs.getString(5),
                                rs.getString(6),
                                rs.getString(7),
                                rs.getTimestamp(8)),
                        expertId)
                .stream()
                .findFirst();
    }

    public List<ExpertRow> listExperts(String kind, boolean publishedOnly) {
        return jdbc.query(
                "SELECT expert_id, kind, display_name, icon_url, summary, publisher, status, created_at"
                        + " FROM business_expert WHERE 1=1"
                        + (kind == null || kind.isBlank() ? "" : " AND kind = ?")
                        + (publishedOnly ? " AND status = 'published'" : "")
                        + " ORDER BY created_at DESC, expert_id",
                (rs, i) -> new ExpertRow(
                        rs.getString(1),
                        rs.getString(2),
                        rs.getString(3),
                        rs.getString(4),
                        rs.getString(5),
                        rs.getString(6),
                        rs.getString(7),
                        rs.getTimestamp(8)),
                kind == null || kind.isBlank() ? new Object[0] : new Object[] {kind});
    }

    public int updateExpertStatus(String expertId, String status) {
        return jdbc.update("UPDATE business_expert SET status = ? WHERE expert_id = ?", status, expertId);
    }

    public void insertVersion(VersionRow row) {
        jdbc.update(
                "INSERT INTO business_expert_version (id, expert_id, definition_version,"
                        + " definition_hash, bindings, permissions, authorization_requirements,"
                        + " team_config, persona, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                row.id(),
                row.expertId(),
                row.definitionVersion(),
                row.definitionHash(),
                row.bindingsJson(),
                row.permissionsJson(),
                row.authorizationRequirementsJson(),
                row.teamConfigJson(),
                row.persona(),
                row.status());
    }

    public boolean versionExists(String expertId, int definitionVersion) {
        Boolean found =
                jdbc.queryForObject(
                        "SELECT COUNT(*) > 0 FROM business_expert_version WHERE expert_id = ?"
                                + " AND definition_version = ?",
                        Boolean.class,
                        expertId,
                        definitionVersion);
        return Boolean.TRUE.equals(found);
    }

    public Optional<VersionRow> findVersion(String expertId, int definitionVersion) {
        return jdbc.query(
                        "SELECT id, expert_id, definition_version, definition_hash, bindings, permissions,"
                                + " authorization_requirements, team_config, persona, status, published_at,"
                                + " created_at FROM business_expert_version WHERE expert_id = ?"
                                + " AND definition_version = ?",
                        (rs, i) -> new VersionRow(
                                rs.getString(1),
                                rs.getString(2),
                                rs.getInt(3),
                                rs.getString(4),
                                rs.getString(5),
                                rs.getString(6),
                                rs.getString(7),
                                rs.getString(8),
                                rs.getString(9),
                                rs.getString(10),
                                rs.getTimestamp(11),
                                rs.getTimestamp(12)),
                        expertId,
                        definitionVersion)
                .stream()
                .findFirst();
    }

    /** 最新 published 版本（市场/schema/version-check 用）；无则空。 */
    public Optional<VersionRow> findLatestPublished(String expertId) {
        return jdbc.query(
                        "SELECT id, expert_id, definition_version, definition_hash, bindings, permissions,"
                                + " authorization_requirements, team_config, persona, status, published_at,"
                                + " created_at FROM business_expert_version WHERE expert_id = ?"
                                + " AND status = 'published' ORDER BY definition_version DESC LIMIT 1",
                        (rs, i) -> new VersionRow(
                                rs.getString(1),
                                rs.getString(2),
                                rs.getInt(3),
                                rs.getString(4),
                                rs.getString(5),
                                rs.getString(6),
                                rs.getString(7),
                                rs.getString(8),
                                rs.getString(9),
                                rs.getString(10),
                                rs.getTimestamp(11),
                                rs.getTimestamp(12)),
                        expertId)
                .stream()
                .findFirst();
    }

    public List<VersionRow> listVersions(String expertId) {
        return jdbc.query(
                "SELECT id, expert_id, definition_version, definition_hash, bindings, permissions,"
                        + " authorization_requirements, team_config, persona, status, published_at,"
                        + " created_at FROM business_expert_version WHERE expert_id = ?"
                        + " ORDER BY definition_version DESC",
                (rs, i) -> new VersionRow(
                        rs.getString(1),
                        rs.getString(2),
                        rs.getInt(3),
                        rs.getString(4),
                        rs.getString(5),
                        rs.getString(6),
                        rs.getString(7),
                        rs.getString(8),
                        rs.getString(9),
                        rs.getString(10),
                        rs.getTimestamp(11),
                        rs.getTimestamp(12)),
                expertId);
    }

    /** 条件状态更新（T10 发布 CAS）。 */
    public int casVersionStatus(String expertId, int definitionVersion, List<String> expected, String next) {
        String inClause = expected.stream().map(e -> "?").collect(java.util.stream.Collectors.joining(","));
        Object[] args = new Object[expected.size() + 4];
        args[0] = next;
        args[1] = next; // CASE WHEN ? = 'published' 复用
        args[2] = expertId;
        args[3] = definitionVersion;
        for (int i = 0; i < expected.size(); i++) {
            args[4 + i] = expected.get(i);
        }
        return jdbc.update(
                "UPDATE business_expert_version SET status = ?, published_at = CASE WHEN ?"
                        + " = 'published' THEN NOW(6) ELSE published_at END WHERE expert_id = ?"
                        + " AND definition_version = ? AND status IN (" + inClause + ")",
                args);
    }

    /** 专家级条件状态更新。 */
    public int casExpertStatus(String expertId, List<String> expected, String next) {
        String inClause = expected.stream().map(e -> "?").collect(java.util.stream.Collectors.joining(","));
        Object[] args = new Object[expected.size() + 2];
        args[0] = next;
        args[1] = expertId;
        for (int i = 0; i < expected.size(); i++) {
            args[2 + i] = expected.get(i);
        }
        return jdbc.update(
                "UPDATE business_expert SET status = ? WHERE expert_id = ? AND status IN ("
                        + inClause + ")",
                args);
    }

    public int updateVersionStatus(String expertId, int definitionVersion, String status) {
        return jdbc.update(
                "UPDATE business_expert_version SET status = ?,"
                        + " published_at = IF(? = 'published', NOW(6), published_at)"
                        + " WHERE expert_id = ? AND definition_version = ?",
                status,
                status,
                expertId,
                definitionVersion);
    }

    /** 下一版本号（草稿建议值）：max(definition_version)+1。 */
    public int nextVersionNumber(String expertId) {
        Integer max =
                jdbc.queryForObject(
                        "SELECT MAX(definition_version) FROM business_expert_version WHERE expert_id = ?",
                        Integer.class,
                        expertId);
        return (max == null ? 0 : max) + 1;
    }
}
