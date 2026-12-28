package com.uwork.server.catalog.service;

import com.uwork.server.catalog.dao.CapabilityRepository;
import com.uwork.server.catalog.model.CapabilityDO;
import com.uwork.server.catalog.model.CapabilityVersionDO;
import com.uwork.server.catalog.storage.ArtifactMissingException;
import com.uwork.server.catalog.storage.ArtifactStorage;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.AuditPort;
import com.uwork.server.common.ClockHolder;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.sql.Timestamp;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.multipart.MultipartFile;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 插件两阶段上传（§3.17 plugins/upload、plugins/confirm，2026-12-02 登记；移植 AC 两段式）：
 * 阶段一 upload＝ArtifactScanner.scan 校验（capability.json 唯一契约）→暂存 staging/{uuid}.zip，不落库；
 * 阶段二 confirm＝重读暂存→分类校验→建/并能力行＋draft 版本（复用 uploadBytes 扫描/签名链路）→消费暂存。
 * 同版本分治（uwork 版本不可变铁律）：draft 行内替换、其余状态拒 CAPABILITY_VERSION_EXISTS；
 * 不搬 AC「覆盖线上版本」。能力身份锚点＝manifest.capability_id；既有能力行的 publisher 不随确认改写。
 */
@Service
public class PluginUploadService {

    private static final Logger log = LoggerFactory.getLogger(PluginUploadService.class);

    /** 暂存键形态（confirm 仅消费本服务生成的暂存，防把正式制品文件当暂存删除）。 */
    private static final Pattern STAGING_KEY_PATTERN = Pattern.compile("^staging/[0-9a-fA-F-]{36}\\.zip$");

    private final CapabilityRepository capabilities;
    private final CapabilityAdminService admin;
    private final CapabilityCategoryService categories;
    private final ArtifactScanner scanner;
    private final ArtifactStorage storage;
    private final TransactionTemplate tx;
    private final AuditPort audit;
    private final ClockHolder clock;
    private final ObjectMapper mapper;

    public PluginUploadService(
            CapabilityRepository capabilities,
            CapabilityAdminService admin,
            CapabilityCategoryService categories,
            ArtifactScanner scanner,
            ArtifactStorage storage,
            TransactionTemplate tx,
            AuditPort audit,
            ClockHolder clock,
            ObjectMapper mapper) {
        this.capabilities = capabilities;
        this.admin = admin;
        this.categories = categories;
        this.scanner = scanner;
        this.storage = storage;
        this.tx = tx;
        this.audit = audit;
        this.clock = clock;
        this.mapper = mapper;
    }

    /** 确认页补录元数据（null＝摘要取清单默认值（既有能力沿用既有值）/分类沿用既有或未分类；
     * 空串＝清除摘要/分类）。
     * iconKey：null＝不改（既有能力沿用），空串＝清除，非空＝命中本地注册表的图标键（2026-12-04 R4）。 */
    public record ConfirmInput(
            String stagingKey, String publisher, String categoryCode, String displayName,
            String summary, String iconKey) {}

    /**
     * 阶段一：扫描校验并暂存（不落库）。回带既有能力投影（按 manifest.capability_id 命中），
     * 确认页据此区分「沿用态」与「首发态」。
     */
    public Map<String, Object> upload(MultipartFile file) {
        byte[] bytes = readBytes(file);
        if (bytes.length == 0) {
            throw new IllegalArgumentException("插件包不能为空");
        }
        ArtifactScanner.ScanResult scan = scanner.scan(bytes, "plugin");
        JsonNode manifest = readManifest(scan.capabilityJson());
        String capabilityId = text(manifest.path("capability_id"));
        Map<String, Object> existing = capabilities.findCapabilityInfo(capabilityId)
                .map(info -> {
                    if (!"plugin".equals(info.capability().kind())) {
                        throw new ApiException(
                                ApiError.CAPABILITY_MANIFEST_INVALID,
                                HttpStatus.BAD_REQUEST,
                                "capability.json capability_id 已被非插件能力占用：" + capabilityId);
                    }
                    return projection(info);
                })
                .orElse(null);
        String stagingKey = "staging/" + UUID.randomUUID() + ".zip";
        storage.put(stagingKey, bytes);

        Map<String, Object> parseResult = new LinkedHashMap<>();
        parseResult.put("manifest", mapper.convertValue(manifest, Object.class));
        // 清单作者声明面 summary（C3/D9）：确认页摘要默认值；空白归一为 null（T3-2）
        parseResult.put("default_summary",
                trimToNull(text(manifest.path("summary"))));
        parseResult.put("entry_count", scan.entryCount());
        parseResult.put("uncompressed_bytes", scan.uncompressedBytes());
        parseResult.put("scan_verdict", "structural-pass");
        // 声明名（V38）：确认页预览显示入口清单 name（缺失回退 capability.json display_name）
        parseResult.put("name", firstNonBlank(scan.declaredName(), text(manifest.path("display_name"))));
        parseResult.put("components", componentsOf(bytes));

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("staging_key", stagingKey);
        result.put("parse_result", parseResult);
        result.put("existing_capability", existing);
        return result;
    }

