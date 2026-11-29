package com.uwork.server.catalog.service;

import com.uwork.server.catalog.dao.ExpertRepository;
import com.uwork.server.common.AuditPort;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.catalog.model.ExpertDO;
import com.uwork.server.catalog.model.ExpertVersionDO;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.ShortId;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 专家定义发布（US-PLT-04 管理面）：draft→publish→retire 版本化发布流；
 * definition_version+definition_hash 唯一不可变（uq_expert_version——HAZARD-05）。
 * 人设仅经鉴权 detail 内存态下发（ADR-014）；发布/退役写 operator 审计。
 */
@Service
public class ExpertAdminService {

    private static final Set<String> KINDS = Set.of("expert", "team");

    private final ExpertRepository experts;
    private final org.springframework.transaction.support.TransactionTemplate tx;
    private final AuditPort audit;
    private final ClockHolder clock;
    private final ObjectMapper mapper;

    /** 能力列表（T5 门面：控制器不直用仓库）。 */
    public java.util.List<ExpertDO> listExperts(String kind, boolean publishedOnly) {
        return experts.listExperts(kind, publishedOnly);
    }

    /** 专家详情（T5 门面）。 */
    public java.util.Optional<ExpertDO> findExpert(String expertId) {
        return experts.findExpert(expertId);
    }

    /** 最新已发布版本（T5 门面：控制器不直用仓库）。 */
    public java.util.Optional<ExpertVersionDO> findLatestPublished(String expertId) {
        return experts.findLatestPublished(expertId);
    }

    public ExpertAdminService(
            ExpertRepository experts, AuditPort audit, ClockHolder clock, ObjectMapper mapper,
            org.springframework.transaction.support.TransactionTemplate tx) {
        this.experts = experts;
        this.tx = tx;
        this.audit = audit;
        this.clock = clock;
        this.mapper = mapper;
    }

    /** 建草稿（含首版定义 draft）。 */
    public Map<String, Object> create(
            String kind,
            String displayName,
            String summary,
            String publisher,
            String iconUrl,
            String persona,
            JsonNode bindings,
            JsonNode permissions,
            JsonNode authorizationRequirements,
            JsonNode teamConfig) {
        if (kind != null && !KINDS.contains(kind)) {
            throw new IllegalArgumentException("kind 仅允许 expert/team");
        }
        requireText(displayName, "display_name");
        requireText(publisher, "publisher");
        requireText(persona, "persona");
        String expertKind = kind == null ? "expert" : kind;
        String expertId = ShortId.next();
        experts.insertExpert(
                new ExpertDO(
                        expertId, expertKind, displayName, iconUrl, summary, publisher, "draft",
                        java.sql.Timestamp.from(clock.now())));
        ExpertVersionDO version =
                insertDefinition(
                        expertId, 1, persona, bindings, permissions, authorizationRequirements, teamConfig);
        audit.write(
                "admin.expert.created",
                "expert",
                expertId,
                null,
                Map.of("kind", expertKind, "display_name", displayName,
                        "definition_version", version.definitionVersion()));
        return detailAdminView(expertId);
    }

    /** 新 definition_version 草稿（PUT definitions）：版本号服务端递增，内容摘要落 definition_hash。 */
    public Map<String, Object> newDefinitionDraft(
            String expertId,
            String persona,
            JsonNode bindings,
            JsonNode permissions,
            JsonNode authorizationRequirements,
            JsonNode teamConfig) {
        requireExpert(expertId);
        requireText(persona, "persona");
        int next = experts.nextVersionNumber(expertId);
        ExpertVersionDO version =
                insertDefinition(
                        expertId, next, persona, bindings, permissions, authorizationRequirements, teamConfig);
        audit.write(
                "admin.expert.definition.uploaded",
                "expert_version",
                expertId + "@" + next,
                null,
                Map.of("definition_hash", version.definitionHash()));
        return versionAdminView(version);
    }

    /** 发布（draft/retired→published；已 published 拒——同 definition_version 不可重复发布，§4.9 未登记专属码，按 400 拒）。 */
    /** 发布（T10 发布-2：合法前态 draft→published；CAS 影响行数判定，冲突＝PUBLISH_STATE_CONFLICT；
     * 版本状态/父实体状态/成功审计同事务）。 */
    public Map<String, Object> publish(String expertId, int definitionVersion) {
        requireExpert(expertId);
        ExpertVersionDO row = requireVersion(expertId, definitionVersion);
        return tx.execute(status -> {
            int updated = experts.casVersionStatus(
                    expertId, definitionVersion, java.util.List.of("draft"), "published");
            if (updated == 0) {
                throw new ApiException(
                        ApiError.PUBLISH_STATE_CONFLICT,
                        HttpStatus.CONFLICT,
                        "发布状态冲突（合法前态 draft→published；版本不可变）：" + expertId + "@"
                                + definitionVersion + "，当前 " + row.status());
            }
            experts.findExpert(expertId)
                    .filter(e -> "draft".equals(e.status()))
                    .ifPresent(e -> experts.casExpertStatus(
                            expertId, java.util.List.of("draft"), "published"));
            audit.write(
                    "admin.expert.version.published",
                    "expert_version",
                    expertId + "@" + definitionVersion,
                    Map.of("status", row.status()),
                    Map.of("status", "published", "definition_hash", row.definitionHash()));
            return versionAdminView(experts.findVersion(expertId, definitionVersion).orElseThrow());
        });
    }

