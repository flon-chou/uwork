package com.uwork.server.catalog.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import cn.hutool.crypto.digest.DigestUtil;
import com.uwork.server.catalog.dao.CapabilityRepository;
import com.uwork.server.catalog.model.CapabilityDO;
import com.uwork.server.catalog.model.CapabilityVersionDO;
import com.uwork.server.catalog.storage.ArtifactStorage;
import com.uwork.server.catalog.storage.LocalArtifactStorage;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.AuditPort;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.config.ArtifactLocalProperties;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockito.ArgumentCaptor;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.ObjectMapper;

/**
 * 技能草稿服务单测（§3.17 skills/draft、import-zip、draft/files、revert、publish）：
 * 占位 SKILL.md 生成、frontmatter 解析、zip 剥共同顶层包装目录、缺 frontmatter 拒、
 * published 未 revert 编辑拒、revert 基线、SemVer 严格递增、发布组包（含资源）、
 * 扫描失败不清草稿。仓储/上传链路 Mock，草稿工作区走真实磁盘与真实包生成器。
 */
class SkillDraftServiceTest {

    private static final String CAPABILITY_ID = "skaaaaaaaaaa";
    private static final String ACTOR = "acct00000001";

    @TempDir
    Path directory;

    private final ObjectMapper mapper = new ObjectMapper();
    private final CapabilityRepository capabilities = mock(CapabilityRepository.class);
    private final CapabilityAdminService admin = mock(CapabilityAdminService.class);
    private final AuditPort audit = mock(AuditPort.class);
    private final InMemoryCategoryStore categoryStore = new InMemoryCategoryStore();
    private final CapabilityCategoryService categoryService =
            new CapabilityCategoryService(categoryStore, mock(AuditPort.class));
    private final CapabilityPackageBuilder packageBuilder = new CapabilityPackageBuilder(mapper);
    private final TransactionTemplate tx = new TransactionTemplate(mock(PlatformTransactionManager.class));

    private ArtifactStorage artifacts;
    private SkillDraftStore store;
    private SkillDraftService service;

    @BeforeEach
    void setUp() {
        ArtifactLocalProperties properties = new ArtifactLocalProperties();
        properties.setDir(directory.toString());
        artifacts = new LocalArtifactStorage(properties);
        store = new SkillDraftStore(artifacts, new InMemoryDraftRowStore());
        service = new SkillDraftService(
                capabilities, admin, categoryService, store, artifacts, packageBuilder,
                tx, audit, ClockHolder.system(), mapper);
    }

    @Test
    void createDraftWithBlankGeneratesPlaceholderAndRegistersWorkspace() {
        categoryStore.seed("data-ai", List.of("skill"), "published");
        when(capabilities.findCapability(anyString())).thenReturn(Optional.empty());

        Map<String, Object> result = service.createDraft(ACTOR, null, "演示技能", "data-ai", null);

        String id = (String) result.get("capability_id");
        ArgumentCaptor<CapabilityDO> inserted = ArgumentCaptor.forClass(CapabilityDO.class);
        verify(capabilities).insertCapability(inserted.capture());
        assertThat(inserted.getValue().kind()).isEqualTo("skill");
        assertThat(inserted.getValue().status()).isEqualTo("draft");
        assertThat(inserted.getValue().displayName()).isEqualTo("演示技能");
        assertThat(inserted.getValue().name()).isEqualTo("my-skill");
        assertThat(inserted.getValue().summary()).isEqualTo("请补充本技能的用途说明");
        assertThat(result.get("summary")).isEqualTo("请补充本技能的用途说明");
        verify(capabilities).updateCapabilityInfo(id, "演示技能", "data-ai");
        SkillDraftStore.DraftRow row = store.find(id).orElseThrow();
        assertThat(row.updatedBy()).isEqualTo(ACTOR);
        String md = new String(store.read(id, "SKILL.md"), StandardCharsets.UTF_8);
        assertThat(md).startsWith("---\n");
        assertThat(md).contains("name: my-skill");
        assertThat(md).contains("display-name: \"演示技能\"");
        // 发布闸（C4）：空白创建模板须含非空 description 占位
        assertThat(md).contains("description: \"请补充本技能的用途说明\"");
        assertThat(md).contains("## When to use this skill");
    }