    /**
     * 阶段二：消费暂存建能力＋draft 版本。同版本分治：draft 行内替换、其余状态拒
     * CAPABILITY_VERSION_EXISTS；失败不消费暂存（可重试）。
     */
    public Map<String, Object> confirm(ConfirmInput input) {
        String stagingKey = input.stagingKey();
        // 缺键/非暂存形态/文件缺失统一按「暂存不存在或已消费」拒绝（不泄露存储布局）
        if (stagingKey == null || !STAGING_KEY_PATTERN.matcher(stagingKey).matches()) {
            throw stagingMissing();
        }
        if (!storage.exists(stagingKey)) {
            throw stagingMissing();
        }
        byte[] bytes;
        try {
            bytes = storage.getBytes(stagingKey);
        } catch (ArtifactMissingException e) {
            throw stagingMissing();
        }
        ArtifactScanner.ScanResult scan = scanner.scan(bytes, "plugin");
        JsonNode manifest = readManifest(scan.capabilityJson());
        String capabilityId = text(manifest.path("capability_id"));
        String version = text(manifest.path("version"));
        String manifestDisplayName = text(manifest.path("display_name"));
        String manifestSummary = trimToNull(text(manifest.path("summary")));

        Optional<CapabilityRepository.CapabilityInfoRow> existingInfo =
                capabilities.findCapabilityInfo(capabilityId);
        if (existingInfo.isPresent() && !"plugin".equals(existingInfo.get().capability().kind())) {
            throw new ApiException(
                    ApiError.CAPABILITY_MANIFEST_INVALID,
                    HttpStatus.BAD_REQUEST,
                    "capability.json capability_id 已被非插件能力占用：" + capabilityId);
        }
        CapabilityDO existing = existingInfo.map(CapabilityRepository.CapabilityInfoRow::capability).orElse(null);
        String existingCategory =
                existingInfo.map(CapabilityRepository.CapabilityInfoRow::categoryCode).orElse(null);

        String publisher;
        String displayName;
        String summaryOverride;
        if (existing == null) {
            publisher = trimToNull(input.publisher());
            if (publisher == null) {
                throw new IllegalArgumentException("publisher 必填");
            }
            displayName = firstNonBlank(input.displayName(), manifestDisplayName);
            // 确认页补录摘要写运营覆盖（null/空串＝无覆盖）；派生摘要取清单作者声明
            summaryOverride = input.summary() == null ? null : trimToNull(input.summary());
        } else {
            // 既有能力：publisher 是身份锚点，确认不改写；展示字段留空即沿用
            publisher = existing.publisher();
            displayName = firstNonBlank(input.displayName(), existing.displayName());
            summaryOverride = input.summary() == null
                    ? existing.summaryOverride() : trimToNull(input.summary());
        }
        // 声明名（V38）：入口清单 name 优先，缺失回退 capability.json display_name
        String declaredName = firstNonBlank(scan.declaredName(), manifestDisplayName);
        String effectiveCategory;
        if (input.categoryCode() == null) {
            effectiveCategory = existingCategory;
        } else if (input.categoryCode().isBlank()) {
            effectiveCategory = null;
        } else {
            effectiveCategory = input.categoryCode().trim();
            categories.validateSingle("plugin", effectiveCategory, existingCategory);
        }
        // 图标（R4）：缺省＝不改（既有沿用）；空串＝清除；非空须命中注册表
        boolean iconProvided = input.iconKey() != null;
        String effectiveIcon = iconProvided
                ? admin.requireOptionalIconKey(input.iconKey()) : null;

        Optional<CapabilityVersionDO> clash = capabilities.findVersion(capabilityId, version);
        boolean replaceDraft = false;
        if (clash.isPresent()) {
            if ("draft".equals(clash.get().status())) {
                replaceDraft = true;
            } else {
                throw new ApiException(
                        ApiError.CAPABILITY_VERSION_EXISTS,
                        HttpStatus.CONFLICT,
                        "同版本已存在且不可覆盖（HAZARD-05 版本不可变）：" + capabilityId + "@" + version);
            }
        }

        final String finalPublisher = publisher;
        final String finalDisplayName = displayName;
        final String finalOverride = summaryOverride;
        final String finalCategory = effectiveCategory;
        final boolean replaceDraftRow = replaceDraft;
        Map<String, Object> committed = tx.execute(status -> {
            if (existing == null) {
                CapabilityDO row = new CapabilityDO(
                        capabilityId, "plugin", finalPublisher, finalDisplayName,
                        manifestSummary, "draft", "manual", null, null, null, null, null,
                        Timestamp.from(clock.now()), effectiveIcon,
                        firstNonBlank(declaredName, finalDisplayName), finalOverride);
                try {
                    capabilities.insertCapability(row);
                } catch (DuplicateKeyException e) {
                    // uq_capability_name（kind,publisher,display_name）唯一：重复导入拒绝覆盖
                    throw new ApiException(
                            ApiError.CAPABILITY_EXTERNAL_DUPLICATE,
                            HttpStatus.CONFLICT,
                            "名称已存在（同类型/发布者/展示名唯一，重复导入拒绝覆盖）：" + finalDisplayName);
                }
                if (finalCategory != null) {
                    capabilities.updateCapabilityInfo(
                            capabilityId, finalDisplayName, finalCategory);
                }
            } else {
                if (!finalDisplayName.equals(existing.displayName())
                        || !java.util.Objects.equals(finalCategory, existingCategory)) {
                    capabilities.updateCapabilityInfo(
                            capabilityId, finalDisplayName, finalCategory);
                }
                // 摘要补录写运营覆盖（输入缺省＝沿用既有覆盖；空串＝清除）
                if (input.summary() != null
                        && !java.util.Objects.equals(finalOverride, existing.summaryOverride())) {
                    capabilities.updateCapabilityOverride(capabilityId, finalOverride);
                }
            }
            if (existing != null && iconProvided
                    && !java.util.Objects.equals(effectiveIcon, existing.iconKey())) {
                capabilities.updateCapabilityIconKey(capabilityId, effectiveIcon);
            }
            if (replaceDraftRow) {
                capabilities.deleteVersion(capabilityId, version);
            }
            CapabilityVersionDO uploaded;
            try {
                uploaded = admin.uploadBytes(capabilityId, version, bytes);
            } catch (DuplicateKeyException e) {
                // 并发第二道防线（uq_capability_version）
                throw new ApiException(
                        ApiError.CAPABILITY_VERSION_EXISTS,
                        HttpStatus.CONFLICT,
                        "同版本已存在且不可覆盖（HAZARD-05 版本不可变）：" + capabilityId + "@" + version);
            }
            Map<String, Object> auditAfter = new LinkedHashMap<>();
            auditAfter.put("version", version);
            auditAfter.put("archive_sha256", uploaded.archiveSha256());
            if (finalCategory != null) {
                auditAfter.put("category_code", finalCategory);
            }
            audit.write(
                    "admin.capability.plugin.uploaded", "capability", capabilityId, null, auditAfter);
            Map<String, Object> result = new LinkedHashMap<>();
            result.put("capability_id", capabilityId);
            result.put("version", version);
            result.put("status", "draft");
            result.put("replaced_draft_version", replaceDraftRow);
            return result;
        });
        // 事务提交后消费暂存；删除失败仅多留暂存文件（重新确认按同版本草稿替换收敛，不谎报失败）
        try {
            storage.delete(stagingKey);
        } catch (RuntimeException e) {
            log.warn("插件暂存消费失败（仅多留暂存文件）：stagingKey={}, 原因={}",
                    stagingKey, e.getClass().getSimpleName());
        }
        return committed;
    }

