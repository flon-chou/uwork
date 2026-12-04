# 能力市场整改（AgentCore 移植）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans（本会话顺序）或按 §2 泳道拆给 Qoder 新会话并行实施。**禁止用子代理实施**（用户裁定）；泳道间用 worktree 隔离。Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 uwork-console 平台能力市场的布局与三类能力的新增/导入/编辑流程整改为 AgentCore 能力市场的目标态，并修复外部同步的真实上游契约。

**Architecture:** 流程与交互整套移植 AgentCore（源码级映射已完成），数据模型保留 uwork 统一 capability＋version；新增分类字典表与技能草稿工作区两个域；外部网关只改映射层与配置，控制器/幂等/签名/扫描链路不动。

**Tech Stack:** uwork-server（Java 25 · Spring Boot · Flyway · Hutool）；uwork-console（React · TypeScript · Vite · antd 6 · vitest）；新增依赖 `jszip`、`@monaco-editor/react`（仅 console）。

**Spec:** 设计真源 [docs/design/software-design/](../design/software-design/README.md) §2.6/§3.17、[docs/design/console-ui.md](../design/console-ui.md) §5.2/§7.4、[docs/specs/platform.md](../specs/platform.md) US-PLT-02/03；移植源 `/Users/flonchou/Code/GitCode/lthink/agentcore`（下文简称 AC）。

## Global Constraints

- 文档与代码注释一律中文；新术语先登记 glossary 再使用。
- 表/字段/状态机/接口/错误码**先登记 software-design 再实现**（§1 锚点）；已应用迁移不修改，新增顺延 V13/V14。
- 接口无契约层（ADR-022）：后端实现为真源，console 自持类型；集成测试直调真实接口，不手搓平行 mock 契约夹具。
- 能力包唯一契约 capability.json：必填 `capability_id/kind/version/display_name`，可选 `icon_key/source/permissions`；入口文件 skill=SKILL.md、connector=connector.json、plugin=plugin.json。**不引入 AC 的 plugin.json/Agent Plugins schema**。
- 凭证红线：只登记键名（key_ref），密钥走客户端钥匙串；请求/响应/日志/审计零密钥明文。**不搬 AC 的云端 AES-GCM 凭证保管与 env 值收集**。
- `icon_key` 只允许本地注册表键，禁远程 URL；上游 iconUrl/logo_url 一律忽略回退类型图标。
- 市场安装强制 Ed25519 签名 fail-closed；发布必经 ArtifactScanner.scan＋ArtifactSigner.signDigest（复用 uploadBytes 链路）。
- 状态机保留 `draft/published/retired`；UI 文案 retired＝**已下架**（StatusTag 单落点）。不引入 AC 的 TESTING/ACTIVE/INACTIVE/ERROR。
- 同步/导入**默认落草稿**；同步结果页提供「发布所选」批量动作（2026-12-02 用户裁定）。
- 第三方搜索/预览/下载全部经服务端代理；base URL 只由部署配置注入（防 SSRF）；前端不直连外部域名。
- OpenAPI 导入与 SkillHub 连接器导入保持**禁用入口**（内核仅 MCP stdio/http；AC 的 OpenAPI 运行时 uwork 不具备）。
- console 反馈走 `App.useApp()` hook（UI-13）；样式用 antd token，禁硬编码色值；渲染层禁导入 electron（本包无关）。
- 测试口径：server 定向 `mvn -q -Dtest=X -Dsurefire.failIfNoSpecifiedTests=false test`（uwork-server 单模块）；console `pnpm test`（vitest）只写纯逻辑定向测试，**UI 布局任务不新增页面测试**，以 `make console-check`＋浏览器走查验收（用户偏好）。
- 提交 Conventional Commits、首行 ≤100 字符；gate 红先归因；禁 `--no-verify`。每任务末提交。
- 内核（uwork-client/backend）本轮**零改动**；AgentScope 钉版 2.0.12 不动。

---

## 1 登记锚点（先回写设计正文，再动代码）

实施第一步是把本节回写进 design 正文（不另立平行修订稿），随后各泳道引用锚点编号。

### 1.1 新表与字段（V13／V14）

```sql
-- V13__capability_category_dictionary.sql（L2 owns）
CREATE TABLE business_capability_category (
  code VARCHAR(32) PRIMARY KEY,
  label VARCHAR(64) NOT NULL,
  description VARCHAR(255),
  applies_to JSON NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  status VARCHAR(16) NOT NULL CHECK (status IN ('published','unpublished')),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;
ALTER TABLE business_capability ADD COLUMN category_code VARCHAR(32) NULL AFTER summary;
ALTER TABLE business_capability ADD COLUMN requires_credential TINYINT(1) NOT NULL DEFAULT 0 AFTER category_code;
-- requires_credential：uploadBytes 扫描时解析包内 connector.json 的 env_key_refs/headers_key_refs，
-- 任一非空＝1（「需授权」标签唯一后端支撑；插件/技能恒 0）。
-- 种子 15 项（code/label/applies_to 照 AC V103，applies_to 为 ["plugin","skill","connector"] 子集）：
-- product-design 产品设计[全]、engineering 技术工程[全]、game-spatial 游戏空间[plugin,skill]、
-- data-ai 数据智能[全]、marketing-growth 营销增长[全]、content-creative 内容创作[全]、
-- sales-commerce 销售商务[全]、finance-investment 金融投资[全]、operations-hr 运营人力[全]、
-- project-quality 项目质量[全]、security-compliance 法务安全[全]、
-- industry-consultant 行业顾问[skill,connector]、world-wise 全球发展[skill,connector]、
-- education 教育学习[全]、other 其他[全]
```