    @Test
    void createDraftCarriesSubmittedIconKey() {
        when(capabilities.findCapability(anyString())).thenReturn(Optional.empty());
        when(admin.requireOptionalIconKey("icon-skill1234")).thenReturn("icon-skill1234");

        Map<String, Object> result = service.createDraft(
                ACTOR, null, "图标技能", null, "icon-skill1234");

        assertThat(result.get("icon_key")).isEqualTo("icon-skill1234");
        ArgumentCaptor<CapabilityDO> inserted = ArgumentCaptor.forClass(CapabilityDO.class);
        verify(capabilities).insertCapability(inserted.capture());
        assertThat(inserted.getValue().iconKey()).isEqualTo("icon-skill1234");
    }

    @Test
    void createDraftWithRawParsesFrontmatterIntoDisplayFields() {
        when(capabilities.findCapability(anyString())).thenReturn(Optional.empty());
        String raw = "---\nname: weekly-report\ndisplay-name: 周报助手\ndescription: 汇总一周文档\n---\n\n# 周报\n";

        Map<String, Object> result = service.createDraft(ACTOR, raw, null, null, null);

        String id = (String) result.get("capability_id");
        ArgumentCaptor<CapabilityDO> inserted = ArgumentCaptor.forClass(CapabilityDO.class);
        verify(capabilities).insertCapability(inserted.capture());
        assertThat(inserted.getValue().displayName()).isEqualTo("周报助手");
        assertThat(inserted.getValue().name()).isEqualTo("weekly-report");
        assertThat(inserted.getValue().summary()).isEqualTo("汇总一周文档");
        assertThat(inserted.getValue().summaryOverride()).isNull();
        assertThat(new String(store.read(id, "SKILL.md"), StandardCharsets.UTF_8)).isEqualTo(raw);
        // 未选分类不触发分类落库
        verify(capabilities, never()).updateCapabilityInfo(any(), any(), any());
    }