    // ---- 内部 ----

    private JsonNode readManifest(String capabilityJson) {
        try {
            return mapper.readTree(capabilityJson);
        } catch (Exception e) {
            throw new IllegalStateException("扫描清单解析失败", e);
        }
    }

    private static byte[] readBytes(MultipartFile file) {
        try {
            return file == null ? new byte[0] : file.getBytes();
        } catch (IOException e) {
            throw new IllegalArgumentException("制品读取失败：" + e.getMessage());
        }
    }

    private Map<String, Object> projection(CapabilityRepository.CapabilityInfoRow info) {
        CapabilityDO row = info.capability();
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("capability_id", row.capabilityId());
        view.put("kind", row.kind());
        view.put("publisher", row.publisher());
        view.put("name", row.name());
        view.put("display_name", row.displayName());
        view.put("summary", row.effectiveSummary());
        view.put("summary_override", row.summaryOverride());
        view.put("status", row.status());
        view.put("icon_key", row.iconKey());
        view.put("category_code", info.categoryCode());
        List<Map<String, Object>> versions = new ArrayList<>();
        for (CapabilityVersionDO version : capabilities.listVersions(row.capabilityId(), false)) {
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("version", version.version());
            item.put("status", version.status());
            versions.add(item);
        }
        view.put("versions", versions);
        return view;
    }

