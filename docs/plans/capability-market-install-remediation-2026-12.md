# 能力市场安装链路代码整改实施计划

> **执行方式**：本计划按任务独立可交付、可单独评审；推荐用 Qoder 新会话＋worktree 分泳道并行（云端泳道与客户端泳道文件域互斥），或在本会话按任务顺序执行。步骤用 checkbox 追踪。

**Goal:** 让云端制品存储地址成为配置类中的显式运行配置并支持 OSS 后端，消除「制品目录随启动工作目录漂移导致全量 404」；同时补齐客户端平台公钥注入与「制品对象缺失」错误码，使市场安装链路可端到端验证。

**Architecture:** 云端引入 `ArtifactStorage` SPI（相对键读写，屏蔽物理后端），由 `uwork.artifacts.storage.type` 在 `local`（默认）与 `oss` 之间二选一；两个后端各配一个 `@ConfigurationProperties` 配置类，本地目录必须绝对路径、启动即校验，OSS 缺凭证启动即失败且不降级。消费点（归档下载、内容预览、图标、插件暂存、技能草稿工作区、能力上传/删除/补偿）统一改走 SPI，键契约与 `archive_url` 语义不变，无 DB 迁移。参照 AgentCore（`agentcore-infra` 的 `ObjectStore`/`LocalObjectStore`/`OssObjectStore` + `LocalStorageConfig`/`OssConfig` + `agentcore.storage.type` 开关 + 凭证 fail-fast + 模块前缀网关）。

**Tech Stack:** Java 25 · Spring Boot 4.1.2 · Hutool 5.8.38（摘要）· 阿里云 OSS SDK `com.aliyun.oss:aliyun-sdk-oss:3.18.1` · JUnit 5 + Mockito + AssertJ · ArchUnit 包边界门 · TypeScript（Electron 主进程）+ Vitest。

**Spec:** [docs/design/software-design/capability.md](../design/software-design/capability.md)（Task 0 登记后为真源）；问题取证见 `tmp/capability-market-install-audit-2026-12-05.md`（过程证据，不入库）。

## Global Constraints

- 错误码、表字段、接口先登记 `docs/design/software-design/` 再实现（AGENTS.md）；本次无 DB 迁移、不改 `archive_url` 键格式。
- 注释与文档一律中文；注释只写非显而易见的 WHY，不复述代码行为、禁编号与叙事。
- 通用操作优先 Hutool（摘要统一 `cn.hutool.crypto.digest.DigestUtil`），不自造工具轮子。
- 产品未发布：旧配置键 `uwork.artifacts.dir` 与旧类 `ArtifactStore` 直接删除，不留别名/双轨/兜底。
- 包边界（`ArchitectureRulesTest`）：`config` 不得依赖业务上下文；`catalog.storage` 依赖 `config` 合法；`controller` 不得被其他层依赖；`dao` 仅 `service`/`manager`/`dao` 可访问；`service` 仅 `controller`/`service`/`manager` 可访问。新增类放 `catalog.storage` 与 `config`，命名不受 controller/dao 后缀规则约束。
- 提交信息 Conventional Commits，作用域小写，首行 ≤100 字符。
- 门禁命令：云端单测 `cd uwork-server && mvn -q test`；云端 IT `cd uwork-server && mvn -q test -Dtest='<IT 名>' -Dgroups=it -Dsurefire.exclude.it=`（IT 过滤必须带 `-Dtest=`，否则 0 例假绿）；客户端 `make client-check`（`pnpm typecheck && pnpm test`，vitest 含 `src/main/__tests__/**`）；护栏 `make guardrails`。
- 平台公钥协议：内核 `UWORK_PLATFORM_PUBLIC_KEY` 为 **Ed25519 raw 32 字节的 base64**；`src/main/updater.ts` 的 `PLATFORM_PUBLIC_KEY` 是更新包用 SPKI DER 公钥，密钥与格式都不同，禁止复用。
- dev 环境事实（2026-12-05 取证）：dev 签名私钥派生公钥 `7sDWPyc3aLDOCTVfIdBv866qw2RAReolSei7YOV8aic=`；已发布 5 个版本签名全部有效；当前 dev 库 5 个已发布版本的制品文件已不在磁盘（数据恢复另授权，不在本计划范围）。

## 文件结构

| 文件 | 动作 | 职责 |
|---|---|---|
| `docs/design/software-design/capability.md` | 修改 | 登记存储配置口径、OSS 后端、`CAPABILITY_ARTIFACT_MISSING`、客户端公钥注入来源 |
| `uwork-server/src/main/java/com/uwork/server/common/ApiError.java` | 修改 | 新增错误码常量 |
| `uwork-server/src/main/java/com/uwork/server/catalog/controller/CapabilityMarketController.java` | 修改 | 归档下载改流式读 SPI；制品缺失映射新码＋WARN |
| `uwork-server/src/main/java/com/uwork/server/catalog/service/CapabilityContentService.java` | 修改 | 内容预览改流式读 SPI；制品缺失映射新码 |
| `uwork-server/src/main/java/com/uwork/server/catalog/storage/ArtifactStorage.java` | 新建 | 制品对象存储 SPI（相对键、读写删、列举、前缀删除） |
| `uwork-server/src/main/java/com/uwork/server/catalog/storage/ArtifactKeys.java` | 新建 | 键校验（两后端共用） |
| `uwork-server/src/main/java/com/uwork/server/catalog/storage/ArtifactMissingException.java` | 新建 | 对象缺失/不可读信号 |
| `uwork-server/src/main/java/com/uwork/server/catalog/storage/LocalArtifactStorage.java` | 新建 | 本地后端（原子写、越界拒、列举/前缀删除） |
| `uwork-server/src/main/java/com/uwork/server/catalog/storage/OssArtifactStorage.java` | 新建 | OSS 后端（凭证 fail-fast、测试接缝构造器） |
| `uwork-server/src/main/java/com/uwork/server/config/ArtifactLocalProperties.java` | 新建 | 本地目录配置项＋绝对路径/可写校验 |
| `uwork-server/src/main/java/com/uwork/server/config/ArtifactOssProperties.java` | 新建 | OSS 配置项（endpoint/AK/SK/bucket/key-prefix/内网 endpoint） |
| `uwork-server/src/main/java/com/uwork/server/catalog/service/ArtifactStore.java` | 删除 | 旧本地实现（Task 3 随消费点迁移一并删除） |
| `uwork-server/src/main/java/com/uwork/server/catalog/service/CapabilityAdminService.java` | 修改 | 上传/补偿/删除改 SPI；摘要去 `ArtifactStore.sha256Hex` |
| `uwork-server/src/main/java/com/uwork/server/catalog/service/CapabilityIconService.java` | 修改 | 图标注册/读取/补偿删除改 SPI |
| `uwork-server/src/main/java/com/uwork/server/catalog/service/PluginUploadService.java` | 修改 | 插件暂存读写删改 SPI |
| `uwork-server/src/main/java/com/uwork/server/catalog/service/SkillDraftStore.java` | 修改 | 草稿工作区改 SPI（列举/前缀删除），去掉 Path 目录语义 |
| `uwork-server/src/main/java/com/uwork/server/catalog/service/SkillDraftService.java` | 修改 | revert 读已发布制品改 SPI |
| `uwork-server/src/main/java/com/uwork/server/catalog/service/ExternalIconService.java` | 修改 | 摘要改 Hutool |
| `uwork-server/src/main/resources/application.yml` | 修改 | 增 `uwork.artifacts.storage.type` 缺省 |
| `uwork-server/src/main/resources/application-dev.yml` | 修改 | 增 `uwork.artifacts.local.dir`（绝对路径缺省） |
| `uwork-server/src/test/resources/application.yml` | 修改 | 旧键 `uwork.artifacts.dir` 换新键 |
| `uwork-server/pom.xml` | 修改 | 引入 `aliyun-sdk-oss` 与版本属性 |
| `uwork-client/frontend/src/main/artifact-key.ts` | 新建 | 制品签名平台公钥常量 |
| `uwork-client/frontend/src/main/kernel.ts` | 修改 | spawn 内核时注入 `UWORK_PLATFORM_PUBLIC_KEY` |

---

### Task 0: 设计登记（存储配置化 + OSS + 错误码 + 公钥来源）

**Files:**
- Modify: `docs/design/software-design/capability.md`

**Interfaces:**
- Produces: 设计正典口径（后续任务的唯一登记依据）：配置键 `uwork.artifacts.storage.type` / `uwork.artifacts.local.dir` / `uwork.artifacts.oss.*`；错误码 `CAPABILITY_ARTIFACT_MISSING`（500）；客户端公钥注入来源口径。

- [ ] **Step 1: 在 §3.17 错误码登记段追加新码**

在 `capability.md` 第 371 行「错误码（能力管理域，本节唯一登记）」清单末尾追加：