    @Test
    void createDraftRejectsInvalidCategoryBeforeInsert() {
        assertThatThrownBy(() -> service.createDraft(ACTOR, null, null, "ghost", null))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_CATEGORY_INVALID));
        verify(capabilities, never()).insertCapability(any());
    }

    @Test
    void createDraftWithRawRejectsMissingFrontmatterOrName() {
        assertThatThrownBy(() -> service.createDraft(ACTOR, "# 无 frontmatter\n", null, null, null))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_SKILL_MD_INVALID));
        assertThatThrownBy(() -> service.createDraft(
                ACTOR, "---\ndescription: 仅描述\n---\n# 无名字\n", null, null, null))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_SKILL_MD_INVALID));
        verify(capabilities, never()).insertCapability(any());
    }

    @Test
    void createDraftWithRawRejectsOverlongNameOrDisplayName() {
        String overlong = "a".repeat(129);
        assertThatThrownBy(() -> service.createDraft(
                ACTOR, "---\nname: " + overlong + "\ndescription: 描述\n---\n", null, null, null))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_SKILL_MD_INVALID));
        assertThatThrownBy(() -> service.createDraft(
                ACTOR, "---\nname: ok\ndisplay-name: " + overlong + "\ndescription: 描述\n---\n",
                null, null, null))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_SKILL_MD_INVALID));
        verify(capabilities, never()).insertCapability(any());
    }

    @Test
    void importZipStripsCommonWrapperAndKeepsResources() throws IOException {
        when(capabilities.findCapability(anyString())).thenReturn(Optional.empty());
        byte[] zip = zipOf(new LinkedHashMap<>(Map.of(
                "my-skill/SKILL.md",
                "---\nname: weekly-report\ndisplay-name: 周报助手\ndescription: 汇总\n---\n# 周报\n",
                "my-skill/scripts/run.py", "print('hi')\n",
                "my-skill/LICENSE", "MIT")));

        Map<String, Object> result = service.importZip(
                ACTOR, new MockMultipartFile("file", "skill.zip", "application/zip", zip), null, null);

        String id = (String) result.get("capability_id");
        assertThat(store.list(id)).extracting(SkillDraftStore.FileEntry::path)
                .containsExactly("LICENSE", "SKILL.md", "scripts/run.py");
        assertThat(new String(store.read(id, "scripts/run.py"), StandardCharsets.UTF_8))
                .isEqualTo("print('hi')\n");
        ArgumentCaptor<CapabilityDO> inserted = ArgumentCaptor.forClass(CapabilityDO.class);
        verify(capabilities).insertCapability(inserted.capture());
        assertThat(inserted.getValue().displayName()).isEqualTo("周报助手");
        assertThat(inserted.getValue().name()).isEqualTo("weekly-report");
        // 导入不建版本行
        verify(admin, never()).uploadBytes(any(), any(), any());
        verify(capabilities, never()).insertVersion(any());
    }

    @Test
    void importZipRejectsMissingFrontmatter() throws IOException {
        byte[] zip = zipOf(new LinkedHashMap<>(Map.of("SKILL.md", "# 无 frontmatter\n")));

        assertThatThrownBy(() -> service.importZip(
                ACTOR, new MockMultipartFile("file", "skill.zip", "application/zip", zip), null, null))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_SKILL_MD_INVALID));
        verify(capabilities, never()).insertCapability(any());
    }

    @Test
    void importZipRejectsMissingName() throws IOException {
        byte[] zip = zipOf(new LinkedHashMap<>(Map.of(
                "SKILL.md", "---\ndescription: 无名字\n---\n# x\n")));

        assertThatThrownBy(() -> service.importZip(
                ACTOR, new MockMultipartFile("file", "skill.zip", "application/zip", zip), null, null))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_SKILL_MD_INVALID));
    }

    @Test
    void importZipRejectsOverlongNameOrDisplayName() throws IOException {
        String overlong = "a".repeat(129);
        byte[] longName = zipOf(new LinkedHashMap<>(Map.of(
                "SKILL.md", "---\nname: " + overlong + "\ndescription: 描述\n---\n")));
        assertThatThrownBy(() -> service.importZip(
                ACTOR, new MockMultipartFile("file", "skill.zip", "application/zip", longName),
                null, null))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_SKILL_MD_INVALID));
        byte[] longDisplay = zipOf(new LinkedHashMap<>(Map.of(
                "SKILL.md",
                "---\nname: ok\ndisplay-name: " + overlong + "\ndescription: 描述\n---\n")));
        assertThatThrownBy(() -> service.importZip(
                ACTOR, new MockMultipartFile("file", "skill.zip", "application/zip", longDisplay),
                null, null))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_SKILL_MD_INVALID));
        verify(capabilities, never()).insertCapability(any());
    }

    @Test
    void importZipRejectsTraversalAndSymlinkEntries() throws IOException {
        byte[] traversal = zipOf(new LinkedHashMap<>(Map.of(
                "SKILL.md", "---\nname: x\n---\n", "../evil.md", "x")));
        assertThatThrownBy(() -> service.importZip(
                ACTOR, new MockMultipartFile("file", "s.zip", "application/zip", traversal), null, null))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_DRAFT_PATH_INVALID));

        byte[] symlink = symlinkZip("link.md", "SKILL.md");
        assertThatThrownBy(() -> service.importZip(
                ACTOR, new MockMultipartFile("file", "s.zip", "application/zip", symlink), null, null))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_SYMLINK_FOUND));
    }

    @Test
    void listFilesReportsPublishedWithoutDraftButWriteRejected() {
        when(capabilities.findCapability(CAPABILITY_ID))
                .thenReturn(Optional.of(capabilityRow("published")));
        when(capabilities.findCapabilityInfo(CAPABILITY_ID))
                .thenReturn(Optional.of(new CapabilityRepository.CapabilityInfoRow(
                        capabilityRow("published"), null)));

        Map<String, Object> view = service.listFiles(CAPABILITY_ID);
        assertThat(view.get("has_draft")).isEqualTo(false);
        assertThat(view.get("files")).isEqualTo(List.of());
        @SuppressWarnings("unchecked")
        Map<String, Object> capability = (Map<String, Object>) view.get("capability");
        assertThat(capability.get("status")).isEqualTo("published");
        assertThat(capability.get("name")).isEqualTo("周报助手");
        assertThat(capability.get("summary")).isEqualTo("汇总");
        assertThat(capability.get("summary_override")).isNull();
        // M10：编辑器投影携带能力级 icon_key（编辑信息保存不得清空已有图标）
        assertThat(capability.get("icon_key")).isEqualTo("icon-keep");

        assertThatThrownBy(() -> service.writeFile(CAPABILITY_ID, "SKILL.md", "---\nname: x\n---\n"))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_DRAFT_STATE_INVALID));
    }

    @Test
    void listFilesProjectsDeclaredNameAndEffectiveSummary() {
        CapabilityDO row = new CapabilityDO(CAPABILITY_ID, "skill", "uwork", "技能创建", "派生摘要",
                "draft", "manual", null, null, null, null, null, Timestamp.from(Instant.now()),
                "icon-keep", "skill-creator", "运营覆盖");
        when(capabilities.findCapabilityInfo(CAPABILITY_ID))
                .thenReturn(Optional.of(new CapabilityRepository.CapabilityInfoRow(row, null)));

        Map<String, Object> view = service.listFiles(CAPABILITY_ID);

        @SuppressWarnings("unchecked")
        Map<String, Object> capability = (Map<String, Object>) view.get("capability");
        assertThat(capability.get("name")).isEqualTo("skill-creator");
        assertThat(capability.get("display_name")).isEqualTo("技能创建");
        assertThat(capability.get("summary")).isEqualTo("运营覆盖");
        assertThat(capability.get("summary_override")).isEqualTo("运营覆盖");
    }

    @Test
    void listFilesExposesLatestPublishedFilesWhenNoDraft() throws IOException {
        LinkedHashMap<String, String> entries = new LinkedHashMap<>();
        entries.put("capability.json", "{}");
        entries.put("SKILL.md", "---\nname: report\ndescription: 汇总\n---\n# 已发布\n");
        entries.put("scripts/run.py", "print('v1')\n");
        byte[] archive = zipOf(entries);
        String archiveKey = artifacts.put(
                CAPABILITY_ID + "/2.0.0/" + DigestUtil.sha256Hex(archive) + ".zip", archive);
        when(capabilities.findCapabilityInfo(CAPABILITY_ID)).thenReturn(Optional.of(
                new CapabilityRepository.CapabilityInfoRow(capabilityRow("published"), null)));
        when(capabilities.listVersions(CAPABILITY_ID, true)).thenReturn(List.of(
                versionRow("1.9.0", "published", "missing"),
                versionRow("2.0.0", "published", archiveKey)));

        Map<String, Object> view = service.listFiles(CAPABILITY_ID);

        assertThat(view.get("published_version")).isEqualTo("2.0.0");
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> publishedFiles =
                (List<Map<String, Object>>) view.get("published_files");
        assertThat(publishedFiles).extracting(file -> file.get("path"))
                .containsExactly("SKILL.md", "scripts/run.py");
        assertThat(publishedFiles.get(0).get("size")).isEqualTo(
                "---\nname: report\ndescription: 汇总\n---\n# 已发布\n"
                        .getBytes(StandardCharsets.UTF_8).length);
        // 草稿工作区文件表在无草稿时保持空表（只读视图走 published_files）
        assertThat(view.get("files")).isEqualTo(List.of());
    }

    @Test
    void writeSkillMdRefreshesDerivedNotOverrideNorDisplay() {
        CapabilityDO row = new CapabilityDO(CAPABILITY_ID, "skill", "uwork", "技能创建", "旧", "draft",
                "manual", null, null, null, null, null, Timestamp.from(Instant.now()),
                "icon-keep", "old-name", "运营覆盖");
        when(capabilities.findCapability(CAPABILITY_ID)).thenReturn(Optional.of(row));
        store.open(CAPABILITY_ID, null, ACTOR);

        service.writeFile(CAPABILITY_ID, "SKILL.md",
                "---\nname: skill-creator\ndescription: 新描述\n---\n# 正文\n");

        verify(capabilities).updateCapabilityDerived(CAPABILITY_ID, "skill-creator", "新描述");
        verify(capabilities, never()).updateCapabilityInfo(any(), any(), any());
        verify(capabilities, never()).updateCapabilityOverride(any(), any());
        assertThat(new String(store.read(CAPABILITY_ID, "SKILL.md"), StandardCharsets.UTF_8))
                .contains("skill-creator");
    }

    @Test
    void writeSkillMdWithoutDescriptionClearsDerivedSummary() {
        CapabilityDO row = new CapabilityDO(CAPABILITY_ID, "skill", "uwork", "技能创建", "旧", "draft",
                "manual", null, null, null, null, null, Timestamp.from(Instant.now()),
                "icon-keep", "old-name", null);
        when(capabilities.findCapability(CAPABILITY_ID)).thenReturn(Optional.of(row));
        store.open(CAPABILITY_ID, null, ACTOR);

        service.writeFile(CAPABILITY_ID, "SKILL.md", "---\nname: skill-creator\n---\n# 正文\n");

        // 镜像语义：制品无 description 即清空派生摘要（不保留旧值）
        verify(capabilities).updateCapabilityDerived(CAPABILITY_ID, "skill-creator", null);
    }

    @Test
    void writeSkillMdRejectsOverlongNameWithoutWriting() {
        CapabilityDO row = new CapabilityDO(CAPABILITY_ID, "skill", "uwork", "技能创建", "旧", "draft",
                "manual", null, null, null, null, null, Timestamp.from(Instant.now()),
                "icon-keep", "old-name", null);
        when(capabilities.findCapability(CAPABILITY_ID)).thenReturn(Optional.of(row));
        store.open(CAPABILITY_ID, null, ACTOR);
        store.write(CAPABILITY_ID, "SKILL.md", validSkillMd());

        String overlong = "a".repeat(129);
        assertThatThrownBy(() -> service.writeFile(CAPABILITY_ID, "SKILL.md",
                "---\nname: " + overlong + "\ndescription: 描述\n---\n# 正文\n"))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_SKILL_MD_INVALID));
        assertThat(new String(store.read(CAPABILITY_ID, "SKILL.md"), StandardCharsets.UTF_8))
                .isEqualTo(validSkillMd());
        verify(capabilities, never()).updateCapabilityDerived(any(), any(), any());
    }

    @Test
    void publishManifestUsesOperatorDisplayAndDerivedSummary() throws IOException {
        CapabilityDO row = new CapabilityDO(CAPABILITY_ID, "skill", "uwork", "技能创建", "旧", "draft",
                "manual", null, null, null, null, null, Timestamp.from(Instant.now()),
                "icon-keep", "old-name", "运营覆盖");
        when(capabilities.findCapability(CAPABILITY_ID)).thenReturn(Optional.of(row));
        store.open(CAPABILITY_ID, null, ACTOR);
        store.write(CAPABILITY_ID, "SKILL.md",
                "---\nname: skill-creator\ndisplay-name: 新名字\ndescription: 新描述\n---\n# 正文\n");
        when(capabilities.listVersions(CAPABILITY_ID, false)).thenReturn(List.of());
        when(admin.uploadBytes(eq(CAPABILITY_ID), eq("1.0.0"), any()))
                .thenReturn(versionRow("1.0.0", "draft", "k1"));
        when(admin.publish(CAPABILITY_ID, "1.0.0"))
                .thenReturn(versionRow("1.0.0", "published", "k1"));

        service.publish(ACTOR, CAPABILITY_ID, "1.0.0", null);

        ArgumentCaptor<byte[]> bytes = ArgumentCaptor.forClass(byte[].class);
        verify(admin).uploadBytes(eq(CAPABILITY_ID), eq("1.0.0"), bytes.capture());
        Map<String, String> entries = unzip(bytes.getValue());
        assertThat(entries.get("capability.json"))
                .contains("\"display_name\":\"技能创建\"")
                .contains("\"summary\":\"新描述\"");
        assertThat(entries.get("SKILL.md")).contains("name: skill-creator");
    }

    @Test
    void publishCarriesCapabilityIconKeyInManifest() throws IOException {
        CapabilityDO row = new CapabilityDO(CAPABILITY_ID, "skill", "uwork", "周报助手", "汇总", "draft",
                "manual", null, null, null, null, null, Timestamp.from(Instant.now()),
                "icon-keep", "report", null);
        when(capabilities.findCapability(CAPABILITY_ID)).thenReturn(Optional.of(row));
        store.open(CAPABILITY_ID, null, ACTOR);
        store.write(CAPABILITY_ID, "SKILL.md", validSkillMd());
        when(capabilities.listVersions(CAPABILITY_ID, false)).thenReturn(List.of());
        when(admin.uploadBytes(eq(CAPABILITY_ID), eq("1.0.0"), any()))
                .thenReturn(versionRow("1.0.0", "draft", "k1"));
        when(admin.publish(CAPABILITY_ID, "1.0.0"))
                .thenReturn(versionRow("1.0.0", "published", "k1"));

        service.publish(ACTOR, CAPABILITY_ID, "1.0.0", null);

        ArgumentCaptor<byte[]> bytes = ArgumentCaptor.forClass(byte[].class);
        verify(admin).uploadBytes(eq(CAPABILITY_ID), eq("1.0.0"), bytes.capture());
        assertThat(unzip(bytes.getValue()).get("capability.json"))
                .contains("\"icon_key\":\"icon-keep\"");
    }

    @Test
    void revertCopiesLatestPublishedArchiveAsBaseline() throws IOException {
        byte[] archive = zipOf(new LinkedHashMap<>(Map.of(
                "capability.json", "{}",
                "SKILL.md", "---\nname: report\n---\n# 已发布\n",
                "scripts/run.py", "print('v2')\n")));
        String archiveKey = artifacts.put(
                CAPABILITY_ID + "/2.0.0/" + DigestUtil.sha256Hex(archive) + ".zip", archive);
        when(capabilities.findCapability(CAPABILITY_ID))
                .thenReturn(Optional.of(capabilityRow("published")));
        when(capabilities.listVersions(CAPABILITY_ID, true)).thenReturn(List.of(
                versionRow("1.9.0", "published", "missing"),
                versionRow("2.0.0", "published", archiveKey)));

        Map<String, Object> result = service.revert(ACTOR, CAPABILITY_ID);

        assertThat(result.get("base_version")).isEqualTo("2.0.0");
        assertThat(store.find(CAPABILITY_ID).orElseThrow().baseVersion()).isEqualTo("2.0.0");
        assertThat(store.list(CAPABILITY_ID)).extracting(SkillDraftStore.FileEntry::path)
                .containsExactly("SKILL.md", "scripts/run.py");
        assertThat(new String(store.read(CAPABILITY_ID, "scripts/run.py"), StandardCharsets.UTF_8))
                .isEqualTo("print('v2')\n");
    }

    @Test
    void revertRejectedWhenNotPublished() {
        when(capabilities.findCapability(CAPABILITY_ID))
                .thenReturn(Optional.of(capabilityRow("draft")));
        assertThatThrownBy(() -> service.revert(ACTOR, CAPABILITY_ID))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_DRAFT_STATE_INVALID));
    }

    @Test
    void publishRejectsMissingFrontmatterAndKeepsWorkspace() {
        prepareDraftWorkspace("---\n" + "没有闭合 frontmatter\n");
        assertThatThrownBy(() -> service.publish(ACTOR, CAPABILITY_ID, "1.0.0", "首版"))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_SKILL_MD_INVALID));
        verify(admin, never()).uploadBytes(any(), any(), any());
        assertThat(store.find(CAPABILITY_ID)).isPresent();
    }

    @Test
    void publishRequiresStrictlyIncreasingVersion() throws IOException {
        prepareDraftWorkspace(validSkillMd());
        when(capabilities.listVersions(CAPABILITY_ID, false)).thenReturn(List.of(
                versionRow("1.0.0", "published", "k1"),
                versionRow("1.10.0", "draft", "k2")));

        assertThatThrownBy(() -> service.publish(ACTOR, CAPABILITY_ID, "1.10.0", null))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_VERSION_EXISTS));
        assertThatThrownBy(() -> service.publish(ACTOR, CAPABILITY_ID, "1.2.0", null))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("严格大于");
        verify(admin, never()).uploadBytes(any(), any(), any());
    }

    @Test
    void publishBuildsPackageWithResourcesUploadsPublishesAndClearsDraft() throws IOException {
        prepareDraftWorkspace(validSkillMd());
        store.write(CAPABILITY_ID, "scripts/run.py", "print('hi')\n");
        when(capabilities.listVersions(CAPABILITY_ID, false)).thenReturn(List.of(
                versionRow("1.0.0", "published", "k1")));
        when(admin.uploadBytes(eq(CAPABILITY_ID), eq("2.0.0"), any()))
                .thenReturn(versionRow("2.0.0", "draft", "k2"));
        when(admin.publish(CAPABILITY_ID, "2.0.0"))
                .thenReturn(versionRow("2.0.0", "published", "k2"));

        Map<String, Object> result = service.publish(ACTOR, CAPABILITY_ID, "2.0.0", "新增脚本");

        assertThat(result.get("status")).isEqualTo("published");
        ArgumentCaptor<byte[]> bytes = ArgumentCaptor.forClass(byte[].class);
        verify(admin).uploadBytes(eq(CAPABILITY_ID), eq("2.0.0"), bytes.capture());
        Map<String, String> entries = unzip(bytes.getValue());
        assertThat(entries).containsKeys("capability.json", "SKILL.md", "scripts/run.py");
        assertThat(entries.get("SKILL.md")).contains("name: report");
        // 组包写入作者声明摘要（C3）：取发布时 frontmatter description
        assertThat(entries.get("capability.json")).contains("\"summary\":\"汇总一周文档\"");
        assertThat(entries.get("scripts/run.py")).isEqualTo("print('hi')\n");
        // 发布成功清草稿
        assertThat(store.find(CAPABILITY_ID)).isEmpty();
        assertThat(store.list(CAPABILITY_ID)).isEmpty();
    }

    @Test
    void publishUploadFailureKeepsDraftWorkspace() {
        prepareDraftWorkspace(validSkillMd());
        when(capabilities.listVersions(CAPABILITY_ID, false)).thenReturn(List.of());
        when(admin.uploadBytes(eq(CAPABILITY_ID), eq("1.0.0"), any()))
                .thenThrow(new ApiException(ApiError.CAPABILITY_MANIFEST_INVALID,
                        org.springframework.http.HttpStatus.BAD_REQUEST, "扫描拒绝"));

        assertThatThrownBy(() -> service.publish(ACTOR, CAPABILITY_ID, "1.0.0", null))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_MANIFEST_INVALID));
        assertThat(store.find(CAPABILITY_ID)).isPresent();
        assertThat(store.list(CAPABILITY_ID)).isNotEmpty();
        verify(admin, never()).publish(any(), any());
    }

    // ---- 发布闸（2026-12-04 D4/C4） ----

    @Test
    void publishRejectsMissingDescriptionAndKeepsDraft() {
        prepareDraftWorkspace("---\nname: report\n---\n# 周报\n");

        assertThatThrownBy(() -> service.publish(ACTOR, CAPABILITY_ID, "1.0.0", "首版"))
                .isInstanceOfSatisfying(ApiException.class, e -> {
                    assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_SKILL_MD_INVALID);
                    assertThat(e.getMessage()).contains("name/description");
                });
        verify(admin, never()).uploadBytes(any(), any(), any());
        assertThat(store.find(CAPABILITY_ID)).isPresent();
    }

    @Test
    void publishSucceedsAfterAddingDescriptionAtSameVersion() {
        prepareDraftWorkspace("---\nname: report\n---\n# 周报\n");
        assertThatThrownBy(() -> service.publish(ACTOR, CAPABILITY_ID, "1.0.0", null))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_SKILL_MD_INVALID));

        // 补齐 description 后同版本重试成功（发布失败未回收版本行，可继续编辑）
        store.write(CAPABILITY_ID, "SKILL.md", validSkillMd());
        when(capabilities.listVersions(CAPABILITY_ID, false)).thenReturn(List.of());
        when(admin.uploadBytes(eq(CAPABILITY_ID), eq("1.0.0"), any()))
                .thenReturn(versionRow("1.0.0", "draft", "k1"));
        when(admin.publish(CAPABILITY_ID, "1.0.0"))
                .thenReturn(versionRow("1.0.0", "published", "k1"));

        Map<String, Object> result = service.publish(ACTOR, CAPABILITY_ID, "1.0.0", null);

        assertThat(result.get("status")).isEqualTo("published");
        assertThat(store.find(CAPABILITY_ID)).isEmpty();
    }

    @Test
    void blankCreatedDraftPublishesWithPlaceholderDescription() {
        when(capabilities.findCapability(anyString())).thenReturn(Optional.empty());
        Map<String, Object> created = service.createDraft(ACTOR, null, "占位技能", null, null);
        String id = (String) created.get("capability_id");
        when(capabilities.findCapability(id)).thenReturn(Optional.of(capabilityRow("draft")));
        when(capabilities.listVersions(id, false)).thenReturn(List.of());
        when(admin.uploadBytes(eq(id), eq("1.0.0"), any()))
                .thenReturn(versionRow("1.0.0", "draft", "k1"));
        when(admin.publish(id, "1.0.0")).thenReturn(versionRow("1.0.0", "published", "k1"));

        Map<String, Object> result = service.publish(ACTOR, id, "1.0.0", null);

        assertThat(result.get("status")).isEqualTo("published");
    }

    // ---- 夹具 ----

    private void prepareDraftWorkspace(String skillMd) {
        when(capabilities.findCapability(CAPABILITY_ID))
                .thenReturn(Optional.of(capabilityRow("draft")));
        store.open(CAPABILITY_ID, null, ACTOR);
        store.write(CAPABILITY_ID, "SKILL.md", skillMd);
    }

    private static String validSkillMd() {
        return "---\nname: report\ndisplay-name: 周报助手\ndescription: 汇总一周文档\n---\n# 周报\n";
    }

    private static CapabilityDO capabilityRow(String status) {
        return new CapabilityDO(CAPABILITY_ID, "skill", "uwork", "周报助手", "汇总", status,
                "manual", null, null, null, null, null, Timestamp.from(Instant.now()),
                "icon-keep");
    }

    private static CapabilityVersionDO versionRow(String version, String status, String archiveKey) {
        return new CapabilityVersionDO("ver" + version.replace(".", ""), CAPABILITY_ID, version,
                "a".repeat(64), archiveKey, "sig", "[]", "{}", status, null,
                Timestamp.from(Instant.now()));
    }

    private static byte[] zipOf(LinkedHashMap<String, String> entries) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(out)) {
            for (Map.Entry<String, String> entry : entries.entrySet()) {
                zip.putNextEntry(new ZipEntry(entry.getKey()));
                zip.write(entry.getValue().getBytes(StandardCharsets.UTF_8));
            }
        }
        return out.toByteArray();
    }

    /** 手工构造带符号链接外部属性的最小 zip（central directory 高 16 位=0xA000；zip 为小端序）。 */
    private static byte[] symlinkZip(String linkName, String target) throws IOException {
        byte[] name = linkName.getBytes(StandardCharsets.UTF_8);
        byte[] data = target.getBytes(StandardCharsets.UTF_8);
        java.util.zip.CRC32 crc = new java.util.zip.CRC32();
        crc.update(data);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        writeIntLE(out, 0x04034b50);
        writeShortLE(out, 20);
        writeShortLE(out, 0);
        writeShortLE(out, 0);
        writeShortLE(out, 0);
        writeShortLE(out, 0);
        writeIntLE(out, (int) crc.getValue());
        writeIntLE(out, data.length);
        writeIntLE(out, data.length);
        writeShortLE(out, name.length);
        writeShortLE(out, 0);
        out.write(name);
        out.write(data);
        int localSize = out.size();
        writeIntLE(out, 0x02014b50);
        writeShortLE(out, 0x031E);
        writeShortLE(out, 20);
        writeShortLE(out, 0);
        writeShortLE(out, 0);
        writeShortLE(out, 0);
        writeShortLE(out, 0);
        writeIntLE(out, (int) crc.getValue());
        writeIntLE(out, data.length);
        writeIntLE(out, data.length);
        writeShortLE(out, name.length);
        writeShortLE(out, 0);
        writeShortLE(out, 0);
        writeShortLE(out, 0);
        writeShortLE(out, 0);
        writeIntLE(out, 0xA1FF0000); // unix mode 0xA000（符号链接）
        writeIntLE(out, 0);
        out.write(name);
        int cdSize = out.size() - localSize;
        writeIntLE(out, 0x06054b50);
        writeShortLE(out, 0);
        writeShortLE(out, 0);
        writeShortLE(out, 1);
        writeShortLE(out, 1);
        writeIntLE(out, cdSize);
        writeIntLE(out, localSize);
        writeShortLE(out, 0);
        return out.toByteArray();
    }

    private static void writeShortLE(ByteArrayOutputStream out, int value) {
        out.write(value & 0xFF);
        out.write((value >>> 8) & 0xFF);
    }

    private static void writeIntLE(ByteArrayOutputStream out, int value) {
        out.write(value & 0xFF);
        out.write((value >>> 8) & 0xFF);
        out.write((value >>> 16) & 0xFF);
        out.write((value >>> 24) & 0xFF);
    }

    private static Map<String, String> unzip(byte[] archive) throws IOException {
        Map<String, String> entries = new LinkedHashMap<>();
        try (ZipInputStream zip = new ZipInputStream(new ByteArrayInputStream(archive))) {
            ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                entries.put(entry.getName(), new String(zip.readAllBytes(), StandardCharsets.UTF_8));
            }
        }
        return entries;
    }

    /** 分类字典内存夹具（同 PluginUploadServiceTest 口径，无真库）。 */
    private static final class InMemoryCategoryStore implements CapabilityCategoryStore {

        private final Map<String, CapabilityCategoryService.CategoryRow> rows = new LinkedHashMap<>();

        void seed(String code, List<String> appliesTo, String status) {
            rows.put(code, new CapabilityCategoryService.CategoryRow(
                    code, code, null, appliesTo, 0, status, null));
        }

        @Override
        public Optional<CapabilityCategoryService.CategoryRow> findByCode(String code) {
            return Optional.ofNullable(rows.get(code));
        }

        @Override
        public List<CapabilityCategoryService.CategoryRow> listPublished(String kind) {
            return List.of();
        }

        @Override
        public List<CapabilityCategoryService.CategoryRow> listAll() {
            return List.copyOf(rows.values());
        }

        @Override
        public void insert(CapabilityCategoryService.CategoryRow row) {
            rows.put(row.code(), row);
        }

        @Override
        public void updateMeta(String code, String label, String description,
                               List<String> appliesTo, int sortOrder) {
            throw new UnsupportedOperationException();
        }

        @Override
        public void updateStatus(String code, String status) {
            throw new UnsupportedOperationException();
        }
    }

    /** 草稿行内存夹具（同 SkillDraftStoreTest 口径）。 */
    private static final class InMemoryDraftRowStore implements CapabilityDraftRowStore {

        private final Map<String, SkillDraftStore.DraftRow> rows = new LinkedHashMap<>();

        @Override
        public Optional<SkillDraftStore.DraftRow> find(String capabilityId) {
            return Optional.ofNullable(rows.get(capabilityId));
        }

        @Override
        public void upsert(String capabilityId, String baseVersion, String actor) {
            rows.put(capabilityId, new SkillDraftStore.DraftRow(
                    capabilityId, baseVersion, actor, new Timestamp(System.currentTimeMillis())));
        }

        @Override
        public void delete(String capabilityId) {
            rows.remove(capabilityId);
        }
    }
}