    /** 组件清单预览（标准固定位发现：skills/<name>/SKILL.md 与 mcp.json server；与内核 plugin_manifest 同锚）。 */
    private Map<String, Object> componentsOf(byte[] archive) {
        java.util.TreeSet<String> skillNames = new java.util.TreeSet<>();
        String capabilityJson = null;
        String pluginJson = null;
        String mcpJson = null;
        try (ZipInputStream zip = new ZipInputStream(new ByteArrayInputStream(archive))) {
            ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                String name = entry.getName();
                String skillDir = pluginSkillDir(name);
                if (skillDir != null) {
                    skillNames.add(skillDir);
                }
                if (!"capability.json".equals(name) && !"plugin.json".equals(name)
                        && !"mcp.json".equals(name)) {
                    continue;
                }
                byte[] content = zip.readNBytes(8 * 1024 * 1024 + 1);
                if (content.length > 8 * 1024 * 1024) {
                    throw new IllegalArgumentException("制品清单 " + name + " 超过 8MB");
                }
                String text = new String(content, StandardCharsets.UTF_8);
                if ("capability.json".equals(name)) {
                    capabilityJson = text;
                } else if ("plugin.json".equals(name)) {
                    pluginJson = text;
                } else {
                    mcpJson = text;
                }
            }
        } catch (IOException e) {
            throw new IllegalArgumentException("制品 zip 结构无法解析：" + e.getMessage());
        }
        String version = "0.0.0";
        if (capabilityJson != null) {
            try {
                String value = text(mapper.readTree(capabilityJson).path("version"));
                if (value != null && !value.isBlank()) {
                    version = value;
                }
            } catch (Exception ignored) {
                // 扫描阶段已校验，缺失时回落默认版本
            }
        }
        Map<String, String> compatRanges = componentCompatRanges(pluginJson);
        List<Map<String, Object>> skills = new ArrayList<>();
        for (String name : skillNames) {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("name", name);
            row.put("path", "skills/" + name);
            row.put("version", version);
            row.put("compat_range", compatRanges.getOrDefault("skill:" + name, version));
            skills.add(row);
        }
        List<Map<String, Object>> connectors = new ArrayList<>();
        if (mcpJson != null) {
            try {
                JsonNode servers = mapper.readTree(mcpJson).path("mcpServers");
                if (servers.isObject()) {
                    List<String> names = new ArrayList<>(servers.propertyNames());
                    names.sort(String::compareTo);
                    for (String server : names) {
                        Map<String, Object> row = new LinkedHashMap<>();
                        row.put("name", server);
                        row.put("path", "mcp.json");
                        row.put("transport", text(servers.path(server).path("type")));
                        row.put("version", version);
                        row.put("compat_range",
                                compatRanges.getOrDefault("connector:" + server, version));
                        connectors.add(row);
                    }
                }
            } catch (Exception ignored) {
                // 扫描阶段已校验，解析失败按无连接器组件处理
            }
        }
        Map<String, Object> components = new LinkedHashMap<>();
        components.put("skills", skills);
        components.put("connectors", connectors);
        return components;
    }

    private Map<String, String> componentCompatRanges(String pluginJson) {
        Map<String, String> ranges = new LinkedHashMap<>();
        if (pluginJson == null) {
            return ranges;
        }
        try {
            JsonNode compat = mapper.readTree(pluginJson).path("extensions")
                    .path("com.uwork").path("component_compat");
            if (compat.isObject()) {
                for (String key : compat.propertyNames()) {
                    String value = text(compat.path(key));
                    if (value != null) {
                        ranges.put(key, value);
                    }
                }
            }
        } catch (Exception ignored) {
            return ranges;
        }
        return ranges;
    }

    private static String pluginSkillDir(String entryName) {
        String[] parts = entryName.split("/", -1);
        if (parts.length == 3 && "skills".equals(parts[0]) && !parts[1].isEmpty()
                && "SKILL.md".equals(parts[2])) {
            return parts[1];
        }
        return null;
    }

    private static ApiException stagingMissing() {
        return new ApiException(
                ApiError.CAPABILITY_STAGING_NOT_FOUND,
                HttpStatus.NOT_FOUND,
                "上传暂存制品不存在或已消费，请重新上传");
    }

    private static String text(JsonNode node) {
        return node != null && node.isTextual() ? node.asString() : null;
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
}