```markdown
`CAPABILITY_ARTIFACT_MISSING`（制品对象缺失或不可读，500；存储后端返回缺失即映射，detail 只给 `capability_id@version`，不回显存储路径或对象键；服务端记 WARN）
```

- [ ] **Step 2: 追加制品存储口径小节**

在 §3.17 制品/版本相关小节后追加：

```markdown
**制品存储口径（2026-12-05 登记）**：归档、图标、插件暂存、技能草稿工作区统一经 `ArtifactStorage` SPI 以**相对 POSIX 键**读写（键形态不变：`{capability_id}/{version}/{sha256}.zip`、`icons/{icon_key}.{ext}`、`staging/{uuid}.zip`、`drafts/{capability_id}/{path}`；无 DB 迁移）。后端由运行配置二选一：`uwork.artifacts.storage.type=local`（缺省）或 `oss`。
- local：`uwork.artifacts.local.dir` **必须为绝对路径**，启动即校验可创建/可写并记 INFO；空值或相对路径启动失败（相对路径随启动工作目录漂移，2026-12-05 审核实证导致制品与图标全量 404）。
- oss：`uwork.artifacts.oss.endpoint` / `access-key-id` / `access-key-secret` / `bucket` / `key-prefix`（可选，桶内命名空间）/ `internal-endpoint`（可选，VPC 优先）；仅 `type=oss` 时绑定，缺凭证启动即失败，不降级到本地。
- 键校验：空键、绝对路径、反斜杠、盘符、`.`/`..`/空路径段一律拒（两后端同口径）；本地后端另做根目录包含性断言。
- 内容预览与归档下载一律流式读（不整档入内存）；内容预览按顺序扫描 zip 定位入口文件。
```

- [ ] **Step 3: 更新 C2 内容读端点条目**

把第 320 行条目中「能力/版本不存在或未发布复用 `CAPABILITY_NOT_FOUND`」补为：

```markdown
能力/版本不存在或未发布复用 `CAPABILITY_NOT_FOUND`；制品对象缺失改用 `CAPABILITY_ARTIFACT_MISSING`（500）
```

- [ ] **Step 4: 追加客户端公钥注入口径**

在 §3.18 内核本地端点小节补一句：

```markdown
**平台公钥注入（2026-12-05 补登记）**：`UWORK_PLATFORM_PUBLIC_KEY` 由客户端主进程 spawn 内核时注入，值取主进程内置常量 `ARTIFACT_PUBLIC_KEY`（Ed25519 raw 32 字节 base64），可用同名环境变量覆盖；与更新包公钥（`updater.ts` 的 SPKI DER 常量）不是同一密钥，禁止复用。
```

- [ ] **Step 5: 提交**

```bash
git add docs/design/software-design/capability.md
git commit -m "docs(server): 登记制品存储配置化、OSS 后端与制品缺失错误码"
```

---

### Task 1: 制品缺失错误码落地（仍在旧存储实现上）

**Files:**
- Modify: `uwork-server/src/main/java/com/uwork/server/common/ApiError.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/catalog/controller/CapabilityMarketController.java`（archive 端点，76-107 行）
- Modify: `uwork-server/src/main/java/com/uwork/server/catalog/service/CapabilityContentService.java`（`artifactMissing`，161-164 行）
- Test: `uwork-server/src/test/java/com/uwork/server/it/CapabilityMarketIT.java`

**Interfaces:**
- Consumes: Task 0 登记的错误码与 500 口径。
- Produces: `ApiError.CAPABILITY_ARTIFACT_MISSING`；归档下载与内容预览在制品缺失时返回 500＋该码（客户端 `Capabilities.tsx:110-117` 已有 `status >= 500 → 「服务暂不可用，请稍后重试」`，无需改渲染层）。

- [ ] **Step 1: 写失败测试（IT）**

在 `CapabilityMarketIT` 追加用例（复用本类既有 `createCapability`/`upload`/`publish`/`jdbc`/`userToken` 夹具；用直连路径删文件，不依赖存储 Bean，Task 3 不必再改）：

```java
    /** 制品对象缺失：归档下载与内容预览均 500＋CAPABILITY_ARTIFACT_MISSING（detail 不回显存储路径）。 */
    @Test
    void missingArtifactReturns500WithDedicatedCode() throws Exception {
        String capabilityId = createCapability("skill");
        upload(capabilityId, "skill", "1.0.0");
        publish(capabilityId, "1.0.0");
        String archiveUrl = jdbc.queryForObject(
                "SELECT archive_url FROM business_capability_version"
                        + " WHERE capability_id = ? AND version = '1.0.0'",
                String.class, capabilityId);
        java.nio.file.Files.delete(java.nio.file.Path.of("target/it-artifacts").resolve(archiveUrl));

        mvc.perform(get("/api/v1/capabilities/" + capabilityId + "/versions/1.0.0/archive")
                        .header("Authorization", ItAccounts.bearer(userToken)))
                .andExpect(status().isInternalServerError())
                .andExpect(jsonPath("$.code").value("CAPABILITY_ARTIFACT_MISSING"))
                .andExpect(jsonPath("$.detail").value("制品文件缺失：" + capabilityId + "@1.0.0"));

        mvc.perform(get("/api/v1/capabilities/" + capabilityId + "/versions/1.0.0/content"))
                .andExpect(status().isInternalServerError())
                .andExpect(jsonPath("$.code").value("CAPABILITY_ARTIFACT_MISSING"));
    }
```

- [ ] **Step 2: 运行确认失败**

Run: `cd uwork-server && mvn -q test -Dtest=CapabilityMarketIT -Dgroups=it -Dsurefire.exclude.it= -Dsurefire.failIfNoSpecifiedTests=false`
Expected: FAIL —— 现状返回 404＋`CAPABILITY_NOT_FOUND`。

- [ ] **Step 3: 登记错误码常量**

`ApiError.java` 制品目录域段内追加：

```java
    public static final String CAPABILITY_ARTIFACT_MISSING = "CAPABILITY_ARTIFACT_MISSING"; // §3.17（制品对象缺失或不可读，500；2026-12-05）
```

- [ ] **Step 4: 归档下载端点改码并记 WARN**

`CapabilityMarketController` 增 logger 与缺失映射（保留既有未发布/不存在 404；import 补 `org.slf4j.Logger`、`org.slf4j.LoggerFactory`）：

```java
    private static final Logger LOG = LoggerFactory.getLogger(CapabilityMarketController.class);
```

```java
        java.nio.file.Path file = store.resolve(row.archiveUrl());
        if (!java.nio.file.Files.exists(file)) {
            LOG.warn("制品对象缺失：capability={} version={} key={}", id, version, row.archiveUrl());
            throw new ApiException(
                    ApiError.CAPABILITY_ARTIFACT_MISSING, HttpStatus.INTERNAL_SERVER_ERROR,
                    "制品文件缺失：" + id + "@" + version);
        }
```

并把 `Files.size` 的 `IOException` 分支改为同一新码（detail 同上），不再抛裸 `IllegalStateException`。

- [ ] **Step 5: 内容预览改码**

`CapabilityContentService.artifactMissing` 改为：

```java
    private static ApiException artifactMissing(CapabilityDO capability, CapabilityVersionDO row) {
        LOG.warn("制品对象缺失：capability={} version={}", capability.capabilityId(), row.version());
        return new ApiException(ApiError.CAPABILITY_ARTIFACT_MISSING, HttpStatus.INTERNAL_SERVER_ERROR,
                "制品文件缺失：" + capability.capabilityId() + "@" + row.version());
    }
```

（类内补 `private static final Logger LOG = LoggerFactory.getLogger(CapabilityContentService.class);`，import `org.slf4j.Logger`、`org.slf4j.LoggerFactory`；类注释第 24-25 行的错误码说明同步改为新码。）

- [ ] **Step 6: 运行确认通过**

Run: `cd uwork-server && mvn -q test -Dtest=CapabilityMarketIT -Dgroups=it -Dsurefire.exclude.it= -Dsurefire.failIfNoSpecifiedTests=false`
Expected: PASS；再跑 `cd uwork-server && mvn -q test`（全量单测）保持绿。

- [ ] **Step 7: 提交**

```bash
git add uwork-server/src/main/java/com/uwork/server/common/ApiError.java \
  uwork-server/src/main/java/com/uwork/server/catalog/controller/CapabilityMarketController.java \
  uwork-server/src/main/java/com/uwork/server/catalog/service/CapabilityContentService.java \
  uwork-server/src/test/java/com/uwork/server/it/CapabilityMarketIT.java
git commit -m "feat(server): 制品对象缺失改用 CAPABILITY_ARTIFACT_MISSING 并记告警"
```

---