```sql
-- V14__capability_skill_draft.sql（L5 owns）
CREATE TABLE business_capability_draft (
  capability_id VARCHAR(12) PRIMARY KEY,
  base_version VARCHAR(32) NULL,
  updated_by VARCHAR(12) NOT NULL,
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;
-- 草稿文件本体落 ArtifactStore baseDir 下 drafts/{capability_id}/ 相对键（复用 resolve() 越界校验），
-- 不入库正文；business_capability_draft 只登记草稿存在性与基线版本。
```

校验口径（登记 §3.17）：分类**单选**（size≤1，空＝未分类）；新选 code 必须存在＋published＋applies_to 覆盖 kind；**存量已持有 code 豁免**（字典下架不锁死存量）。

### 1.2 端点登记（§3.17 端点表新增/扩展）

| 方法 | 路径 | 要点 |
|---|---|---|
| GET | `/api/v1/admin/capability-categories?appliesTo=` | 仅 published；侧栏/表单字典 |
| GET | `/api/v1/admin/capability-categories/manage` | 全量含 unpublished＋referenceCount；平台运营专属 |
| POST/PUT/DELETE | `/api/v1/admin/capability-categories`、`/{code}` | 新建/编辑（code 不可改）/逻辑下架 |
| POST | `/api/v1/admin/capability-categories/{code}/restore` | 恢复 |
| GET | `/api/v1/admin/capabilities` | **扩展** `keyword/source/category/sort(latest\|name)`；响应 items 增 `category_code/requires_credential` |
| POST | `/api/v1/admin/capabilities/external/skills/sync` | **扩展** body 增 `categories`（批次单选分类，整批先校验再对成功项落库） |
| POST | `/api/v1/admin/capabilities/plugins/upload` | multipart zip→`{staging_key, parse_result, existing_capability}`；**不落库** |
| POST | `/api/v1/admin/capabilities/plugins/confirm` | `{staging_key, publisher, category_code?, display_name?, summary?}`→建能力＋draft 版本 |
| POST | `/api/v1/admin/capabilities/skills/draft` | `{skill_md_raw?, display_name?, category_code?}`→建能力＋草稿工作区 |
| POST | `/api/v1/admin/capabilities/skills/import-zip` | multipart file＋category_code→解析建草稿工作区 |
| GET/POST/PUT/DELETE | `/api/v1/admin/capabilities/{id}/draft/files…` | 文件树/读/写/建/删；仅草稿态 |
| POST | `/api/v1/admin/capabilities/{id}/draft/revert` | published→草稿基线（复制最新 published 版本 SKILL.md 及资源） |
| POST | `/api/v1/admin/capabilities/{id}/draft/publish` | `{version, changelog?}`→建包→scan→sign→uploadBytes→publish→清草稿 |
| PUT | `/api/v1/admin/capabilities/{id}/info` | `{display_name?, summary?, category_code?}`；能力级展示字段，身份锚点禁改 |

错误码新增（§3.17 错误码表）：`CAPABILITY_CATEGORY_INVALID`(400)、`CAPABILITY_STAGING_NOT_FOUND`(404)、`CAPABILITY_DRAFT_NOT_FOUND`(404)、`CAPABILITY_DRAFT_PATH_INVALID`(400)、`CAPABILITY_DRAFT_STATE_INVALID`(409)、`CAPABILITY_SKILL_MD_INVALID`(400)。

### 1.3 交互与文案回写（console-ui.md §5.2/§7.4、platform.md 判据）