    /** 下架（T10：CAS draft/published→retired；列表不可见、已安装者无新更新；同事务审计）。 */
    public Map<String, Object> retire(String expertId) {
        ExpertDO row = requireExpert(expertId);
        return tx.execute(status -> {
            int updated = experts.casExpertStatus(
                    expertId, java.util.List.of("draft", "published"), "retired");
            if (updated == 0) {
                throw new ApiException(
                        ApiError.PUBLISH_STATE_CONFLICT,
                        HttpStatus.CONFLICT,
                        "下架状态冲突（retired 为终态）：" + expertId);
            }
            audit.write(
                    "admin.expert.retired",
                    "expert",
                    expertId,
                    Map.of("status", row.status()),
                    Map.of("status", "retired"));
            return detailAdminView(expertId);
        });
    }

    public Map<String, Object> list(String kind) {
        var items = experts.listExperts(kind, false).stream().map(this::expertSummaryView).toList();
        return Map.of("items", items, "total", items.size());
    }

    public ExpertDO requireExpert(String expertId) {
        return experts.findExpert(expertId)
                .orElseThrow(() -> new ApiException(
                        ApiError.EXPERT_NOT_FOUND, HttpStatus.NOT_FOUND, "专家不存在：" + expertId));
    }

    public ExpertVersionDO requireVersion(String expertId, int definitionVersion) {
        return experts.findVersion(expertId, definitionVersion)
                .orElseThrow(() -> new ApiException(
                        ApiError.EXPERT_NOT_FOUND,
                        HttpStatus.NOT_FOUND,
                        "专家版本不存在：" + expertId + "@" + definitionVersion));
    }

    private ExpertVersionDO insertDefinition(
            String expertId,
            int definitionVersion,
            String persona,
            JsonNode bindings,
            JsonNode permissions,
            JsonNode authorizationRequirements,
            JsonNode teamConfig) {
        String bindingsJson = canonical(bindings);
        String permissionsJson = canonical(permissions);
        String requirementsJson = canonical(authorizationRequirements);
        String teamJson = canonical(teamConfig);
        String hash = sha256Hex(expertId + "|" + definitionVersion + "|" + persona + "|"
                + bindingsJson + "|" + permissionsJson + "|" + requirementsJson + "|" + teamJson);
        ExpertVersionDO row =
                new ExpertVersionDO(
                        ShortId.next(),
                        expertId,
                        definitionVersion,
                        hash,
                        bindingsJson,
                        permissionsJson,
                        requirementsJson,
                        teamJson,
                        persona,
                        "draft",
                        null,
                        java.sql.Timestamp.from(clock.now()));
        if (experts.versionExists(expertId, definitionVersion)) {
            throw new IllegalArgumentException(
                    "definition_version 已存在（uq_expert_version 版本不可变）：" + definitionVersion);
        }
        experts.insertVersion(row);
        return row;
    }

    public Map<String, Object> detailAdminView(String expertId) {
        ExpertDO expert = requireExpert(expertId);
        Map<String, Object> view = expertSummaryView(expert);
        view.put("versions", experts.listVersions(expertId).stream()
                .map(this::versionDetailAdminView).toList());
        return view;
    }

    /** 详情版本文视图：versionAdminView ＋ persona 正文（仅 detailAdminView 携带；ADR-014 人设经鉴权 detail 下发）。 */
    private Map<String, Object> versionDetailAdminView(ExpertVersionDO version) {
        Map<String, Object> view = versionAdminView(version);
        view.put("persona", version.persona());
        return view;
    }

    private Map<String, Object> expertSummaryView(ExpertDO expert) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("expert_id", expert.expertId());
        view.put("kind", expert.kind());
        view.put("display_name", expert.displayName());
        view.put("summary", expert.summary());
        view.put("publisher", expert.publisher());
        view.put("icon_url", expert.iconUrl());
        view.put("status", expert.status());
        view.put("created_at", expert.createdAt() == null ? null : expert.createdAt().toInstant());
        return view;
    }

    private Map<String, Object> versionAdminView(ExpertVersionDO version) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("expert_id", version.expertId());
        view.put("definition_version", version.definitionVersion());
        view.put("definition_hash", version.definitionHash());
        view.put("bindings", readTree(version.bindingsJson()));
        view.put("permissions", readTree(version.permissionsJson()));
        view.put("authorization_requirements", readTree(version.authorizationRequirementsJson()));
        view.put("team_config", readTree(version.teamConfigJson()));
        view.put("status", version.status());
        view.put("published_at", version.publishedAt() == null ? null : version.publishedAt().toInstant());
        return view;
    }

    private JsonNode readTree(String json) {
        try {
            return mapper.readTree(json);
        } catch (Exception e) {
            return mapper.createObjectNode();
        }
    }

    private String canonical(JsonNode node) {
        return node == null || node.isMissingNode() || node.isNull() ? "[]" : node.toString();
    }

    private static String sha256Hex(String input) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            return HexFormat.of().formatHex(digest.digest(input.getBytes(StandardCharsets.UTF_8)));
        } catch (Exception e) {
            throw new IllegalStateException("SHA-256 不可用", e);
        }
    }

    private static void requireText(String value, String field) {
        if (value == null || value.isBlank()) {
            throw new IllegalArgumentException(field + " 必填");
        }
    }
}