### Task 2: 制品存储 SPI、本地后端与配置类

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/catalog/storage/ArtifactStorage.java`
- Create: `uwork-server/src/main/java/com/uwork/server/catalog/storage/ArtifactKeys.java`
- Create: `uwork-server/src/main/java/com/uwork/server/catalog/storage/ArtifactMissingException.java`
- Create: `uwork-server/src/main/java/com/uwork/server/catalog/storage/LocalArtifactStorage.java`
- Create: `uwork-server/src/main/java/com/uwork/server/config/ArtifactLocalProperties.java`
- Modify: `uwork-server/src/main/resources/application.yml`
- Modify: `uwork-server/src/main/resources/application-dev.yml`
- Test: `uwork-server/src/test/java/com/uwork/server/catalog/storage/LocalArtifactStorageTest.java`

**Interfaces:**
- Consumes: 无（纯新增层；旧 `ArtifactStore` 暂留，Task 3 删除）。
- Produces: `ArtifactStorage`（方法签名见下）、`ArtifactMissingException`、`ArtifactKeys.requireValid(String)`、`ArtifactLocalProperties.resolveBaseDir()`；配置键 `uwork.artifacts.storage.type`、`uwork.artifacts.local.dir`。

- [ ] **Step 1: 写失败测试**

`LocalArtifactStorageTest`（JUnit 5 + AssertJ + `@TempDir`）：

```java
package com.uwork.server.catalog.storage;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.uwork.server.config.ArtifactLocalProperties;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class LocalArtifactStorageTest {

    private static LocalArtifactStorage storage(Path dir) {
        ArtifactLocalProperties properties = new ArtifactLocalProperties();
        properties.setDir(dir.toString());
        return new LocalArtifactStorage(properties);
    }

    @Test
    void 读写删与列举覆盖相对键(@TempDir Path dir) {
        ArtifactStorage store = storage(dir);
        store.put("a/b/c.zip", "hi".getBytes(StandardCharsets.UTF_8));

        assertThat(store.exists("a/b/c.zip")).isTrue();
        assertThat(store.size("a/b/c.zip")).isEqualTo(2L);
        assertThat(store.getBytes("a/b/c.zip")).isEqualTo("hi".getBytes(StandardCharsets.UTF_8));
        assertThat(store.list("a/b")).containsExactly(new ArtifactStorage.ObjectInfo("c.zip", 2L));

        store.delete("a/b/c.zip");
        assertThat(store.exists("a/b/c.zip")).isFalse();
        store.delete("a/b/c.zip");  // 幂等
    }

    @Test
    void 缺失对象抛缺失异常(@TempDir Path dir) {
        ArtifactStorage store = storage(dir);
        assertThatThrownBy(() -> store.getBytes("none.zip"))
                .isInstanceOf(ArtifactMissingException.class);
        assertThatThrownBy(() -> store.open("none.zip"))
                .isInstanceOf(ArtifactMissingException.class);
        assertThatThrownBy(() -> store.size("none.zip"))
                .isInstanceOf(ArtifactMissingException.class);
    }

    @Test
    void 越界与非法键拒写读(@TempDir Path dir) {
        ArtifactStorage store = storage(dir);
        for (String key : List.of("../escape.zip", "/abs.zip", "a\\b.zip", "a//b.zip", "a/./b.zip")) {
            assertThatThrownBy(() -> store.put(key, new byte[] {1}))
                    .isInstanceOf(IllegalArgumentException.class);
        }
    }

    @Test
    void 前缀删除清空目录(@TempDir Path dir) {
        ArtifactStorage store = storage(dir);
        store.put("drafts/x/SKILL.md", "a".getBytes(StandardCharsets.UTF_8));
        store.put("drafts/x/sub/b.md", "b".getBytes(StandardCharsets.UTF_8));
        store.deleteByPrefix("drafts/x");
        assertThat(store.list("drafts/x")).isEmpty();
        assertThat(store.exists("drafts/x/SKILL.md")).isFalse();
    }

    @Test
    void 相对目录启动即拒(@TempDir Path dir) {
        ArtifactLocalProperties properties = new ArtifactLocalProperties();
        properties.setDir("target/relative-artifacts");
        assertThatThrownBy(() -> new LocalArtifactStorage(properties))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("须为绝对路径");
    }

    @Test
    void 空配置启动即拒() {
        assertThatThrownBy(() -> new LocalArtifactStorage(new ArtifactLocalProperties()))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("未配置");
    }

    @Test
    void 同内容重复写入幂等(@TempDir Path dir) throws Exception {
        ArtifactStorage store = storage(dir);
        store.put("k.zip", "same".getBytes(StandardCharsets.UTF_8));
        Path target = dir.resolve("k.zip");
        byte[] first = Files.readAllBytes(target);
        store.put("k.zip", "same".getBytes(StandardCharsets.UTF_8));
        assertThat(Files.readAllBytes(target)).isEqualTo(first);
    }
}
```

- [ ] **Step 2: 运行确认失败**

Run: `cd uwork-server && mvn -q test -Dtest=LocalArtifactStorageTest -Dsurefire.failIfNoSpecifiedTests=false`
Expected: FAIL —— `catalog.storage` 包与配置类不存在（编译失败）。

- [ ] **Step 3: 新建 SPI 与键校验、缺失异常**

`ArtifactStorage.java`：

```java
package com.uwork.server.catalog.storage;

import java.io.InputStream;
import java.util.List;

/**
 * 制品对象存储 SPI（§3.17）：归档、图标、插件暂存与草稿工作区统一经此读写，
 * 物理后端由 uwork.artifacts.storage.type 选定为本地目录或 OSS。
 * 键为相对 POSIX 键，不含前导斜杠；实现不解释键的业务语义。
 */
public interface ArtifactStorage {

    /** 写入并返回键（实现须原子落位）。 */
    String put(String key, byte[] content);

    /** 打开读取流，调用方负责关闭；对象缺失抛 {@link ArtifactMissingException}。 */
    InputStream open(String key);

    /** 读取全部字节；对象缺失抛 {@link ArtifactMissingException}。 */
    byte[] getBytes(String key);

    /** 对象字节数；对象缺失抛 {@link ArtifactMissingException}。 */
    long size(String key);

    boolean exists(String key);

    /** 删除对象，不存在时静默忽略。 */
    void delete(String key);

    /** 列举前缀目录下的文件（不含目录；目录不存在返回空表）。 */
    List<ObjectInfo> list(String prefix);

    /** 删除前缀目录下全部对象，不存在时静默忽略。 */
    void deleteByPrefix(String prefix);

    /** path 为相对查询前缀的 POSIX 路径，size 为字节数。 */
    record ObjectInfo(String path, long size) {}
}
```

`ArtifactKeys.java`：

```java
package com.uwork.server.catalog.storage;

/** 制品键校验（两后端共用）：拒空键、绝对路径、反斜杠、盘符与 '.'/'..'/空路径段。 */
public final class ArtifactKeys {

    private ArtifactKeys() {
    }

    public static String requireValid(String key) {
        if (key == null || key.isBlank()) {
            throw new IllegalArgumentException("制品键不能为空");
        }
        if (key.startsWith("/") || key.contains("\\") || key.contains(":")) {
            throw new IllegalArgumentException("制品键含非法字符：" + key);
        }
        for (String segment : key.split("/", -1)) {
            if (segment.isEmpty() || ".".equals(segment) || "..".equals(segment)) {
                throw new IllegalArgumentException("制品键含非法路径段：" + key);
            }
        }
        return key;
    }
}
```

`ArtifactMissingException.java`：

```java
package com.uwork.server.catalog.storage;

/** 制品对象缺失或不可读；服务层映射为 CAPABILITY_ARTIFACT_MISSING。 */
public class ArtifactMissingException extends RuntimeException {

    public ArtifactMissingException(String key) {
        super("制品对象缺失：" + key);
    }

    public ArtifactMissingException(String key, Throwable cause) {
        super("制品对象缺失：" + key, cause);
    }
}
```

- [ ] **Step 4: 新建本地配置类（含启动校验）**

`ArtifactLocalProperties.java`：

```java
package com.uwork.server.config;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.context.annotation.Configuration;

/** 本地制品目录配置（uwork.artifacts.local.dir）。 */
@Configuration
@ConfigurationProperties(prefix = "uwork.artifacts.local")
public class ArtifactLocalProperties {

    /**
     * 制品根目录，必须绝对路径：相对路径随启动工作目录漂移，
     * 2026-12-05 审核实证同一 dev 库出现仓库根与模块目录两个 store，制品与图标全量 404。
     */
    private String dir;

    public String getDir() {
        return dir;
    }

    public void setDir(String dir) {
        this.dir = dir;
    }

