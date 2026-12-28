package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import com.uwork.server.platform.mail.manager.DevLogMailSender;
import tools.jackson.databind.ObjectMapper;

/**
 * 制品上架流水线（US-PLT-02/03 后端）：旅程 A 全链、解析三分类、同版本重复发布红验（HAZARD-05）、
 * 下架保留制品、回滚纯状态机、发布记录含 sha256/签名/扫描结论、全部写操作 operator 审计。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class CapabilityAdminIT extends ItBase {

    private static final ObjectMapper JSON = new ObjectMapper();

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired DevLogMailSender mailBox;

    String operatorToken;

    @BeforeEach
    void clean() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_capability_version");
        jdbc.update("DELETE FROM business_capability");
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "catalog-op@example.com");
    }

    /** T10 发布-2：并发发布同草稿——唯一合法成功，冲突 PUBLISH_STATE_CONFLICT，不重复成功审计。 */
    @Test
    void concurrentPublishOnlyOneSucceeds() throws Exception {
        String capabilityId = createCapability("skill");
        byte[] zip = zip(new String[]{"capability.json",
                "{\"capability_id\":\"skaaaaaaaaaa\",\"kind\":\"skill\",\"version\":\"1.0.0\",\"display_name\":\"demo-skill\"}",
                "SKILL.md", "# demo"});
        upload(capabilityId, "1.0.0", zip).andExpect(status().isOk());
        java.util.concurrent.ExecutorService pool =
                java.util.concurrent.Executors.newFixedThreadPool(2);
        java.util.concurrent.CountDownLatch start = new java.util.concurrent.CountDownLatch(1);
        java.util.List<java.util.concurrent.Future<Integer>> outcomes = new java.util.ArrayList<>();
        for (int i = 0; i < 2; i++) {
            outcomes.add(pool.submit(() -> {
                start.await();
                return mvc.perform(post("/api/v1/admin/capabilities/" + capabilityId
                                        + "/versions/1.0.0/publish")
                                .header("Authorization", ItAccounts.bearer(operatorToken)))
                        .andReturn().getResponse().getStatus();
            }));
        }
        start.countDown();
        int ok = 0;
        int conflict = 0;
        for (var future : outcomes) {
            int status = future.get(30, java.util.concurrent.TimeUnit.SECONDS);
            if (status == 200) {
                ok++;
            } else if (status == 409) {
                conflict++;
            }
        }
        pool.shutdownNow();
        assertThat(ok).isEqualTo(1);
        assertThat(conflict).isEqualTo(1);
        Integer audits = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action ="
                        + " 'admin.capability.version.published'",
                Integer.class);
        assertThat(audits).isEqualTo(1);
    }

    /** M3：删除与发布并发——能力行锁串行，只出现两种合法结局，无孤儿版本/悬挂能力面。 */
    @Test
    void concurrentDeleteAndPublishStayConsistent() throws Exception {
        String capabilityId = createCapability("skill", "并发删除发布", "it");
        byte[] zip = zip(new String[]{"capability.json",
                "{\"capability_id\":\"skbbbbbbbbbb\",\"kind\":\"skill\",\"version\":\"1.0.0\",\"display_name\":\"demo-skill\"}",
                "SKILL.md", "# demo"});
        upload(capabilityId, "1.0.0", zip).andExpect(status().isOk());
        publish(capabilityId, "1.0.0").andExpect(status().isOk());
        // 版本与能力均回 retired：删除与「retired→published」在合法前态下竞争
        mvc.perform(post("/api/v1/admin/capabilities/" + capabilityId
                        + "/versions/1.0.0/retire")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk());
        mvc.perform(post("/api/v1/admin/capabilities/" + capabilityId + "/retire")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk());

        java.util.concurrent.ExecutorService pool =
                java.util.concurrent.Executors.newFixedThreadPool(2);
        java.util.concurrent.CountDownLatch start = new java.util.concurrent.CountDownLatch(1);
        var deleteFuture = pool.submit(() -> {
            start.await();
            return mvc.perform(delete("/api/v1/admin/capabilities/" + capabilityId)
                            .header("Authorization", ItAccounts.bearer(operatorToken)))
                    .andReturn().getResponse().getStatus();
        });
        var publishFuture = pool.submit(() -> {
            start.await();
            return mvc.perform(post("/api/v1/admin/capabilities/" + capabilityId
                                    + "/versions/1.0.0/publish")
                            .header("Authorization", ItAccounts.bearer(operatorToken)))
                    .andReturn().getResponse().getStatus();
        });
        start.countDown();
        int deleteStatus = deleteFuture.get(30, java.util.concurrent.TimeUnit.SECONDS);
        int publishStatus = publishFuture.get(30, java.util.concurrent.TimeUnit.SECONDS);
        pool.shutdownNow();

        Integer capabilityRows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability WHERE capability_id = ?",
                Integer.class, capabilityId);
        Integer versionRows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability_version WHERE capability_id = ?",
                Integer.class, capabilityId);
        if (deleteStatus == 200) {
            // 删除成功：可能删除先行（发布 404），或发布先行后删除（发布 200，retired 能力仍可删）；
            // 两种串行结局都不得留下行/版本残留
            assertThat(publishStatus)
                    .as("delete=%s rows=%s versions=%s", deleteStatus, capabilityRows, versionRows)
                    .isIn(200, 404);
            assertThat(capabilityRows).isZero();
            assertThat(versionRows).isZero();
        } else {
            // 发布先行：能力回到 published → 删除 409；版本仍为 published
            assertThat(deleteStatus).isEqualTo(409);
            assertThat(publishStatus).isEqualTo(200);
            assertThat(capabilityRows).isEqualTo(1);
            assertThat(jdbc.queryForObject(
                    "SELECT status FROM business_capability WHERE capability_id = ?",
                    String.class, capabilityId)).isEqualTo("published");
            assertThat(jdbc.queryForObject(
                    "SELECT status FROM business_capability_version"
                            + " WHERE capability_id = ? AND version = '1.0.0'",
                    String.class, capabilityId)).isEqualTo("published");
        }
    }

    @Test
    void journeyA_uploadParseScanDraftPublishVisibleAndDownloadable() throws Exception {
        String capabilityId = createCapability("skill");
        byte[] zip = zip(new String[]{
                "capability.json",
                "{\"capability_id\":\"skaaaaaaaaaa\",\"kind\":\"skill\",\"version\":\"1.0.0\",\"display_name\":\"demo-skill\",\"permissions\":[\"fs.read\"]}",
                "SKILL.md", "# demo"});
        MvcResult uploaded = upload(capabilityId, "1.0.0", zip)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("draft"))
                .andExpect(jsonPath("$.archive_sha256").isString())
                .andExpect(jsonPath("$.signature").isString())
                .andExpect(jsonPath("$.capability_json.uwork_scan.verdict").value("structural-pass"))
                .andReturn();
        // 发布记录含 sha256/签名/扫描结论（DB 侧断言，US-PLT-02 GWT）
        String sha256 = JSON.readTree(uploaded.getResponse().getContentAsString())
                .path("archive_sha256").asString();
        var row = jdbc.queryForMap(
                "SELECT archive_sha256, signature, manifest FROM business_capability_version"
                        + " WHERE capability_id = ? AND version = '1.0.0'",
                capabilityId);
        assertThat(row.get("archive_sha256")).isEqualTo(sha256);
        assertThat(((String) row.get("signature"))).isNotBlank();
        assertThat((String) row.get("manifest")).contains("structural-pass");
        assertThat((String) row.get("manifest")).contains("非内容级恶意代码扫描");

        publish(capabilityId, "1.0.0").andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("published"))
                .andExpect(jsonPath("$.published_at").isString());
        // 市场可见（含能力级来源与 capability_json：手工创建默认 manual＋空来源列）
        mvc.perform(get("/api/v1/capabilities?kind=skill"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(1))
                .andExpect(jsonPath("$.items[0].capability_id").value(capabilityId))
                .andExpect(jsonPath("$.items[0].source_type").value("manual"))
                .andExpect(jsonPath("$.items[0].source_external_id").doesNotExist())
                .andExpect(jsonPath("$.items[0].versions[0].version").value("1.0.0"))
                .andExpect(jsonPath("$.items[0].versions[0].capability_json.uwork_scan.verdict")
                        .value("structural-pass"));
        // 下载 sha256 与 Content-Length 一致
        MvcResult download = mvc.perform(get("/api/v1/capabilities/" + capabilityId
                        + "/versions/1.0.0/archive")
                        .header("Authorization", ItAccounts.bearer(userToken())))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(download.getResponse().getHeader("X-UWork-Archive-Sha256")).isEqualTo(sha256);
        assertThat(download.getResponse().getContentLength()).isEqualTo(zip.length);
        assertThat(download.getResponse().getContentAsByteArray()).isEqualTo(zip);
        // 写操作 operator 审计（创建/上传/发布）
        Integer operatorAudits = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE actor_type = 'operator'"
                        + " AND action LIKE 'admin.capability%'",
                Integer.class);
        assertThat(operatorAudits).isEqualTo(3);
    }

    @Test
    void parsingThreeCategoryErrors() throws Exception {
        String capabilityId = createCapability("skill");
        // ① 缺清单
        upload(capabilityId, "1.0.0", zip(new String[] {"SKILL.md", "# no manifest"}))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("CAPABILITY_MANIFEST_MISSING"));
        // ② 字段非法（缺 display_name）
        upload(capabilityId, "1.0.0", zip(new String[] {
                "capability.json",
                "{\"capability_id\":\"skaaaaaaaaaa\",\"kind\":\"skill\",\"version\":\"1.0.0\"}"}))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("CAPABILITY_MANIFEST_INVALID"));
        // ②b kind 不一致
        upload(capabilityId, "1.0.0", zip(new String[] {
                "capability.json",
                "{\"capability_id\":\"skaaaaaaaaaa\",\"kind\":\"plugin\",\"version\":\"1.0.0\",\"display_name\":\"x\"}"}))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("CAPABILITY_MANIFEST_INVALID"));
        // ③ 含符号链接
        upload(capabilityId, "1.0.0", symlinkZip())
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("CAPABILITY_SYMLINK_FOUND"));
        // 失败后无版本行残留
        Integer versions = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability_version WHERE capability_id = ?",
                Integer.class, capabilityId);
        assertThat(versions).isZero();
    }

    @Test
    void duplicateVersionUploadAndRepublishAreRejected() throws Exception {
        String capabilityId = createCapability("skill");
        byte[] zip = validSkillZip("1.0.0");
        upload(capabilityId, "1.0.0", zip).andExpect(status().isOk());
        publish(capabilityId, "1.0.0").andExpect(status().isOk());
        // 同版本重复上传 → 409
        upload(capabilityId, "1.0.0", zip)
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("CAPABILITY_VERSION_EXISTS"));
        // 同版本重复发布 → 409 PUBLISH_STATE_CONFLICT（T10 已登记冲突码；HAZARD-05 版本不可变不变）
        publish(capabilityId, "1.0.0")
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("PUBLISH_STATE_CONFLICT"));
    }

    @Test
    void retireHidesFromMarketButKeepsArchiveFile() throws Exception {
        String capabilityId = createCapability("plugin");
        upload(capabilityId, "1.0.0", validPluginZip("1.0.0")).andExpect(status().isOk());
        publish(capabilityId, "1.0.0").andExpect(status().isOk());
        String archiveUrl = jdbc.queryForObject(
                "SELECT archive_url FROM business_capability_version WHERE capability_id = ?",
                String.class, capabilityId);
        // 下架：市场不再返回、制品文件仍在（US-PLT-03）
        mvc.perform(post("/api/v1/admin/capabilities/" + capabilityId + "/retire")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("retired"));
        mvc.perform(get("/api/v1/capabilities"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(0));
        mvc.perform(get("/api/v1/capabilities/" + capabilityId))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("CAPABILITY_NOT_FOUND"));
        assertThat(Files.exists(Paths.get("target/it-artifacts").resolve(archiveUrl))).isTrue();
        // 版本行与制品记录未删
        Integer rows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability_version WHERE capability_id = ?",
                Integer.class, capabilityId);
        assertThat(rows).isEqualTo(1);
    }

    @Test
    void rollbackToPreviousPublishedVersionKeepsContent() throws Exception {
        String capabilityId = createCapability("skill");
        upload(capabilityId, "1.0.0", validSkillZip("1.0.0")).andExpect(status().isOk());
        publish(capabilityId, "1.0.0").andExpect(status().isOk());
        upload(capabilityId, "1.2.0", validSkillZip("1.2.0")).andExpect(status().isOk());
        publish(capabilityId, "1.2.0").andExpect(status().isOk());
        String shaBefore = jdbc.queryForObject(
                "SELECT archive_sha256 FROM business_capability_version"
                        + " WHERE capability_id = ? AND version = '1.0.0'",
                String.class, capabilityId);
        // 回滚（P-11 纯状态机）＝当前最新 published 置 retired；上一 published 版本仍在发布
        mvc.perform(post("/api/v1/admin/capabilities/" + capabilityId + "/versions/1.2.0/retire")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("retired"));
        // retired→published 复置路径：把 1.0.0 退役后再复置发布（内容不变）
        mvc.perform(post("/api/v1/admin/capabilities/" + capabilityId + "/versions/1.0.0/retire")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk());
        publish(capabilityId, "1.0.0").andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("published"));
        // 市场唯一在发布版本为 1.0.0，内容（sha256）未变
        MvcResult detail = mvc.perform(get("/api/v1/capabilities/" + capabilityId))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(JSON.readTree(detail.getResponse().getContentAsString())
                .path("versions").size()).isEqualTo(1);
        assertThat(JSON.readTree(detail.getResponse().getContentAsString())
                .path("versions").get(0).path("version").asString()).isEqualTo("1.0.0");
        String shaAfter = jdbc.queryForObject(
                "SELECT archive_sha256 FROM business_capability_version"
                        + " WHERE capability_id = ? AND version = '1.0.0'",
                String.class, capabilityId);
        assertThat(shaAfter).isEqualTo(shaBefore);
    }

    /** 管理面列表：keyword（名称/摘要 LIKE）/source/category（unclassified 哨兵）/sort（latest/name）组合。 */
    @Test
    void adminListSupportsKeywordSourceCategoryAndSort() throws Exception {
        String alpha = createCapability("skill", "alpha-skill", "档案整理能力");
        String beta = createCapability("skill", "beta-skill", "公文校对能力");
        String gamma = createCapability("skill", "gamma-skill", "合同审核能力");
        // 显式时间戳保证 latest 排序可判定（同批创建可能落在同一秒）
        jdbc.update("UPDATE business_capability SET created_at = '2026-01-01 00:00:00'"
                + " WHERE capability_id = ?", alpha);
        jdbc.update("UPDATE business_capability SET created_at = '2026-01-02 00:00:00'"
                + " WHERE capability_id = ?", beta);
        jdbc.update("UPDATE business_capability SET created_at = '2026-01-03 00:00:00'"
                + " WHERE capability_id = ?", gamma);
        // beta 落第三方来源与分类，其余保持 manual＋未分类
        jdbc.update("UPDATE business_capability SET source_type = 'skillhub',"
                + " source_external_id = 'demo/beta', category_code = 'product-design'"
                + " WHERE capability_id = ?", beta);

        String base = "/api/v1/admin/capabilities";
        // 默认 latest：created_at 倒序
        mvc.perform(get(base).param("kind", "skill")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(3))
                .andExpect(jsonPath("$.items[0].capability_id").value(gamma))
                .andExpect(jsonPath("$.items[1].capability_id").value(beta))
                .andExpect(jsonPath("$.items[2].capability_id").value(alpha))
                .andExpect(jsonPath("$.items[0].category_code").doesNotExist())
                .andExpect(jsonPath("$.items[0].requires_credential").value(false));
        // sort=name：display_name 升序（ASCII 名称可判定）
        mvc.perform(get(base).param("kind", "skill").param("sort", "name")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].capability_id").value(alpha))
                .andExpect(jsonPath("$.items[1].capability_id").value(beta))
                .andExpect(jsonPath("$.items[2].capability_id").value(gamma));
        // keyword 命中名称与摘要
        mvc.perform(get(base).param("keyword", "校对")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(1))
                .andExpect(jsonPath("$.items[0].capability_id").value(beta));
        mvc.perform(get(base).param("keyword", "能力") // 摘要均以「能力」结尾：命中 summary LIKE
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(3));
        // source＝source_type
        mvc.perform(get(base).param("source", "skillhub")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(1))
                .andExpect(jsonPath("$.items[0].source_type").value("skillhub"));
        mvc.perform(get(base).param("source", "manual")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(2));
        // category：精确 code 与 unclassified 哨兵（IS NULL）
        mvc.perform(get(base).param("category", "product-design")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(1))
                .andExpect(jsonPath("$.items[0].capability_id").value(beta))
                .andExpect(jsonPath("$.items[0].category_code").value("product-design"));
        mvc.perform(get(base).param("category", "unclassified")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(2));
        // 组合：keyword＋source＋sort 同时生效
        mvc.perform(get(base).param("keyword", "能力").param("source", "manual")
                        .param("sort", "name")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(2))
                .andExpect(jsonPath("$.items[0].capability_id").value(alpha))
                .andExpect(jsonPath("$.items[1].capability_id").value(gamma));
        // 非法 sort 拒绝
        mvc.perform(get(base).param("sort", "popular")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isBadRequest());
    }

    /** 连接器上传扫描 connector.json 的 key_ref 清单：任一非空＝需授权；插件/技能恒 false。 */
    @Test
    void connectorUploadWithCredentialRefsMarksRequiresCredential() throws Exception {
        String connectorId = createCapability("connector", "demo-connector", "示例连接器");
        byte[] connectorZip = zip(
                "capability.json",
                "{\"capability_id\":\"skaaaaaaaaaa\",\"kind\":\"connector\",\"version\":\"1.0.0\","
                        + "\"display_name\":\"demo-connector\"}",
                "connector.json",
                "{\"mcp_type\":\"stdio\",\"command\":\"npx\",\"args\":[\"-y\",\"demo\"],"
                        + "\"env_key_refs\":[\"uwork:connector:demo:API_KEY\"],\"headers_key_refs\":[]}");
        upload(connectorId, "1.0.0", connectorZip).andExpect(status().isOk());
        String pluginId = createCapability("plugin", "demo-plugin", "示例插件");
        upload(pluginId, "1.0.0", validPluginZip("1.0.0")).andExpect(status().isOk());

        mvc.perform(get("/api/v1/admin/capabilities").param("kind", "connector")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].requires_credential").value(true));
        mvc.perform(get("/api/v1/admin/capabilities").param("kind", "plugin")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].requires_credential").value(false));
        Integer flag = jdbc.queryForObject(
                "SELECT requires_credential FROM business_capability WHERE capability_id = ?",
                Integer.class, connectorId);
        assertThat(flag).isEqualTo(1);

        // 新版本 connector.json 无 key_ref → 标记回落 0（列随最近一次上传扫描更新）
        byte[] noRefsZip = zip(
                "capability.json",
                "{\"capability_id\":\"skaaaaaaaaaa\",\"kind\":\"connector\",\"version\":\"1.1.0\","
                        + "\"display_name\":\"demo-connector\"}",
                "connector.json",
                "{\"mcp_type\":\"stdio\",\"command\":\"npx\",\"args\":[\"-y\",\"demo\"],"
                        + "\"env_key_refs\":[],\"headers_key_refs\":[]}");
        upload(connectorId, "1.1.0", noRefsZip).andExpect(status().isOk());
        mvc.perform(get("/api/v1/admin/capabilities").param("kind", "connector")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].requires_credential").value(false));
    }

    /** A-4（C1 key_ref 映射契约配套）：映射形态非空＝需授权；空映射/空数组均不计。 */
    @Test
    void connectorUploadWithMappingFormCredentialRefsMarksRequiresCredential() throws Exception {
        String connectorId = createCapability("connector", "mapping-connector", "映射连接器");
        byte[] connectorZip = zip(
                "capability.json",
                "{\"capability_id\":\"skaaaaaaaaaa\",\"kind\":\"connector\",\"version\":\"1.0.0\","
                        + "\"display_name\":\"mapping-connector\"}",
                "connector.json",
                "{\"mcp_type\":\"stdio\",\"command\":\"npx\",\"args\":[\"-y\",\"demo\"],"
                        + "\"auth_type\":\"none\","
                        + "\"env_key_refs\":{\"API_KEY\":\"uwork:connector:demo:API_KEY\"},"
                        + "\"headers_key_refs\":{}}");
        upload(connectorId, "1.0.0", connectorZip).andExpect(status().isOk());
        mvc.perform(get("/api/v1/admin/capabilities").param("kind", "connector")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].requires_credential").value(true));
        Integer flag = jdbc.queryForObject(
                "SELECT requires_credential FROM business_capability WHERE capability_id = ?",
                Integer.class, connectorId);
        assertThat(flag).isEqualTo(1);

        // 空映射＋空数组 → 回落 0（列随最近一次上传扫描更新）
        byte[] emptyZip = zip(
                "capability.json",
                "{\"capability_id\":\"skaaaaaaaaaa\",\"kind\":\"connector\",\"version\":\"1.1.0\","
                        + "\"display_name\":\"mapping-connector\"}",
                "connector.json",
                "{\"mcp_type\":\"stdio\",\"command\":\"npx\",\"args\":[\"-y\",\"demo\"],"
                        + "\"auth_type\":\"none\",\"env_key_refs\":{},\"headers_key_refs\":[]}");
        upload(connectorId, "1.1.0", emptyZip).andExpect(status().isOk());
        mvc.perform(get("/api/v1/admin/capabilities").param("kind", "connector")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].requires_credential").value(false));
    }

    // ---- 能力删除（D3；§3.17 DELETE /capabilities/{id}） ----

    /** 纯草稿（含草稿版本制品与草稿工作区）可物理删除：行/版本/制品/工作区清除＋审计留痕。 */
    @Test
    void draftCapabilityDeletedPhysicallyWithArtifactAndAudit() throws Exception {
        String capabilityId = createCapability("skill", "可删草稿", "it");
        upload(capabilityId, "1.0.0", validSkillZip("1.0.0")).andExpect(status().isOk());
        String archiveUrl = jdbc.queryForObject(
                "SELECT archive_url FROM business_capability_version WHERE capability_id = ?",
                String.class, capabilityId);
        Path artifact = Paths.get("target/it-artifacts").resolve(archiveUrl);
        assertThat(Files.exists(artifact)).isTrue();

        mvc.perform(delete("/api/v1/admin/capabilities/" + capabilityId)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.deleted").value(true))
                .andExpect(jsonPath("$.versions_deleted").value(1));

        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability WHERE capability_id = ?",
                Integer.class, capabilityId)).isZero();
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability_version WHERE capability_id = ?",
                Integer.class, capabilityId)).isZero();
        assertThat(Files.exists(artifact)).isFalse();
        Integer audited = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action='admin.capability.deleted'"
                        + " AND subject_id = ?", Integer.class, capabilityId);
        assertThat(audited).isEqualTo(1);
    }

    /** 含已发布版本（能力 published）直接删 → 409 CAPABILITY_DELETE_STATE_INVALID，行保留。 */
    @Test
    void publishedCapabilityDeleteRejectedUntilRetired() throws Exception {
        String capabilityId = createCapability("skill", "在架不可删", "it");
        upload(capabilityId, "1.0.0", validSkillZip("1.0.0")).andExpect(status().isOk());
        publish(capabilityId, "1.0.0").andExpect(status().isOk());

        mvc.perform(delete("/api/v1/admin/capabilities/" + capabilityId)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("CAPABILITY_DELETE_STATE_INVALID"));
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_capability WHERE capability_id = ?",
                Integer.class, capabilityId)).isEqualTo(1);

        // 下架后再删：目录/版本/制品清除，市场不再返回
        mvc.perform(post("/api/v1/admin/capabilities/" + capabilityId + "/retire")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk());
        mvc.perform(delete("/api/v1/admin/capabilities/" + capabilityId)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.deleted").value(true));
        mvc.perform(get("/api/v1/capabilities/" + capabilityId))
                .andExpect(status().isNotFound());
    }

    /** 删除纯草稿技能时同步清理草稿工作区（drafts/{capability_id}）。 */
    @Test
    void draftWorkspaceClearedOnDelete() throws Exception {
        MvcResult created = mvc.perform(post("/api/v1/admin/capabilities/skills/draft")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"display_name\":\"工作区清理技能\"}"))
                .andExpect(status().isOk())
                .andReturn();
        String capabilityId = JSON.readTree(created.getResponse().getContentAsString())
                .path("capability_id").asString();
        Path workspace = Paths.get("target/it-artifacts").resolve("drafts").resolve(capabilityId);
        assertThat(Files.isDirectory(workspace)).isTrue();

        mvc.perform(delete("/api/v1/admin/capabilities/" + capabilityId)
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isOk());
        assertThat(Files.exists(workspace)).isFalse();
    }

    /** 不存在的能力删除 → 404 CAPABILITY_NOT_FOUND。 */
    @Test
    void deleteMissingCapabilityNotFound() throws Exception {
        mvc.perform(delete("/api/v1/admin/capabilities/skillzzzzzzz")
                        .header("Authorization", ItAccounts.bearer(operatorToken)))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("CAPABILITY_NOT_FOUND"));
    }

    @Test
    void adminEndpointsRequireOperator() throws Exception {
        mvc.perform(get("/api/v1/admin/capabilities"))
                .andExpect(status().isUnauthorized());
        mvc.perform(get("/api/v1/admin/capabilities")
                        .header("Authorization", ItAccounts.bearer(userToken())))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ADMIN_FORBIDDEN"));
    }

    // ---- helpers ----

    private String createCapability(String kind) throws Exception {
        return createCapability(kind, "demo", "it");
    }

    private String createCapability(String kind, String displayName, String summary) throws Exception {
        MvcResult result = mvc.perform(post("/api/v1/admin/capabilities")
                        .header("Authorization", ItAccounts.bearer(operatorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"kind\":\"" + kind + "\",\"publisher\":\"uwork\","
                                + "\"display_name\":\"" + displayName + "\",\"summary\":\"" + summary + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("draft"))
                .andReturn();
        return JSON.readTree(result.getResponse().getContentAsString())
                .path("capability_id").asString();
    }

    private org.springframework.test.web.servlet.ResultActions upload(
            String capabilityId, String version, byte[] zip) throws Exception {
        MockMultipartFile file = new MockMultipartFile(
                "file", "archive.zip", "application/zip", zip);
        return mvc.perform(multipart("/api/v1/admin/capabilities/" + capabilityId + "/versions")
                        .file(file)
                        .param("version", version)
                        .header("Authorization", ItAccounts.bearer(operatorToken)));
    }

    private org.springframework.test.web.servlet.ResultActions publish(
            String capabilityId, String version) throws Exception {
        return mvc.perform(post("/api/v1/admin/capabilities/" + capabilityId
                        + "/versions/" + version + "/publish")
                        .header("Authorization", ItAccounts.bearer(operatorToken)));
    }

    private String userToken() throws Exception {
        return ItAccounts.registerUser(mvc, mailBox, jdbc, "catalog-user@example.com");
    }

    private static byte[] zip(String... entries) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(out)) {
            for (int i = 0; i + 1 < entries.length; i += 2) {
                zip.putNextEntry(new ZipEntry(entries[i]));
                zip.write(entries[i + 1].getBytes(StandardCharsets.UTF_8));
                zip.closeEntry();
            }
        }
        return out.toByteArray();
    }

    private static byte[] validSkillZip(String version) throws IOException {
        return zip(
                "capability.json",
                "{\"capability_id\":\"skaaaaaaaaaa\",\"kind\":\"skill\",\"version\":\"" + version + "\","
                        + "\"display_name\":\"demo-skill\",\"permissions\":[\"fs.read\"]}",
                "SKILL.md",
                "# demo " + version);
    }

    private static byte[] validPluginZip(String version) throws IOException {
        return zip(
                "capability.json",
                "{\"capability_id\":\"skaaaaaaaaaa\",\"kind\":\"plugin\",\"version\":\"" + version + "\","
                        + "\"display_name\":\"demo-plugin\"}",
                "plugin.json",
                "{\"$schema\":\"https://agent-plugins.org/schemas/1.1.0/plugin.schema.json\","
                        + "\"name\":\"demo-plugin\",\"version\":\"" + version + "\"}",
                "skills/demo/SKILL.md",
                "---\nname: demo\ndescription: 演示技能\n---\n# demo");
    }

    /** 含符号链接的 zip：JDK 26 移除 setUnixMode，改为对中央目录外部属性位直接置 S_IFLNK。 */
    private static byte[] symlinkZip() throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(out)) {
            zip.putNextEntry(new ZipEntry("capability.json"));
            zip.write(("{\"capability_id\":\"skaaaaaaaaaa\",\"kind\":\"skill\",\"version\":\"1.0.0\","
                    + "\"display_name\":\"x\"}").getBytes(StandardCharsets.UTF_8));
            zip.closeEntry();
            zip.putNextEntry(new ZipEntry("evil-link"));
            zip.write("/etc/passwd".getBytes(StandardCharsets.UTF_8));
            zip.closeEntry();
        }
        byte[] zip = out.toByteArray();
        int eocd = -1;
        for (int i = zip.length - 22; i >= 0; i--) {
            if ((zip[i] & 0xFF) == 0x50 && (zip[i + 1] & 0xFF) == 0x4B
                    && (zip[i + 2] & 0xFF) == 0x05 && (zip[i + 3] & 0xFF) == 0x06) {
                eocd = i;
                break;
            }
        }
        org.assertj.core.api.Assertions.assertThat(eocd).isGreaterThanOrEqualTo(0);
        int count = (zip[eocd + 10] & 0xFF) | (zip[eocd + 11] & 0xFF) << 8;
        int offset = (zip[eocd + 16] & 0xFF) | (zip[eocd + 17] & 0xFF) << 8
                | (zip[eocd + 18] & 0xFF) << 16 | (zip[eocd + 19] & 0xFF) << 24;
        for (int i = 0; i < count; i++) {
            int nameLength = (zip[offset + 28] & 0xFF) | (zip[offset + 29] & 0xFF) << 8;
            String name = new String(zip, offset + 46, nameLength, StandardCharsets.UTF_8);
            if (name.equals("evil-link")) {
                // S_IFLNK|0777 = 0120777（八进制）；外部属性高 16 位为 Unix mode（小端：+41 高 +40 低）
                int mode = 0120777;
                zip[offset + 38] = 0;
                zip[offset + 39] = 0;
                zip[offset + 40] = (byte) mode;
                zip[offset + 41] = (byte) (mode >>> 8);
            }
            offset += 46 + nameLength
                    + ((zip[offset + 30] & 0xFF) | (zip[offset + 31] & 0xFF) << 8)
                    + ((zip[offset + 32] & 0xFF) | (zip[offset + 33] & 0xFF) << 8);
        }
        return zip;
    }
}