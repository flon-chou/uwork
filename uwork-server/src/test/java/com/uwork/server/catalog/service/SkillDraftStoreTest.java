package com.uwork.server.catalog.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.uwork.server.catalog.storage.LocalArtifactStorage;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.config.ArtifactLocalProperties;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * 技能草稿工作区存储单测（§3.17 draft 端点、U-12 存量数据清理口径）：drafts/{capability_id}/
 * 相对键经 ArtifactStorage 读写（键校验在 ArtifactKeys）；路径穿越/绝对路径/白名单外扩展名拒绝；读写删列清往返；
 * 草稿行登记存在性与基线版本。仓储用内存夹具，文件走真实磁盘。
 */
class SkillDraftStoreTest {

    private static final String CAPABILITY_ID = "skaaaaaaaaaa";

    @TempDir
    Path directory;

    private InMemoryDraftRowStore rows;
    private SkillDraftStore store;

    @BeforeEach
    void setUp() {
        rows = new InMemoryDraftRowStore();
        ArtifactLocalProperties properties = new ArtifactLocalProperties();
        properties.setDir(directory.toString());
        store = new SkillDraftStore(new LocalArtifactStorage(properties), rows);
    }

    @Test
    void openRegistersDraftRowWithBaseVersion() {
        store.open(CAPABILITY_ID, "1.2.0", "acct00000001");

        SkillDraftStore.DraftRow row = store.find(CAPABILITY_ID).orElseThrow();
        assertThat(row.capabilityId()).isEqualTo(CAPABILITY_ID);
        assertThat(row.baseVersion()).isEqualTo("1.2.0");
        assertThat(row.updatedBy()).isEqualTo("acct00000001");
    }

    @Test
    void writeReadListDeleteRoundtrip() {
        store.open(CAPABILITY_ID, null, "acct00000001");

        store.write(CAPABILITY_ID, "SKILL.md", "# 标题\n");
        store.write(CAPABILITY_ID, "scripts/run.py", "print('hi')\n");

        assertThat(store.read(CAPABILITY_ID, "SKILL.md"))
                .isEqualTo("# 标题\n".getBytes(StandardCharsets.UTF_8));
        List<SkillDraftStore.FileEntry> files = store.list(CAPABILITY_ID);
        assertThat(files).extracting(SkillDraftStore.FileEntry::path)
                .containsExactly("SKILL.md", "scripts/run.py");
        assertThat(files.get(1).size()).isEqualTo("print('hi')\n".length());

        store.delete(CAPABILITY_ID, "scripts/run.py");
        assertThat(store.list(CAPABILITY_ID)).extracting(SkillDraftStore.FileEntry::path)
                .containsExactly("SKILL.md");
        assertThatThrownBy(() -> store.read(CAPABILITY_ID, "scripts/run.py"))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_DRAFT_NOT_FOUND));
    }

    @Test
    void rejectsTraversalAndAbsolutePaths() {
        store.open(CAPABILITY_ID, null, "acct00000001");

        for (String bad : List.of("../evil.md", "a/../../evil.md", "/etc/passwd",
                "\\\\evil.md", "a//b.md", "..")) {
            assertThatThrownBy(() -> store.write(CAPABILITY_ID, bad, "x"))
                    .as("路径应拒绝：" + bad)
                    .isInstanceOfSatisfying(ApiException.class, e ->
                            assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_DRAFT_PATH_INVALID));
        }
        assertThatThrownBy(() -> store.read(CAPABILITY_ID, "../SKILL.md"))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_DRAFT_PATH_INVALID));
    }

    @Test
    void rejectsExtensionOutsideWhitelistButAllowsUpperCase() {
        store.open(CAPABILITY_ID, null, "acct00000001");

        for (String bad : List.of("evil.exe", "lib.dll", "noext", "a/b.", "run.bat")) {
            assertThatThrownBy(() -> store.write(CAPABILITY_ID, bad, "x"))
                    .as("扩展名应拒绝：" + bad)
                    .isInstanceOfSatisfying(ApiException.class, e ->
                            assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_DRAFT_PATH_INVALID));
        }
        store.write(CAPABILITY_ID, "README.MD", "# 大小写不敏感\n");
        assertThat(store.list(CAPABILITY_ID)).hasSize(1);
    }

    @Test
    void importEntryAllowsExtensionlessFilesButStillGuardsPaths() {
        store.open(CAPABILITY_ID, null, "acct00000001");

        // 导入包内的无扩展名资源（如 LICENSE）按 AC 口径保留；路径安全不变
        store.writeImported(CAPABILITY_ID, "LICENSE", "MIT".getBytes(StandardCharsets.UTF_8));
        assertThat(store.list(CAPABILITY_ID)).extracting(SkillDraftStore.FileEntry::path)
                .containsExactly("LICENSE");
        assertThatThrownBy(() -> store.writeImported(
                CAPABILITY_ID, "../evil", "x".getBytes(StandardCharsets.UTF_8)))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_DRAFT_PATH_INVALID));
    }

    @Test
    void clearRemovesWorkspaceAndRow() {
        store.open(CAPABILITY_ID, null, "acct00000001");
        store.write(CAPABILITY_ID, "SKILL.md", "# 标题\n");

        store.clear(CAPABILITY_ID);

        assertThat(store.find(CAPABILITY_ID)).isEmpty();
        assertThat(store.list(CAPABILITY_ID)).isEmpty();
        assertThatThrownBy(() -> store.read(CAPABILITY_ID, "SKILL.md"))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_DRAFT_NOT_FOUND));
        // 幂等：重复清理不报错
        store.clear(CAPABILITY_ID);
    }

    @Test
    void listOnMissingWorkspaceReturnsEmpty() {
        assertThat(store.list("skbbbbbbbbbb")).isEmpty();
    }

    /** 草稿行内存夹具（无真库；Jdbc 实现在 SkillDraftStore 文件尾部）。 */
    private static final class InMemoryDraftRowStore implements CapabilityDraftRowStore {

        private final Map<String, SkillDraftStore.DraftRow> rows = new LinkedHashMap<>();

        @Override
        public Optional<SkillDraftStore.DraftRow> find(String capabilityId) {
            return Optional.ofNullable(rows.get(capabilityId));
        }

        @Override
        public void upsert(String capabilityId, String baseVersion, String actor) {
            rows.put(capabilityId, new SkillDraftStore.DraftRow(
                    capabilityId, baseVersion, actor, new java.sql.Timestamp(System.currentTimeMillis())));
        }

        @Override
        public void delete(String capabilityId) {
            rows.remove(capabilityId);
        }
    }
}