    /** 解析并校验根目录：空值、相对路径、不可创建、不可写一律启动即失败，不静默落到空目录。 */
    public Path resolveBaseDir() {
        if (dir == null || dir.isBlank()) {
            throw new IllegalStateException("uwork.artifacts.local.dir 未配置（须为绝对路径）");
        }
        Path base = Path.of(dir);
        if (!base.isAbsolute()) {
            throw new IllegalStateException("uwork.artifacts.local.dir 须为绝对路径：配置=" + dir
                    + "，按当前工作目录解析为 " + base.toAbsolutePath());
        }
        Path normalized = base.normalize();
        try {
            Files.createDirectories(normalized);
        } catch (IOException e) {
            throw new IllegalStateException("制品目录不可创建：" + normalized, e);
        }
        if (!Files.isWritable(normalized)) {
            throw new IllegalStateException("制品目录不可写：" + normalized);
        }
        return normalized;
    }
}
```

- [ ] **Step 5: 新建本地后端**

`LocalArtifactStorage.java`：

```java
package com.uwork.server.catalog.storage;

import cn.hutool.crypto.digest.DigestUtil;
import com.uwork.server.config.ArtifactLocalProperties;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.Comparator;
import java.util.List;
import java.util.stream.Stream;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

/** 本地目录制品后端（uwork.artifacts.storage.type=local，缺省）。 */
@Component
@ConditionalOnProperty(name = "uwork.artifacts.storage.type", havingValue = "local", matchIfMissing = true)
public class LocalArtifactStorage implements ArtifactStorage {

    private static final Logger LOG = LoggerFactory.getLogger(LocalArtifactStorage.class);

    private final Path baseDir;

    public LocalArtifactStorage(ArtifactLocalProperties properties) {
        this.baseDir = properties.resolveBaseDir();
        LOG.info("制品存储就绪（local）：dir={}", baseDir);
    }

    @Override
    public String put(String key, byte[] content) {
        Path target = resolve(key);
        try {
            if (Files.exists(target) && DigestUtil.sha256Hex(target.toFile()).equals(DigestUtil.sha256Hex(content))) {
                return key;  // 同内容幂等复用，不重写
            }
            Files.createDirectories(target.getParent());
            Path tmp = target.resolveSibling(target.getFileName() + ".tmp-" + System.nanoTime());
            try {
                Files.write(tmp, content);
                if (!DigestUtil.sha256Hex(tmp.toFile()).equals(DigestUtil.sha256Hex(content))) {
                    throw new IllegalStateException("临时制品摘要不符（写入损坏，已放弃切换）");
                }
                Files.move(tmp, target, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
            } finally {
                Files.deleteIfExists(tmp);
            }
            return key;
        } catch (IOException e) {
            throw new UncheckedIOException("制品落盘失败：" + key, e);
        }
    }

    @Override
    public InputStream open(String key) {
        Path target = requireFile(key);
        try {
            return Files.newInputStream(target);
        } catch (IOException e) {
            throw new ArtifactMissingException(key, e);
        }
    }

    @Override
    public byte[] getBytes(String key) {
        Path target = requireFile(key);
        try {
            return Files.readAllBytes(target);
        } catch (IOException e) {
            throw new ArtifactMissingException(key, e);
        }
    }

    @Override
    public long size(String key) {
        Path target = requireFile(key);
        try {
            return Files.size(target);
        } catch (IOException e) {
            throw new ArtifactMissingException(key, e);
        }
    }

    @Override
    public boolean exists(String key) {
        return Files.isRegularFile(resolve(key));
    }

    @Override
    public void delete(String key) {
        try {
            Files.deleteIfExists(resolve(key));
        } catch (IOException e) {
            throw new UncheckedIOException("制品删除失败：" + key, e);
        }
    }

    @Override
    public List<ObjectInfo> list(String prefix) {
        Path root = resolve(prefix);
        if (!Files.isDirectory(root)) {
            return List.of();
        }
        try (Stream<Path> walk = Files.walk(root)) {
            return walk.filter(Files::isRegularFile)
                    .map(file -> new ObjectInfo(
                            root.relativize(file).toString().replace('\\', '/'), sizeQuietly(file)))
                    .sorted(Comparator.comparing(ObjectInfo::path))
                    .toList();
        } catch (IOException e) {
            throw new UncheckedIOException("制品列举失败：" + prefix, e);
        }
    }

    @Override
    public void deleteByPrefix(String prefix) {
        Path root = resolve(prefix);
        if (!Files.exists(root)) {
            return;
        }
        try (Stream<Path> walk = Files.walk(root)) {
            for (Path path : walk.sorted(Comparator.reverseOrder()).toList()) {
                Files.deleteIfExists(path);
            }
        } catch (IOException e) {
            throw new UncheckedIOException("制品前缀删除失败：" + prefix, e);
        }
    }

    private Path resolve(String key) {
        Path resolved = baseDir.resolve(ArtifactKeys.requireValid(key)).normalize();
        if (!resolved.startsWith(baseDir)) {
            throw new IllegalArgumentException("制品键越界：" + key);
        }
        return resolved;
    }

    private Path requireFile(String key) {
        Path target = resolve(key);
        if (!Files.isRegularFile(target)) {
            throw new ArtifactMissingException(key);
        }
        return target;
    }

    private static long sizeQuietly(Path file) {
        try {
            return Files.size(file);
        } catch (IOException e) {
            return 0L;
        }
    }
}
```

- [ ] **Step 6: 补运行配置（主配置与 dev）**

`application.yml` 的 `uwork:` 段新增：

```yaml
  artifacts:
    storage:
      type: ${UWORK_ARTIFACTS_STORAGE_TYPE:local}
```

`application-dev.yml` 的 `uwork.artifacts` 段新增（与既有 `signing-key` 同级）：

```yaml
    local:
      dir: ${UWORK_ARTIFACTS_DIR:${user.home}/.uwork-cloud/artifacts}
```

> 本步不动 `src/test/resources/application.yml` 的旧键（Task 3 随消费点迁移一并切换，避免中间态 IT 落到默认目录）。

- [ ] **Step 7: 运行确认通过**

Run: `cd uwork-server && mvn -q test -Dtest=LocalArtifactStorageTest -Dsurefire.failIfNoSpecifiedTests=false`
Expected: PASS（7 例）。再跑 `cd uwork-server && mvn -q test` 确认未影响既有单测与 `ArchitectureRulesTest`。

- [ ] **Step 8: 提交**

```bash
git add uwork-server/src/main/java/com/uwork/server/catalog/storage \
  uwork-server/src/main/java/com/uwork/server/config/ArtifactLocalProperties.java \
  uwork-server/src/main/resources/application.yml \
  uwork-server/src/main/resources/application-dev.yml \
  uwork-server/src/test/java/com/uwork/server/catalog/storage/LocalArtifactStorageTest.java
git commit -m "feat(server): 新增制品存储 SPI 与本地后端并要求绝对目录"
```

---

### Task 3: 消费点迁移到 SPI 并删除 ArtifactStore

**Files:**
- Modify: `uwork-server/src/main/java/com/uwork/server/catalog/service/CapabilityAdminService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/catalog/controller/CapabilityMarketController.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/catalog/service/CapabilityContentService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/catalog/service/CapabilityIconService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/catalog/service/PluginUploadService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/catalog/service/SkillDraftStore.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/catalog/service/SkillDraftService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/catalog/service/ExternalIconService.java`
- Delete: `uwork-server/src/main/java/com/uwork/server/catalog/service/ArtifactStore.java`
- Delete: `uwork-server/src/test/java/com/uwork/server/catalog/service/ArtifactStoreTest.java`
- Modify: `uwork-server/src/test/resources/application.yml`
- Modify: `docs/design/software-design/capability.md`、`docs/design/software-design/data-model.md`（旧类名引用同步）
- Test: `CapabilityAdminServiceTest` / `CapabilityContentServiceTest` / `CapabilityIconServiceTest` / `PluginUploadServiceTest` / `SkillDraftStoreTest` / `SkillDraftServiceTest` / `CapabilityContentEndpointTest` / `CapabilityMarketIT` / `CapabilityPackageContractIT`

**Interfaces:**
- Consumes: Task 2 的 `ArtifactStorage` / `ArtifactMissingException` / `ArtifactKeys` / `ArtifactLocalProperties`；Task 1 的 `CAPABILITY_ARTIFACT_MISSING`。
- Produces: 全仓不再存在 `ArtifactStore` 与 `uwork.artifacts.dir`；归档下载返回 `InputStreamResource`；内容预览走 `ZipInputStream`；草稿工作区不再暴露 `Path`。

> 本任务必须一次做完：`ArtifactStore` 被 7 个生产类引用，逐个迁移会留下不可编译的中间态，故合并为一个可评审单元。

- [ ] **Step 1: 先改测试（失败态）**

对每个受影响测试做同型替换（保持断言语义不变）：

- `new ArtifactStore(dir)` → 构造 `ArtifactLocalProperties` + `new LocalArtifactStorage(props)`：

```java
    private static ArtifactStorage storage(Path dir) {
        ArtifactLocalProperties properties = new ArtifactLocalProperties();
        properties.setDir(dir.toString());
        return new LocalArtifactStorage(properties);
    }
```

- `mock(ArtifactStore.class)`（`CapabilityContentEndpointTest`）→ `mock(ArtifactStorage.class)`。
- `ArtifactStore.sha256Hex(bytes)`（`CapabilityMarketIT:167`、`CapabilityPackageContractIT:141`）→ `cn.hutool.crypto.digest.DigestUtil.sha256Hex(...)`。
- 删除 `ArtifactStoreTest`（其覆盖由 Task 2 的 `LocalArtifactStorageTest` 承接）。
- `src/test/resources/application.yml`：把 `uwork.artifacts.dir: target/it-artifacts` 换成

```yaml
  artifacts:
    local:
      dir: ${user.dir}/target/it-artifacts
```

（保留同级的 `signing-key`。）

- [ ] **Step 2: 运行确认失败**

Run: `cd uwork-server && mvn -q test -Dtest='CapabilityContentServiceTest,CapabilityIconServiceTest,PluginUploadServiceTest,SkillDraftStoreTest,SkillDraftServiceTest,CapabilityAdminServiceTest,CapabilityContentEndpointTest' -Dsurefire.failIfNoSpecifiedTests=false`
Expected: FAIL —— 生产类仍用 `ArtifactStore`，测试已切到 SPI。

- [ ] **Step 3: 迁移能力管理（上传/补偿/删除）**

`CapabilityAdminService`：
- 字段与构造参数 `ArtifactStore store` → `ArtifactStorage storage`；
- `uploadBytes` 内 `String sha256 = ArtifactStore.sha256Hex(bytes);` → `String sha256 = DigestUtil.sha256Hex(bytes);`，落盘改为

```java
                String archiveUrl;
                try {
                    // 落盘在锁内：同版本并发上传串行（不覆盖他事务已提交的归档）
                    archiveUrl = storage.put(capabilityId + "/" + version + "/" + sha256 + ".zip", bytes);
                } catch (RuntimeException e) {
                    throw new IllegalStateException("制品落盘失败：" + e.getMessage(), e);
                }
```

- `compensateArchive` 与能力删除中的 `store.delete(...)` → `storage.delete(...)`。

- [ ] **Step 4: 迁移归档下载端点为流式**

`CapabilityMarketController.archive`：

```java
        String key = row.archiveUrl();
        if (!storage.exists(key)) {
            LOG.warn("制品对象缺失：capability={} version={} key={}", id, version, key);
            throw new ApiException(ApiError.CAPABILITY_ARTIFACT_MISSING, HttpStatus.INTERNAL_SERVER_ERROR,
                    "制品文件缺失：" + id + "@" + version);
        }
        long length;
        InputStream stream;
        try {
            length = storage.size(key);
            stream = storage.open(key);
        } catch (ArtifactMissingException e) {
            LOG.warn("制品对象缺失：capability={} version={} key={}", id, version, key);
            throw new ApiException(ApiError.CAPABILITY_ARTIFACT_MISSING, HttpStatus.INTERNAL_SERVER_ERROR,
                    "制品文件缺失：" + id + "@" + version);
        }
        return ResponseEntity.ok()
                .header(HttpHeaders.CONTENT_LENGTH, String.valueOf(length))
                .header("X-UWork-Archive-Sha256", row.archiveSha256())
                .header("X-UWork-Signature", row.signature())
                .contentType(MediaType.parseMediaType("application/zip"))
                .body(new InputStreamResource(stream));
```

（返回值类型 `ResponseEntity<FileSystemResource>` → `ResponseEntity<InputStreamResource>`；import `org.springframework.core.io.InputStreamResource`、`com.uwork.server.catalog.storage.ArtifactStorage`、`ArtifactMissingException`、`java.io.InputStream`；删除 `java.nio.file` 相关 import。）

- [ ] **Step 5: 迁移内容预览为顺序流读**

`CapabilityContentService`：字段与构造参数改 `ArtifactStorage storage`；`resolveArchive` 换成返回键的 `resolveArchiveKey`，`render` 内调用点同步：

```java
    private String resolveArchiveKey(CapabilityDO capability, CapabilityVersionDO row) {
        String archiveUrl = row.archiveUrl();
        if (archiveUrl == null || archiveUrl.isBlank() || !storage.exists(archiveUrl)) {
            throw artifactMissing(capability, row);
        }
        return archiveUrl;
    }
```

`render` 内一行改为：

```java
        EntryContent entry = readEntry(resolveArchiveKey(capability, row), entryFile, capability, row);
```

`readEntry` 改为 `ZipInputStream` 顺序扫描（不再需要 `ZipFile` 的随机访问）：

```java
    private EntryContent readEntry(
            String archiveKey, String entryFile, CapabilityDO capability, CapabilityVersionDO row) {
        try (InputStream in = storage.open(archiveKey);
             java.util.zip.ZipInputStream zip = new java.util.zip.ZipInputStream(in)) {
            java.util.zip.ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                if (entry.isDirectory() || !entryFile.equals(entry.getName())) {
                    zip.closeEntry();
                    continue;
                }
                ByteArrayOutputStream head = new ByteArrayOutputStream();
                long total = 0;
                byte[] buffer = new byte[8192];
                int bytes;
                while ((bytes = zip.read(buffer)) > 0) {
                    total += bytes;
                    if (head.size() < MAX_CONTENT_BYTES) {
                        head.write(buffer, 0, Math.min(bytes, MAX_CONTENT_BYTES - head.size()));
                    }
                }
                return new EntryContent(head.toByteArray(), total, total > MAX_CONTENT_BYTES);
            }
            throw new ApiException(ApiError.CAPABILITY_MANIFEST_MISSING, HttpStatus.NOT_FOUND,
                    "制品缺少类型入口文件：" + entryFile);
        } catch (ArtifactMissingException | IOException e) {
            throw artifactMissing(capability, row);
        }
    }