- 菜单「供给」组增「能力类别」`/ops/capability-categories`（平台运营专属维护页）。
- 市场页：搜索＋来源筛选（all/manual/skillhub/modelscope/mcp/openapi）＋状态筛选＋技能 Tab 排序（latest/name）；筛选进 URL 命名空间键 `pl_/sk_/cn_`；卡片四段；新建弹窗 2x2 卡片。
- 「需授权」标签**仅连接器**渲染：latest 版本 connector.json 的 `env_key_refs`/`headers_key_refs` 非空。插件/技能本期不渲染（uwork manifest 无 credentialKeys 面，另期）。
- 同步/导入默认草稿＋结果页「发布所选」；技能在线编辑器与 revert 口径；插件两阶段上传与目录打包（前端 JSZip）。
- StatusTag `retired` 文案改「已下架」（[StatusTag.tsx:81](../../uwork-console/src/components/StatusTag.tsx#L81) 单落点）。

---

## 2 泳道划分、所有权与合并顺序

| 泳道 | 范围 | worktree 分支 | 共享落点所有权 |
|---|---|---|---|
| L1 | 上游契约修复（server） | `feat/market-upstream-2026-12` | SourceHttpClient、三个 Gateway、application.yml sources 段 |
| L2 | 分类字典（server＋console） | `feat/market-category-2026-12` | V13、Category* 新文件、console `components/capability/CategorySelect.tsx`、`CapabilityCategoryRail.tsx`、维护页、AdminLayout 供给组 |
| L3 | 市场壳与卡片（server 列表扩展＋console） | `feat/market-shell-2026-12` | CapabilityMarketPage、CapabilityPanel、CapabilityCards、CapabilityCreateChooser、StatusTag、api/catalog.ts 列表段 |
| L4 | 插件两阶段＋编辑信息（server＋console） | `feat/market-plugin-2026-12` | PluginUploadModal、EditInfoModal、api/catalog.ts 插件段、PUT info |
| L5 | 技能编辑器/导入/同步（server＋console） | `feat/market-skill-2026-12` | V14、Draft* 新文件、SkillEditorPage、SkillImportModal、ExternalMarketModal 技能段、api/catalog.ts 技能段 |
| L6 | 连接器注册/导入（console 为主） | `feat/market-connector-2026-12` | McpRegisterModal、ModelscopeMcpImportModal、ExternalMarketModal 连接器段、api/catalog.ts 连接器段 |

**合并顺序：L1 → L2 → L3 → L4 → L5 → L6**（L4/L5/L6 依赖 L3 的壳与 L2 的 CategorySelect；L5 依赖 L4 的 EditInfoModal）。并行开发期各泳道只改自己 owns 的文件；`api/catalog.ts` 按段追加、冲突以合并顺序后者 rebase 解决。ExternalMarketModal 由 L5/L6 分段改（技能段/连接器段），合并时 L6 rebase L5。

**编排**：每泳道一个 Qoder 新会话＋独立 worktree（`git worktree add`）；监督回调先核实旧回合；分阶段 commit；真机冒烟剔除（浏览器走查在本机 dev 做）。

### Task 0: 设计登记回写（先于一切代码，主会话执行）

**Files:** Modify `docs/design/software-design/`（§2.6 新表清单＋§3.17 端点/错误码/校验口径）、`docs/design/console-ui.md`（§5.2 菜单＋§7.4 交互规格）、`docs/specs/platform.md`（US-PLT-02/03 判据：草稿默认＋一键发布、分类、编辑器、两阶段上传）。

- [ ] 把 §1 锚点逐条回写正文（不另立平行修订稿）；glossary 核对无新禁用词。
- [ ] `make guardrails`（文档链接/禁用词）绿。
- [ ] Commit `docs: 登记能力市场整改锚点（分类/草稿/端点/错误码/交互口径）`

---

## 3 泳道 L1：上游契约修复

移植源（真实契约已 curl 实证，见 AC docs/plans/2026-09-18-skillhub-external-market-sync.md、2026-09-20-modelscope-external-market-sync.md、docs/specs/2026-09-20-act-modelscope-mcp-import-design.md）：
- AC `agentcore-infra/src/main/java/com/lthink/agentcore/infra/skillhub/SkillHubGatewayImpl.java:58-99`
- AC `agentcore-infra/.../ModelScopeGatewayImpl.java:66-117`
- AC `agentcore-infra/.../ModelScopeMcpMarketGatewayImpl.java:88-213`

### Task 1: SourceHttpClient 增 PUT

**Files:** Modify `uwork-server/src/main/java/com/uwork/server/catalog/service/SourceHttpClient.java`；Test `uwork-server/src/test/java/com/uwork/server/catalog/service/SourceHttpClientTest.java`（沿用既有本地 HttpServer 假上游模式，见 SkillMarketGatewayTest）

**Interfaces:** Produces `public String putText(String url, String jsonBody)`（非 2xx/404/超限映射与 getText 同口径）。

- [ ] 写失败测试：假上游收 PUT＋JSON body 回 200 断言透传；回 404 断言 `CAPABILITY_EXTERNAL_ITEM_NOT_FOUND`；回 500 断言 `CAPABILITY_EXTERNAL_SOURCE_UNAVAILABLE`。
- [ ] 跑测试确认红：`cd uwork-server && mvn -q -Dtest=SourceHttpClientTest -Dsurefire.failIfNoSpecifiedTests=false test`
- [ ] 实现：把 `request(url, method, body)` 的方法白名单扩到 PUT（`HttpRequest.BodyPublishers.ofString`＋Content-Type/Accept application/json），`putText` 委托之；其余映射不动。
- [ ] 跑测试绿＋`make cloud-test` 归因既有红。
- [ ] Commit `feat(server): 来源 HTTP 客户端支持 PUT（魔搭 MCP 广场契约）`

### Task 2: SkillHub 网关真实契约

**Files:** Modify `.../catalog/service/SkillHubGateway.java`；Test 既有 `SkillHubGatewayTest`/`SkillMarketGatewayTest` 更新假上游契约。

**Interfaces:** 搜索 URL `{base}/api/skills?page={1起}&order=desc&sortBy=score&size=20[&keyword={enc}]`；响应 `{code==0, message, data:{skills[], total}}`；条目 `slug/name/description/iconUrl/version/ownerName/downloads` → uwork `external_id=slug、display_name=name、publisher=ownerName、summary=description、version、icon_key=null（忽略 iconUrl）`；下载 `{base}/api/v1/download?slug={enc}&source=dsh`（zip，100MB 上限沿用）。上游恒 20 条/页：忽略请求 size，分页 total 用上游 total。

- [ ] 更新假上游测试到新路径/字段（先红）。
- [ ] 改 search/preview/download 映射；slug 白名单 `^[a-zA-Z0-9._-]{1,128}$` 拒绝路径穿越。
- [ ] 绿＋定向测试。Commit `fix(server): SkillHub 网关对齐真实上游契约`

### Task 3: 魔搭技能网关契约核对

**Files:** Modify `.../ModelScopeSkillGateway.java`＋测试。

**Interfaces:** 搜索 `{base}/skills?page_size=20&page_number={1起}[&search={enc}]`（仅 snake_case 生效）；响应 `{success, request_id, data:{skills[], total}}`；条目 `id`(owner/name)、`display_name`(空回退 id 的 name 段)、`description`(空回退 `locales.zh.description`)、`owner`、`downloads`；**无版本号→回退 1.0.0＋warning**（沿用 syncItem 既有口径）；下载 `{archiveBase}/skills/{enc(owner)}/{enc(name)}/archive/zip/master`。

- [ ] 假上游测试改契约（先红）→ 改映射 → 绿。Commit `fix(server): 魔搭技能网关对齐真实上游契约`

### Task 4: 魔搭 MCP 广场改 PUT dolphin

**Files:** Modify `.../ModelScopeMcpGateway.java`、`CapabilitySourceProperties.java`、`application.yml`；Test 更新。

**Interfaces:** 新增配置 `uwork.capability.sources.modelscope.mcp-base-url`（默认 `https://modelscope.cn/api/v1`，env `UWORK_MODELSCOPE_MCP_BASE_URL`）。搜索＝`PUT {mcpBase}/dolphin/mcpServers`，body `{"PageSize":30,"PageNumber":N,"Query":"<kw>","Criterion":[]}`；响应 `{Code==200, Message, Data:{McpServer:{McpServers[], TotalCount}}}`；条目 PascalCase `Publisher/Name/ChineseName/AbstractCN|Abstract/FromSiteIcon/Category[]/License/CallVolume/Tools[]/ReadmeCN|Readme/ServerConfig/EnvSchema` → uwork `publisher/display_name=ChineseName||Name/summary=AbstractCN||Abstract/tool_count=Tools.length/env_keys=EnvSchema.properties 的 key 集/config_available=ServerConfig[0].mcpServers 中存在含 command 条目/icon_key=null`。**无详情端点**：preview＝`Query=<publisher>` 召回后按 Publisher 精确匹配；stdio 配置取第一个含 command 的 mcpServers 条目；readme 取 ReadmeCN||Readme。

- [ ] 假上游测试改 PUT/PascalCase（先红）→ 改映射与配置 → 绿。
- [ ] `make guardrails`（配置段不涉禁用词）＋定向测试。Commit `fix(server): 魔搭 MCP 广场改 PUT dolphin 真实契约`

### Task 5: 真实上游联调走查

- [ ] 按下列 curl 清单取证（免鉴权）并把结果写入验收报告 §9：
  `curl 'https://api.skillhub.cn/api/skills?page=1&order=desc&sortBy=score&size=20'`；
  `curl 'https://modelscope.cn/openapi/v1/skills?page_size=20&page_number=1'`；
  `curl -X PUT 'https://modelscope.cn/api/v1/dolphin/mcpServers' -H 'Content-Type: application/json' -d '{"PageSize":30,"PageNumber":1,"Query":"","Criterion":[]}'`
- [ ] 由**用户**重启云端服务（IntelliJ 运行配置）后浏览器走查：技能 SkillHub/魔搭同步弹窗搜索有结果、魔搭 MCP 导入弹窗搜索有结果、预览/同步逐项结果真实（代理不擅自杀/重启用户进程）。
- [ ] Commit `test(server): 外部来源真实上游联调证据`（报告随验收任务提交亦可）

---

## 4 泳道 L2：分类字典全链路

移植源：AC `agentcore-domain/.../tools/service/CapabilityCategoryValidator.java:39-58`、`agentcore-app/src/main/resources/db/migration/V103__capability_category_dictionary.sql:24-39`、AC UI `components/capability/{CapabilityCategoryRail,CategorySelect}.tsx`、`features/capability/CapabilityCategoryPage.tsx`。

### Task 6: V13 迁移＋登记

**Files:** Create `uwork-server/src/main/resources/db/migration/V13__capability_category_dictionary.sql`（§1.1 DDL＋种子）；Modify design §2.6/§3.17 登记。

- [ ] 回写登记 → 写迁移 → `make cloud-migrate`（测试库）验证 → `make cloud-test` 归因。
- [ ] Commit `feat(server): 能力分类字典表与种子（V13）`

### Task 7: 分类校验/服务/控制器

**Files:** Create `.../catalog/service/CapabilityCategoryService.java`、`.../catalog/controller/CapabilityCategoryController.java`；Test `CapabilityCategoryServiceTest`。

**Interfaces:** `validateSingle(String kind, String code, String existingCode)`：空放行；>1 拒（本期接口只收单值，size 校验在 DTO）；新 code 须存在＋published＋appliesTo 含 kind；等于存量 code 豁免。`listPublished(appliesTo)`、`manage()`（含 referenceCount＝business_capability.category_code 计数）、`create/update(code 不可改)/delist/restore`。写面 operator 鉴权沿用 SessionResolver 拦截器口径。

- [ ] 失败测试（单选/ unpublished 拒/ appliesTo 拒/ 存量豁免/ restore）→ 实现 → 绿。
- [ ] Commit `feat(server): 能力分类字典服务与维护端点`

### Task 8: console 分类组件与维护页

**Files:** Create `uwork-console/src/api/capabilityCategories.ts`、`src/components/capability/CategorySelect.tsx`、`src/components/capability/CapabilityCategoryRail.tsx`、`src/domains/platform/capability/CapabilityCategoryPage.tsx`；Modify `src/layout/AdminLayout.tsx` 供给组、`src/App.tsx` 路由。

**Interfaces:** `CategorySelect({kind, value, onChange, allowClear})` 只读 published 字典＋appliesTo 过滤，禁硬编码兜底；`CapabilityCategoryRail({kind, value, onChange})` 命中 <2 类整栏隐藏、单选再点取消、**不渲染「未分类」入口**（AC 现状仅哨兵供过滤，勿凭空补造）。维护页：新建/编辑(code 禁改)/逻辑下架/restore/referenceCount。

- [ ] 实现（移植 AC 组件结构，antd6 token 化）→ `make console-check` → 浏览器走查维护页 CRUD 与侧栏过滤。
- [ ] Commit `feat(console): 能力分类侧栏、选择器与维护页`

---

## 5 泳道 L3：市场壳与卡片

移植源：AC UI `features/capability/CapabilityMarketPage.tsx`、`components/capability/CapabilityFilterBar.tsx`、`features/tools/PluginPanel.tsx:170-284`（卡片四段）、`features/skillmarket/SkillCreateChooser.tsx`＋`CapabilityChooserModal.tsx`（2x2）。

### Task 9: 列表端点扩展

**Files:** Modify `.../catalog/controller/CapabilityAdminController.java:48`、`.../CapabilityAdminService.java:34`＋对应 repository/SQL；Test 扩展既有列表测试。

**Interfaces:** `listCapabilities(kind, status, keyword, source, category, sort, page, size)`；keyword 对 display_name/summary LIKE；source＝source_type；category＝category_code（`unclassified` 哨兵＝IS NULL）；sort latest＝created_at desc、name＝display_name asc；默认 latest。响应 items 增 `category_code/requires_credential`。同任务在 `CapabilityAdminService.uploadBytes` 扫描段解析包内 connector.json 的 `env_key_refs/headers_key_refs` 非空→`requires_credential=1`（ArtifactScanner.ScanResult 增 `requiresCredential` 字段，消费方同步更新）。

- [ ] 失败测试（keyword/source/category/sort 组合）→ 实现 → 绿。Commit `feat(server): 能力列表支持搜索/来源/分类/排序`

### Task 10: console 市场壳重排

**Files:** Modify `CapabilityMarketPage.tsx`、`CapabilityPanel.tsx`、`CapabilityCards.tsx`、`CapabilityCreateChooser.tsx`、`components/StatusTag.tsx:81`、`api/catalog.ts` 列表段。

**Interfaces:** 筛选条＝搜索 Input(280)＋来源 Segmented＋状态 Segmented（已下架）＋排序 Segmented（**仅 skills**：latest/name）；全部进 URL 命名空间键（`pl_q/pl_status/…`，replace）；卡片四段＝head(图标＋名称＋标签行[类型/来源/状态/vX/需授权])→desc(两行摘要)→foot(`制品 {sha256前8}…` Tooltip＋[上传新版][下架])；**需授权标签读 `item.requires_credential`**（仅连接器为 1，服务端 T9 落列；console Capability 类型同步增 `category_code/requires_credential`）；标题点击进 Drawer 保留；下架＝CapabilityActions retire＋ConfirmChange；Chooser 改 `display:grid;grid-template-columns:1fr 1fr` 卡片式（disabled 卡渲染「暂不可用」Tag 并拦截点击）；NewCard 文案：插件/技能「上传 zip 制品或选择目录，解析校验后存为草稿」、连接器「导入 OpenAPI、注册 MCP 或从魔搭导入」。

- [ ] 实现（不新增页面测试）→ `make console-check` → 浏览器走查三 Tab 筛选/URL/卡片/弹窗/下架确认。
- [ ] Commit `feat(console): 能力市场布局对齐目标态（筛选/卡片/2x2 新建）`

---

## 6 泳道 L4：插件两阶段上传＋编辑信息

移植源：AC `domain/tools/service/PluginUploadService.java`（两段式/同版本分治）、AC UI `features/tools/PluginUploadModal.tsx`、`pluginDirectoryPack.ts`、`ToolConnectionModal.tsx` plugin 分支。**manifest 解析保留 uwork ArtifactScanner.scan（capability.json），不搬 AC plugin.json parser。**

### Task 11: staging upload/confirm 端点

**Files:** Create `.../catalog/service/PluginUploadService.java`、控制器方法挂 `CapabilityAdminController`；Test `PluginUploadServiceTest`。

**Interfaces:** `upload(MultipartFile)`→ArtifactScanner.scan 校验→暂存 `staging/{uuid}.zip`（ArtifactStore.resolve 越界校验）→`{staging_key, parse_result:{manifest, entry_count, uncompressed_bytes, scan_verdict}, existing_capability}`（按 manifest.capability_id 或名称唯一键投影）；**不落库**。`confirm(stagingKey, publisher, categoryCode, displayName?, summary?)`→重读 staging→不存在拒 `CAPABILITY_STAGING_NOT_FOUND`→分类校验→建能力（publisher 必填、display_name 缺省取 manifest）＋`admin.uploadBytes`→删 staging。同版本分治：draft 行内替换、published 同版本拒 `CAPABILITY_VERSION_EXISTS`（**不搬 AC「覆盖线上版本」**，版本不可变是 uwork 铁律）。

- [ ] 失败测试（staging 不落库/confirm 建草稿/缺 staging 拒/同版本拒/分类非法拒）→ 实现 → 绿。
- [ ] Commit `feat(server): 插件两阶段上传（staging 解析预览＋confirm 存草稿）`

### Task 12: console 插件上传弹窗＋目录打包

**Files:** Create `uwork-console/src/domains/platform/capability/PluginUploadModal.tsx`、`pluginDirectoryPack.ts`；Modify `CapabilityCreateChooser.tsx` 插件入口、`api/catalog.ts` 插件段；`package.json` 增 jszip。

**Interfaces:** 两阶段 select/confirm；select＝Upload.Dragger accept=.zip 或 `webkitdirectory` 目录（JSZip 打包、剔除 `.DS_Store/__MACOSX/Thumbs.db`、上限 200MB）；confirm＝解析预览（组件/权限/扫描结论）＋publisher 必填＋CategorySelect＋displayName/summary 预填可改；提交调 confirm。上传新版按钮复用同弹窗（existing 投影态）。

- [ ] `pluginDirectoryPack.ts` 纯逻辑定向 vitest（剔除规则/上限）→ 实现弹窗 → `make console-check` → 走查 zip 与目录两路。
- [ ] Commit `feat(console): 插件上传两阶段弹窗与目录打包`

### Task 13: 编辑信息端点与弹窗（三类共用）

**Files:** Modify `CapabilityAdminController`＋`CapabilityAdminService`（PUT info）；Create `uwork-console/src/domains/platform/capability/EditInfoModal.tsx`；Test 服务定向。

**Interfaces:** PUT info 只改能力级 display_name/summary/category_code（分类校验含存量豁免）；capability_id/kind/publisher/manifest 禁改。弹窗字段＝名称/摘要/CategorySelect；入口＝卡片「···」或 Drawer footer（L3 卡片 foot 已含上传新版/下架，编辑信息进 Drawer footer 与「···」菜单，遵循渠道卡口径：高频右上、其余收拢）。

- [ ] 失败测试 → 实现 → 绿＋console-check＋走查。Commit `feat: 能力编辑信息（能力级展示字段＋分类）`

---

## 7 泳道 L5：技能编辑器／导入／同步

移植源：AC `domain/skillmarket/service/SkillDraftService.java`（createDraft/updateDraft/importZipPackage/publishVersion/revertToDraft、占位 SKILL.md :1080-1095）、`SkillZipParser`（剥共同顶层目录）、AC UI `features/skillmarket/{SkillEditorPage,SkillImportModal,SkillMarketSyncModal}.tsx`、`skillParser.ts`、`components/SimpleCodeEditor.tsx`（Monaco）。

### Task 14: V14 草稿表＋草稿工作区存储

**Files:** Create `V14__capability_skill_draft.sql`（§1.1）、`.../catalog/service/SkillDraftStore.java`；Test `SkillDraftStoreTest`。

**Interfaces:** `SkillDraftStore`：`open(capabilityId, baseVersion, actor)`、`write(capabilityId, relPath, content)`、`read(capabilityId, relPath)`、`delete(capabilityId, relPath)`、`list(capabilityId)`、`clear(capabilityId)`；相对键经 ArtifactStore.resolve 越界校验（`drafts/{id}/…`），扩展名白名单（md/json/py/sh/txt/yaml/yaml/png/jpg/svg 等，照 AC :1032-1038 口径登记）；路径拒 `..`/绝对路径。

- [ ] 失败测试（越界拒/白名单拒/读写删/list）→ 实现 → 绿。Commit `feat(server): 技能草稿工作区（V14＋路径安全存储）`

### Task 15: 技能草稿/导入/文件/发布端点

**Files:** Create `.../catalog/service/SkillDraftService.java`＋控制器 `CapabilitySkillDraftController.java`；Test `SkillDraftServiceTest`。

**Interfaces:**
- `createDraft(skillMdRaw?, displayName?, categoryCode?)`：空白时生成占位 frontmatter（name/display-name/description＋`# 标题`＋`## When to use this skill`，照 AC :1080-1095）；建 capability(draft)＋draft 行＋工作区 SKILL.md。
- `importZip(file, categoryCode)`：≤100MB、拒 `..`/绝对路径/符号链接、必含 SKILL.md 且以 `---` frontmatter 开头、剥共同顶层包装目录→草稿工作区（**不建版本**）。
- `updateFile/readFile/listFiles/deleteFile`：仅草稿态（published 拒 `CAPABILITY_DRAFT_STATE_INVALID`，须先 revert）。
- `revert(id)`：published→draft 行；从最新 published 版本 zip（ArtifactStore.resolve＋ZipInputStream）解出 SKILL.md 与资源回工作区作基线。
- `publish(id, version, changelog?)`：SemVer＋严格递增（对既有 versions）→读工作区→frontmatter 解析 display_name→`CapabilityPackageBuilder.skill(...)`→`admin.uploadBytes`（scan＋sign＋draft 版本）→`admin.publish`→clear 工作区＋draft 行。扫描/签名失败不清草稿。
- frontmatter 事实源：updateFile 写 SKILL.md 时同步回写能力级 display_name/summary（解析 top-level name/display-name/description）。

- [ ] 失败测试（占位生成/zip 剥包装/缺 frontmatter 拒/published 编辑拒/revert 基线/发布递增/失败不清草稿）→ 实现 → 绿。
- [ ] Commit `feat(server): 技能草稿编辑、zip 导入与发布闸`

### Task 16: console frontmatter 解析＋导入弹窗

**Files:** Create `uwork-console/src/domains/platform/capability/skillParser.ts`、`SkillImportModal.tsx`；Test `skillParser.test.ts`；Modify Chooser 技能入口、api 技能段。

**Interfaces:** 移植 AC `skillParser.ts`（顶层键/metadata 嵌套/tags 三写法/块标量）；导入校验 ≤100MB＋扩展名 .zip/.md；.md→客户端解析预览→调 `skills/draft {skill_md_raw}`→跳编辑器；.zip→`skills/import-zip` multipart＋CategorySelect 补录→跳编辑器。

- [ ] parser 定向 vitest（先红后绿）→ 弹窗实现 → console-check → 走查两路。
- [ ] Commit `feat(console): 技能导入（zip/单 SKILL.md）与 frontmatter 解析`

### Task 17: console Monaco 编辑器页

**Files:** Create `uwork-console/src/domains/platform/capability/SkillEditorPage.tsx`、`components/SimpleCodeEditor.tsx`；Modify `App.tsx` 路由 `/ops/capability-market/skills/:id/edit`；package.json 增 @monaco-editor/react。

**Interfaces:** 左文件树（list/files API）＋右 Monaco 编辑/预览分屏（按扩展名映射语言）；SKILL.md 全文含 frontmatter 即事实源；保存＝PUT draft/files/content（500ms 防抖自动保存或显式保存按钮，采显式保存＋脏标记）；「更新技能」弹窗＝display_name/summary/CategorySelect（调 PUT info）；发布＝版本号＋changelog→draft/publish（ConfirmChange 展示扫描结论）；published 进入先 revert 提示按钮。预览 markdown 渲染须净化（DOMPurify 或 antd Typography 安全子集，禁 dangerouslySetInnerHTML 未净化）。

- [ ] 实现 → console-check → 走查：空白创建→编辑→保存→发布→市场可见；published→revert→改→发新版。
- [ ] Commit `feat(console): 技能 Monaco 在线编辑器与发布流`

### Task 18: 同步弹窗对齐＋结果页一键发布

**Files:** Modify `ExternalMarketModal.tsx` 技能段、`CapabilitySyncService.java`（categories 批次校验）；api 技能段。

**Interfaces:** browse（搜索回车、20/页、exists 禁选）→详情行内预览保留→settings 批次 CategorySelect→sync（默认草稿）→done 逐项结果＋**「发布所选」按钮**（对 succeeded 项逐个 publishVersion，ConfirmChange 二次确认；失败项不动）。批次分类先整批校验再对成功项落库（照 AC SkillHubController:104-113）。

- [ ] 服务定向测试（批次分类非法整批拒）→ console 实现 → console-check → 走查同步→草稿→一键发布。
- [ ] Commit `feat: 技能同步批次分类与结果页一键发布`

---

## 8 泳道 L6：连接器注册／导入

移植源：AC UI `features/tools/{McpRegisterModal,ModelscopeMcpImportModal,OpenApiImportWizard,ConnectorCreateChooser}.tsx`、`shared/authTypeMeta.ts`。**server 复用既有 import/mcp 与 modelscope/import（env 键白名单已有，McpImportService:152-160），不新增端点。**

### Task 19: MCP 注册表单/JSON 双模式

**Files:** Create `uwork-console/src/domains/platform/capability/McpRegisterModal.tsx`（替换 ExternalMarketModal 的 manual-mcp 表单段）；Modify api 连接器段。

**Interfaces:** 表单/JSON 粘贴双模式（parseMcpJson 支持 mcpServers 包裹、键名回填名称）；transport stdio/http（uwork 内核口径，不引入 streamable_http/sse 命名）；stdio→command/args/env_keys；http→url/header_keys；**只收键名**（placeholder 明示「值走客户端钥匙串」）；提交调既有 `/capabilities/import/mcp`（Idempotency-Key）。

- [ ] parseMcpJson 纯逻辑定向 vitest → 实现 → console-check → 走查双模式。
- [ ] Commit `feat(console): MCP 注册表单/JSON 双模式`

### Task 20: 魔搭 MCP 导入弹窗对齐

**Files:** Create `ModelscopeMcpImportModal.tsx`（替换 ExternalMarketModal 的 modelscope-mcp 段）；Modify Chooser 连接器入口。

**Interfaces:** 搜索/多选（`config_available=false` 禁选「仅托管」、exists 禁选）；EnvSchema 键渲染为**待授权键名 chips（只读，不收值）**；readme 行内预览净化；批次 CategorySelect；提交 `{items:[{publisher, env_keys}], categories}` 调既有 import（env 白名单服务端已校验）。落草稿后走 L3 发布/下架面。

- [ ] 实现 → console-check → 走查（真实上游经 L1）。Commit `feat(console): 魔搭 MCP 导入弹窗对齐目标态`

### Task 21: 连接器分流四卡＋编辑连接

**Files:** Modify `CapabilityCreateChooser.tsx` 连接器段、Create `ConnectorEditModal.tsx`（编辑连接：传输/命令/URL/键名声明；**resetHeaders 开关开启才提交认证声明**，防脱敏值回写，照 AC ToolConnectionModal:131-134）。

**Interfaces:** 四卡＝OpenAPI 导入（disabled，reason「内核当前仅支持 MCP stdio/http，适配完成后开放」）/注册 MCP/从魔搭导入/从 SkillHub 导入（disabled，reason「上游目录已就绪，缺连接配置字段，暂不可用」）。编辑连接只改声明面，密钥值零收集。

- [ ] 实现 → console-check → 走查四卡与编辑。Commit `feat(console): 连接器分流四卡与编辑连接`

---

## 9 验收与门禁

- [ ] `make guardrails`＋`make cloud-test`＋`make console-check`＋`make client-check`（内核零改动，client-check 防误伤）全绿；红先归因。
- [ ] 浏览器走查清单（1440/1024 × 深/浅）：三 Tab 筛选/URL/卡片四段/2x2 新建；插件 zip＋目录两阶段；技能空白→编辑→发布、zip/单 md 导入、同步→草稿→一键发布；连接器双模式注册/魔搭导入/禁用卡；分类侧栏与维护页；编辑信息；下架确认。
- [ ] 真实上游联调证据（Task 5 curl 清单＋弹窗截图）落 `docs/reports/verify-capability-market-agentcore-port-2026-12.md（历史件，已清理）`。
- [ ]  design 回写核对：§1 锚点全部已落正文；glossary 无新禁用词命中。
- [ ] Commit `docs: 能力市场整改验收报告与设计回写核对`

## 10 排除项与另期清单

- OpenAPI 可点击导入、健康/探活/调试/算子管理面（uwork 无端点/内核未适配）。
- 最热排序与安装量（无安装上报闭环）；插件/技能「需授权」标签（manifest 无 credentialKeys 面）。
- AC 云端凭证保管（AES-GCM）、env 值收集、同步即发布、覆盖线上版本、plugin.json/Agent Plugins schema、Base64/远程图标——**均不搬**（uwork 铁律）。
- 「未分类」侧栏入口（AC 现状仅哨兵，不凭空补造）。