```

（`size` 语义由「中央目录声明尺寸」变为「实读字节数」，与既有响应字段口径一致：完整入口字节数、超 256KB 置 truncated；类注释同步。）

- [ ] **Step 6: 迁移图标、插件暂存、草稿**

`CapabilityIconService`：
- `store.storeAsset(relpath, bytes)` → `storage.put(relpath, bytes)`（去掉 `catch (IOException)`，改 `catch (RuntimeException e) { throw new IllegalStateException("图标资产落盘失败：" + e.getMessage(), e); }`）；
- `ArtifactStore.sha256Hex(bytes)` → `DigestUtil.sha256Hex(bytes)`；
- `asset`：先 `if (!storage.exists(row.assetRelpath())) throw notFound(iconKey);`，再 `new IconAsset(storage.getBytes(row.assetRelpath()), row.contentType())`，`catch (ArtifactMissingException e) { throw notFound(iconKey); }`（图标缺失保持 404 不泄露存在性，不改口径）；
- `deleteQuietly` → `storage.delete(relpath)`。

`PluginUploadService`：`writeStaging(store.resolve(stagingKey), bytes)` → `storage.put(stagingKey, bytes)`；`confirm` 中 `Files.exists` + `Files.readAllBytes` →

```java
        if (!storage.exists(stagingKey)) {
            throw stagingMissing();
        }
        byte[] bytes;
        try {
            bytes = storage.getBytes(stagingKey);
        } catch (ArtifactMissingException e) {
            throw stagingMissing();
        }
```

；提交后 `store.delete(stagingKey)` → `storage.delete(stagingKey)`；删除私有 `writeStaging(Path, byte[])`。

`SkillDraftStore`：字段 `ArtifactStorage artifacts`；`open` 只保留 `rows.upsert(...)`（去掉目录创建）；`writeBytes` → `artifacts.put(workspaceKey(capabilityId, relPath), content)`；`read` → `artifacts.getBytes(key)`，`catch (ArtifactMissingException e) { throw draftNotFound("草稿文件不存在：" + relPath); }`；`delete` → 先 `exists` 判缺失再 `artifacts.delete(key)`；`list` →

```java
        return artifacts.list(DRAFTS_ROOT + "/" + capabilityId).stream()
                .map(info -> new FileEntry(info.path(), info.size()))
                .sorted(Comparator.comparing(FileEntry::path))
                .toList();
```

；`clear` → `artifacts.deleteByPrefix(DRAFTS_ROOT + "/" + capabilityId)` + `rows.delete(capabilityId)`；删除 `workspaceDir`、`deleteRecursively`、`sizeOf` 及 `java.nio.file`/`Files` import（`workspaceKey` 内保留 capabilityId 正则校验）。类注释「经 ArtifactStore#resolve 越界校验」改为「经 ArtifactStorage 相对键读写，键校验在 ArtifactKeys」。

`SkillDraftService`：字段 `ArtifactStore artifacts` → `ArtifactStorage storage`；`revert` 中 `Files.readAllBytes(artifacts.resolve(latest.archiveUrl()))` →

```java
        byte[] archive;
        try {
            archive = storage.getBytes(latest.archiveUrl());
        } catch (ArtifactMissingException | IllegalArgumentException e) {
            throw new IllegalStateException("已发布制品读取失败：" + e.getMessage(), e);
        }
```

；`ArtifactStore.sha256Hex(bytes)`（257 行）→ `DigestUtil.sha256Hex(bytes)`。

`ExternalIconService`：`ArtifactStore.sha256Hex(normalized)` → `DigestUtil.sha256Hex(normalized)`。

- [ ] **Step 7: 删除旧实现与旧键**

删除 `ArtifactStore.java`；同步把设计正文里的旧类名改为 `ArtifactStorage`（`docs/design/software-design/capability.md:343` 图标上传条目、`docs/design/software-design/data-model.md:905` 与 `:924` 注释）；确认仓内不再出现 `ArtifactStore` 与 `uwork.artifacts.dir`：

```bash
cd /Users/flonchou/Code/GitCode/uwork && grep -rn "ArtifactStore" uwork-server/src docs/design | grep -v ArtifactStorage; grep -rn "artifacts.dir" uwork-server/src docs/design
```

Expected: 两条命令均无输出。

- [ ] **Step 8: 运行确认通过**

Run（单测）: `cd uwork-server && mvn -q test`
Expected: PASS（含 `ArchitectureRulesTest`）。

Run（市场 IT）: `cd uwork-server && mvn -q test -Dtest='CapabilityMarketIT,CapabilityAdminIT,CapabilitySkillDraftIT,CapabilityPackageContractIT' -Dgroups=it -Dsurefire.exclude.it= -Dsurefire.failIfNoSpecifiedTests=false`
Expected: PASS（含 Task 1 的缺失制品 500 用例）。

- [ ] **Step 9: 提交**

```bash
git add -A uwork-server/src docs/design/software-design/capability.md docs/design/software-design/data-model.md
git commit -m "refactor(server): 制品消费点统一改走 ArtifactStorage 并删除 ArtifactStore"
```

---

### Task 4: OSS 后端与配置类

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/config/ArtifactOssProperties.java`
- Create: `uwork-server/src/main/java/com/uwork/server/catalog/storage/OssArtifactStorage.java`
- Modify: `uwork-server/pom.xml`
- Modify: `uwork-server/src/main/resources/application.yml`（补 `uwork.artifacts.oss.*` 占位，凭证仅 env）
- Test: `uwork-server/src/test/java/com/uwork/server/catalog/storage/OssArtifactStorageTest.java`

**Interfaces:**
- Consumes: Task 2 的 `ArtifactStorage` / `ArtifactKeys` / `ArtifactMissingException`。
- Produces: `uwork.artifacts.storage.type=oss` 时生效的 `OssArtifactStorage`；配置项 `uwork.artifacts.oss.endpoint/access-key-id/access-key-secret/bucket/key-prefix/internal-endpoint`。

- [ ] **Step 1: 引入依赖**

`pom.xml` properties 段加版本属性（与 AgentCore 对齐）：

```xml
		<aliyun-oss.version>3.18.1</aliyun-oss.version>
```

dependencies 段加：

```xml
		<!-- 制品对象存储 OSS 后端（uwork.artifacts.storage.type=oss 时启用） -->
		<dependency>
			<groupId>com.aliyun.oss</groupId>
			<artifactId>aliyun-sdk-oss</artifactId>
			<version>${aliyun-oss.version}</version>
		</dependency>
```

- [ ] **Step 2: 写失败测试**

`OssArtifactStorageTest`（Mockito mock `com.aliyun.oss.OSS`，走包私有测试接缝构造器）：

```java
package com.uwork.server.catalog.storage;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.aliyun.oss.OSS;
import com.aliyun.oss.model.ListObjectsV2Request;
import com.aliyun.oss.model.ListObjectsV2Result;
import com.aliyun.oss.model.OSSObject;
import com.aliyun.oss.model.OSSObjectSummary;
import com.aliyun.oss.model.ObjectMetadata;
import com.uwork.server.config.ArtifactOssProperties;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.jupiter.api.Test;

class OssArtifactStorageTest {

    private static ArtifactOssProperties properties() {
        ArtifactOssProperties properties = new ArtifactOssProperties();
        properties.setEndpoint("https://oss-cn-hangzhou.aliyuncs.com");
        properties.setAccessKeyId("ak");
        properties.setAccessKeySecret("sk");
        properties.setBucket("bucket");
        properties.setKeyPrefix("uwork");
        return properties;
    }

    @Test
    void 写入读出与删除走对象键() {
        OSS oss = mock(OSS.class);
        ArtifactStorage storage = new OssArtifactStorage(properties(), oss);

        storage.put("a/b.zip", "hi".getBytes(StandardCharsets.UTF_8));
        verify(oss).putObject(anyString(), anyString(), any(ByteArrayInputStream.class), any(ObjectMetadata.class));

        OSSObject object = mock(OSSObject.class);
        when(object.getObjectContent()).thenReturn(new ByteArrayInputStream("hi".getBytes(StandardCharsets.UTF_8)));
        when(oss.getObject("bucket", "uwork/a/b.zip")).thenReturn(object);
        assertThat(storage.getBytes("a/b.zip")).isEqualTo("hi".getBytes(StandardCharsets.UTF_8));

        when(oss.doesObjectExist("bucket", "uwork/a/b.zip")).thenReturn(true);
        assertThat(storage.exists("a/b.zip")).isTrue();

        storage.delete("a/b.zip");
        verify(oss).deleteObject("bucket", "uwork/a/b.zip");
    }

    @Test
    void 缺失对象抛缺失异常() {
        OSS oss = mock(OSS.class);
        ArtifactStorage storage = new OssArtifactStorage(properties(), oss);
        when(oss.getObject(anyString(), anyString())).thenThrow(new com.aliyun.oss.OSSException("no such key"));
        assertThatThrownBy(() -> storage.getBytes("x.zip")).isInstanceOf(ArtifactMissingException.class);
    }

    @Test
    void 列举按前缀去命名空间() {
        OSS oss = mock(OSS.class);
        ArtifactStorage storage = new OssArtifactStorage(properties(), oss);
        OSSObjectSummary summary = mock(OSSObjectSummary.class);
        when(summary.getKey()).thenReturn("uwork/drafts/x/SKILL.md");
        when(summary.getSize()).thenReturn(3L);
        ListObjectsV2Result result = mock(ListObjectsV2Result.class);
        when(result.getObjectSummaries()).thenReturn(List.of(summary));
        when(result.isTruncated()).thenReturn(false);
        when(oss.listObjectsV2(any(ListObjectsV2Request.class))).thenReturn(result);

        assertThat(storage.list("drafts/x"))
                .containsExactly(new ArtifactStorage.ObjectInfo("SKILL.md", 3L));
    }

    @Test
    void 缺凭证启动即失败不降级() {
        ArtifactOssProperties properties = properties();
        properties.setAccessKeySecret(" ");
        assertThatThrownBy(() -> new OssArtifactStorage(properties, mock(OSS.class)))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("OSS 配置缺失");
    }

    @Test
    void 非法键拒写() {
        ArtifactStorage storage = new OssArtifactStorage(properties(), mock(OSS.class));
        assertThatThrownBy(() -> storage.put("../x.zip", new byte[] {1}))
                .isInstanceOf(IllegalArgumentException.class);
    }
}
```

- [ ] **Step 3: 运行确认失败**

Run: `cd uwork-server && mvn -q test -Dtest=OssArtifactStorageTest -Dsurefire.failIfNoSpecifiedTests=false`
Expected: FAIL —— `ArtifactOssProperties`/`OssArtifactStorage` 不存在。

- [ ] **Step 4: 新建 OSS 配置类**

`ArtifactOssProperties.java`：

```java
package com.uwork.server.config;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.context.annotation.Configuration;

/**
 * 阿里云 OSS 制品存储配置（uwork.artifacts.oss.*）。
 * 仅 uwork.artifacts.storage.type=oss 时绑定：local 模式不因缺 OSS 凭证启动失败，
 * oss 模式缺凭证在构造期立即失败，不降级到本地目录。
 */
@Configuration
@ConditionalOnProperty(name = "uwork.artifacts.storage.type", havingValue = "oss")
@ConfigurationProperties(prefix = "uwork.artifacts.oss")
public class ArtifactOssProperties {

    /** 公网 endpoint（如 https://oss-cn-hangzhou.aliyuncs.com）。 */
    private String endpoint;

    /** AccessKey ID（最小权限 RAM 子账号：PutObject/GetObject/DeleteObject/ListObjects）。 */
    private String accessKeyId;

    /** AccessKey Secret。 */
    private String accessKeySecret;

    /** Bucket 名。 */
    private String bucket;

    /** 桶内命名空间前缀（可选；非空时所有键前置）。 */
    private String keyPrefix;

    /** 内网 endpoint（VPC），非空时优先。 */
    private String internalEndpoint;

    public String getEndpoint() { return endpoint; }

    public void setEndpoint(String endpoint) { this.endpoint = endpoint; }

    public String getAccessKeyId() { return accessKeyId; }

    public void setAccessKeyId(String accessKeyId) { this.accessKeyId = accessKeyId; }

    public String getAccessKeySecret() { return accessKeySecret; }

    public void setAccessKeySecret(String accessKeySecret) { this.accessKeySecret = accessKeySecret; }

    public String getBucket() { return bucket; }

    public void setBucket(String bucket) { this.bucket = bucket; }

    public String getKeyPrefix() { return keyPrefix; }

    public void setKeyPrefix(String keyPrefix) { this.keyPrefix = keyPrefix; }

    public String getInternalEndpoint() { return internalEndpoint; }

    public void setInternalEndpoint(String internalEndpoint) { this.internalEndpoint = internalEndpoint; }

    /** 端点选择：内网非空优先，否则公网。 */
    public String resolveEndpoint() {
        return internalEndpoint != null && !internalEndpoint.isBlank() ? internalEndpoint : endpoint;
    }
}
```

- [ ] **Step 5: 新建 OSS 后端**

`OssArtifactStorage.java`：

```java
package com.uwork.server.catalog.storage;

import com.aliyun.oss.OSS;
import com.aliyun.oss.OSSClientBuilder;
import com.aliyun.oss.OSSException;
import com.aliyun.oss.model.DeleteObjectsRequest;
import com.aliyun.oss.model.ListObjectsV2Request;
import com.aliyun.oss.model.ListObjectsV2Result;
import com.aliyun.oss.model.OSSObject;
import com.aliyun.oss.model.OSSObjectSummary;
import com.aliyun.oss.model.ObjectMetadata;
import com.uwork.server.config.ArtifactOssProperties;
import jakarta.annotation.PreDestroy;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

/** 阿里云 OSS 制品后端（uwork.artifacts.storage.type=oss）。 */
@Component
@ConditionalOnProperty(name = "uwork.artifacts.storage.type", havingValue = "oss")
public class OssArtifactStorage implements ArtifactStorage {

    private static final Logger LOG = LoggerFactory.getLogger(OssArtifactStorage.class);

    private final ArtifactOssProperties properties;
    private final String namespace;
    private final OSS oss;

    @Autowired
    public OssArtifactStorage(ArtifactOssProperties properties) {
        this(properties, null);
    }

    /** 测试接缝：client 非空时直接使用；生产路径在构造期校验凭证后构建。 */
    OssArtifactStorage(ArtifactOssProperties properties, OSS ossClient) {
        requireConfigured(properties);
        this.properties = properties;
        this.oss = ossClient != null ? ossClient : new OSSClientBuilder().build(
                properties.resolveEndpoint(), properties.getAccessKeyId(), properties.getAccessKeySecret());
        String prefix = properties.getKeyPrefix();
        this.namespace = prefix == null || prefix.isBlank() ? "" : prefix.replaceAll("/+$", "") + "/";
        LOG.info("制品存储就绪（oss）：endpoint={} bucket={} namespace={}",
                properties.resolveEndpoint(), properties.getBucket(), namespace);
    }

    /** 凭证完整性启动校验：oss 档激活但配置为空时立即失败，不静默降级到其他后端。 */
    private static void requireConfigured(ArtifactOssProperties properties) {
        List<String> missing = new ArrayList<>();
        if (isBlank(properties.getAccessKeyId())) {
            missing.add("access-key-id (UWORK_ARTIFACTS_OSS_ACCESS_KEY_ID)");
        }
        if (isBlank(properties.getAccessKeySecret())) {
            missing.add("access-key-secret (UWORK_ARTIFACTS_OSS_ACCESS_KEY_SECRET)");
        }
        if (isBlank(properties.getBucket())) {
            missing.add("bucket (UWORK_ARTIFACTS_OSS_BUCKET)");
        }
        if (isBlank(properties.resolveEndpoint())) {
            missing.add("endpoint (UWORK_ARTIFACTS_OSS_ENDPOINT / UWORK_ARTIFACTS_OSS_INTERNAL_ENDPOINT)");
        }
        if (!missing.isEmpty()) {
            throw new IllegalStateException("uwork.artifacts.storage.type=oss 但 OSS 配置缺失: " + missing);
        }
    }

    @PreDestroy
    void shutdown() {
        oss.shutdown();
        LOG.info("制品存储关闭（oss）");
    }

    @Override
    public String put(String key, byte[] content) {
        ObjectMetadata metadata = new ObjectMetadata();
        metadata.setContentLength(content.length);
        oss.putObject(properties.getBucket(), objectKey(key), new ByteArrayInputStream(content), metadata);
        return key;
    }

    @Override
    public InputStream open(String key) {
        try {
            return oss.getObject(properties.getBucket(), objectKey(key)).getObjectContent();
        } catch (OSSException e) {
            throw new ArtifactMissingException(key, e);
        }
    }

    @Override
    public byte[] getBytes(String key) {
        try (InputStream in = open(key)) {
            ByteArrayOutputStream buffer = new ByteArrayOutputStream();
            in.transferTo(buffer);
            return buffer.toByteArray();
        } catch (IOException e) {
            throw new ArtifactMissingException(key, e);
        }
    }

    @Override
    public long size(String key) {
        try {
            return oss.getObjectMetadata(properties.getBucket(), objectKey(key)).getContentLength();
        } catch (OSSException e) {
            throw new ArtifactMissingException(key, e);
        }
    }

    @Override
    public boolean exists(String key) {
        return oss.doesObjectExist(properties.getBucket(), objectKey(key));
    }

    @Override
    public void delete(String key) {
        oss.deleteObject(properties.getBucket(), objectKey(key));
    }

    @Override
    public List<ObjectInfo> list(String prefix) {
        String fullPrefix = objectKey(prefix) + "/";
        List<ObjectInfo> files = new ArrayList<>();
        String continuation = null;
        do {
            ListObjectsV2Request request = new ListObjectsV2Request(properties.getBucket())
                    .withPrefix(fullPrefix).withMaxKeys(1000);
            if (continuation != null) {
                request.setContinuationToken(continuation);
            }
            ListObjectsV2Result result = oss.listObjectsV2(request);
            for (OSSObjectSummary summary : result.getObjectSummaries()) {
                if (summary.getKey().endsWith("/")) {
                    continue;
                }
                files.add(new ObjectInfo(summary.getKey().substring(fullPrefix.length()), summary.getSize()));
            }
            continuation = result.isTruncated() ? result.getNextContinuationToken() : null;
        } while (continuation != null);
        return files.stream().sorted(Comparator.comparing(ObjectInfo::path)).toList();
    }

    @Override
    public void deleteByPrefix(String prefix) {
        String fullPrefix = objectKey(prefix) + "/";
        List<String> keys = new ArrayList<>();
        String continuation = null;
        do {
            ListObjectsV2Request request = new ListObjectsV2Request(properties.getBucket())
                    .withPrefix(fullPrefix).withMaxKeys(1000);
            if (continuation != null) {
                request.setContinuationToken(continuation);
            }
            ListObjectsV2Result result = oss.listObjectsV2(request);
            result.getObjectSummaries().forEach(summary -> keys.add(summary.getKey()));
            continuation = result.isTruncated() ? result.getNextContinuationToken() : null;
        } while (continuation != null);
        if (!keys.isEmpty()) {
            oss.deleteObjects(new DeleteObjectsRequest(properties.getBucket()).withKeys(keys));
        }
    }

    private String objectKey(String key) {
        return namespace + ArtifactKeys.requireValid(key);
    }

    private static boolean isBlank(String value) {
        return value == null || value.isBlank();
    }
}
```

- [ ] **Step 6: 主配置补 OSS 占位（凭证只走 env）**

`application.yml` 的 `uwork.artifacts` 段补：

```yaml
    oss:
      endpoint: ${UWORK_ARTIFACTS_OSS_ENDPOINT:}
      internal-endpoint: ${UWORK_ARTIFACTS_OSS_INTERNAL_ENDPOINT:}
      access-key-id: ${UWORK_ARTIFACTS_OSS_ACCESS_KEY_ID:}
      access-key-secret: ${UWORK_ARTIFACTS_OSS_ACCESS_KEY_SECRET:}
      bucket: ${UWORK_ARTIFACTS_OSS_BUCKET:}
      key-prefix: ${UWORK_ARTIFACTS_OSS_KEY_PREFIX:}
```

（占位默认空：仅 `type=oss` 时才绑定并 fail-fast，local 模式不受影响。）

- [ ] **Step 7: 运行确认通过**

Run: `cd uwork-server && mvn -q test -Dtest=OssArtifactStorageTest -Dsurefire.failIfNoSpecifiedTests=false`
Expected: PASS（5 例）。再跑 `cd uwork-server && mvn -q test` 确认全量单测与包边界门绿。

- [ ] **Step 8: 提交**

```bash
git add uwork-server/pom.xml \
  uwork-server/src/main/java/com/uwork/server/config/ArtifactOssProperties.java \
  uwork-server/src/main/java/com/uwork/server/catalog/storage/OssArtifactStorage.java \
  uwork-server/src/main/resources/application.yml \
  uwork-server/src/test/java/com/uwork/server/catalog/storage/OssArtifactStorageTest.java
git commit -m "feat(server): 制品存储新增 OSS 后端与凭证启动校验"
```

---

### Task 5: 客户端注入平台公钥

**Files:**
- Create: `uwork-client/frontend/src/main/artifact-key.ts`
- Modify: `uwork-client/frontend/src/main/kernel.ts`（spawn env，95-105 行）
- Test: `uwork-client/frontend/src/main/__tests__/kernel-artifact-key.test.ts`

**Interfaces:**
- Consumes: 内核既有协议 `UWORK_PLATFORM_PUBLIC_KEY`（`uwork_kernel/cli.py:20-29`，base64 raw 32 字节）。
- Produces: 主进程 spawn 内核时恒注入该变量；市场源安装与专家绑定补装不再因「缺平台公钥」被拒。

- [ ] **Step 1: 写失败测试**

`kernel-artifact-key.test.ts`（沿用 `kernel-ready.test.ts` 的 spawn mock 形制，额外捕获 env）：

```ts
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  root: "",
  env: null as Record<string, string> | null,
}));

vi.mock("node:child_process", () => ({
  spawn: (_cmd: string, _args: string[], options: { env: Record<string, string> }) => {
    mocks.env = options.env;
    const child = new EventEmitter() as EventEmitter & {
      exitCode: number | null;
      stderr: EventEmitter;
      kill: () => boolean;
    };
    child.exitCode = null;
    child.stderr = new EventEmitter();
    child.kill = () => {
      child.exitCode = 0;
      child.emit("exit", 0);
      return true;
    };
    return child;
  },
}));
vi.mock("../paths", () => ({ dataRoot: () => mocks.root }));
vi.mock("../port-check", () => ({ isPortFree: async () => true }));

import { KernelSupervisor } from "../kernel";
import { ARTIFACT_PUBLIC_KEY } from "../artifact-key";

describe("内核平台公钥注入", () => {
  beforeEach(() => {
    mocks.root = mkdtempSync(path.join(tmpdir(), "uw-kernel-key-"));
    mocks.env = null;
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    rmSync(mocks.root, { recursive: true, force: true });
    delete process.env.UWORK_PLATFORM_PUBLIC_KEY;
  });

  it("缺省注入内置制品公钥", async () => {
    const supervisor = new KernelSupervisor();
    await supervisor.start("account-a");
    expect(mocks.env?.UWORK_PLATFORM_PUBLIC_KEY).toBe(ARTIFACT_PUBLIC_KEY);
    await supervisor.stop();
  });

  it("环境变量覆盖内置常量", async () => {
    process.env.UWORK_PLATFORM_PUBLIC_KEY = "env-override-key";
    const supervisor = new KernelSupervisor();
    await supervisor.start("account-a");
    expect(mocks.env?.UWORK_PLATFORM_PUBLIC_KEY).toBe("env-override-key");
    await supervisor.stop();
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `cd uwork-client/frontend && pnpm test src/main/__tests__/kernel-artifact-key.test.ts`
Expected: FAIL —— `../artifact-key` 不存在。

- [ ] **Step 3: 新建公钥常量**

`artifact-key.ts`：

```ts
/**
 * 制品签名平台公钥（Ed25519 raw 32 字节 base64；内核 UWORK_PLATFORM_PUBLIC_KEY 协议）。
 * 当前值对应 uwork-server application-dev.yml 的 dev 签名私钥；生产发布前置换为生产公钥。
 * 与 updater.ts 的更新包公钥（SPKI DER）不是同一密钥，禁止复用。
 */
export const ARTIFACT_PUBLIC_KEY = "7sDWPyc3aLDOCTVfIdBv866qw2RAReolSei7YOV8aic=";
```

- [ ] **Step 4: spawn env 注入**

`kernel.ts` 顶部 import：

```ts
import { ARTIFACT_PUBLIC_KEY } from "./artifact-key";
```

`spawn` 的 env 对象新增一行（与既有 `UWORK_SERVER_URL` 同级）：

```ts
        UWORK_PLATFORM_PUBLIC_KEY:
          process.env.UWORK_PLATFORM_PUBLIC_KEY ?? ARTIFACT_PUBLIC_KEY,
```

- [ ] **Step 5: 运行确认通过**

Run: `cd uwork-client/frontend && pnpm test src/main/__tests__/kernel-artifact-key.test.ts`
Expected: PASS（2 例）。再跑 `make client-check` 确认类型与全量组件测试绿。

- [ ] **Step 6: 提交**

```bash
git add uwork-client/frontend/src/main/artifact-key.ts \
  uwork-client/frontend/src/main/kernel.ts \
  uwork-client/frontend/src/main/__tests__/kernel-artifact-key.test.ts
git commit -m "feat(client): 主进程向内核注入制品签名平台公钥"
```

---

### Task 6: 全量门禁与 dev 验证前置

**Files:**
- 无代码改动（仅验证与留痕；如需 dev 数据动作，另行授权）

**Interfaces:**
- Consumes: Task 1–5 全部交付。
- Produces: 门禁绿证据；dev 验证前置清单（数据恢复与配置切换）。

- [ ] **Step 1: 云端全量单测与市场 IT**

```bash
cd uwork-server && mvn -q test
cd uwork-server && mvn -q test -Dtest='CapabilityMarketIT,CapabilityAdminIT,CapabilitySkillDraftIT,CapabilityPackageContractIT' -Dgroups=it -Dsurefire.exclude.it= -Dsurefire.failIfNoSpecifiedTests=false
```

Expected: 全绿；`ArchitectureRulesTest` 无违规。

- [ ] **Step 2: 客户端与内核门禁**

```bash
cd /Users/flonchou/Code/GitCode/uwork && make client-check && make kernel-test && make kernel-lint && make guardrails
```

Expected: 全绿（本次未改内核代码，`kernel-test`/`kernel-lint` 应与基线一致；若红先归因基线）。

- [ ] **Step 3: 记录 dev 验证前置（不改数据）**

在 `tmp/` 追加一份验证前置清单（不入库），内容包含：

- dev 服务启动参数：`-Duwork.artifacts.local.dir=<绝对路径>`（或 `UWORK_ARTIFACTS_DIR`）；若要验证 OSS：`UWORK_ARTIFACTS_STORAGE_TYPE=oss` ＋ 四个 OSS env。
- 现存 `uwork-server/artifacts`（图标/草稿/旧制品）的一次性迁移目标目录。
- dev 库 5 个已发布版本制品文件缺失，需先恢复（重新上传为新版本并发布，或经授权重建 dev 库后重新同步）；同版本重复同步不会重建制品。
- 客户端重启方式：`UWORK_PLATFORM_PUBLIC_KEY` 已由主进程内置注入，无需额外 env。

- [ ] **Step 4: 提交（仅当有代码改动时）**

本任务无代码改动则不提交；若 Step 1/2 暴露问题并修复，按修复内容单独提交。

---

## Self-Review

- **规格覆盖**：Task 0 登记 → Task 1 错误码 → Task 2 SPI/本地/配置类 → Task 3 消费点迁移 → Task 4 OSS → Task 5 客户端公钥 → Task 6 门禁与验证前置。三处审核阻塞（制品缺失、目录漂移、公钥缺失）分别由 Task 3/2、Task 2、Task 5 覆盖；OSS 支持由 Task 4 覆盖；配置类要求由 `ArtifactLocalProperties`/`ArtifactOssProperties` 覆盖。
- **占位符**：无 TBD/待补；每个代码步骤给出可直接落盘的内容；测试步骤给出可运行命令与期望。
- **类型一致性**：`ArtifactStorage` 方法名在 Task 2/3/4 一致（`put/open/getBytes/size/exists/delete/list/deleteByPrefix`）；`ObjectInfo(path,size)` 在本地与 OSS 两侧同义；`ArtifactMissingException` 由存储层抛出、服务层捕获；`ArtifactKeys.requireValid` 两后端共用。
- **中间态可编译**：Task 2 只增不改（旧 `ArtifactStore` 与旧测试键仍在），Task 3 一次性迁移并删除旧实现，Task 4/5 各自独立。

## 执行交接

计划已保存到 `docs/plans/capability-market-install-remediation-2026-12.md`。云端泳道（Task 0–4、6）与客户端泳道（Task 5）文件域互斥，可并行；dev 数据恢复不在本计划内，需单独授权。
