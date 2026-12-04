# 能力市场与第三方导入整改 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: 使用 superpowers:executing-plans 在主会话逐任务执行；本仓库用户已明确实施不使用子代理。步骤使用 checkbox（`- [ ]`）语法跟踪。未获用户显式授权不得 commit、push、merge 或创建 worktree。

**Goal:** 按已确认的设计文档完成管理端深海蓝视觉整改、运营概览/模型渠道/能力市场三页标杆、能力包统一契约、SkillHub/魔搭技能同步、MCP 连接器导入的管理端与服务端支撑；客户端技能/插件/连接器接线不在本计划范围。

**Architecture:** 服务端以 `capability.json` 为唯一能力包清单，新增能力级来源字段与幂等请求表，所有第三方来源经服务端代理并复用现有扫描/签名/草稿链路；控制台继续使用 Ant Design 6 的 ConfigProvider、Card、Tabs、Form、Drawer、Table、Steps 与 Upload。客户端安装、连接器钥匙串授权与内核注入全部移交后续独立计划，本计划不修改 `uwork-client/**`。

**Tech Stack:** Java 25、Spring Boot 4.1.2、JDBC、Flyway、MySQL 8、JUnit 5、MockMvc；React 19、TypeScript 7、Ant Design 6.7.1、TanStack Query 5、Vitest 4。

**Spec:**
- [console-ui.md](../design/console-ui.md) §3、§5.6、§6、§7.1、§7.3.1、§7.4、§11、§12
- [platform.md](../specs/platform.md) US-PLT-02
- [software-design.md](../design/software-design/README.md) §2.6.1、§2.7.1、§3.3.1、§3.10、§3.17、§3.18、§4.6

## Global Constraints

- 当前正在进行的客户端聊天窗口重设计 worktree 为 `/Users/flonchou/Code/GitCode/uwork-chat-redesign-2026-11`，分支 `feat/chat-window-redesign-2026-11`，进度真源为 `/Users/flonchou/Code/GitCode/uwork-chat-redesign-2026-11-ledger/ledger.md`；本计划不得修改该 worktree。
- 聊天 worktree 已占用 `V10__chat_round_contract.sql` 与 `V11__billing_stopped_reason.sql`。服务端实施前必须先将这两项迁移合入 main，或从包含它们的提交创建本计划 worktree；禁止在仅有 V9 的基线上直接创建 V12。
- 本计划目标迁移号为 `V12__capability_external_source.sql`。若实施前迁移号变化，顺延但不得修改已应用迁移。
- 旧 `uwork-capability-market-2026-11` worktree 停留在已合入 main 的 `cd3f698`，不得复用。
- 能力包根清单唯一为 `capability.json`；不再接受 `manifest.json` 作为第二清单。插件组件清单固定为 `plugin.json`。
- 第三方搜索、预览、下载、同步/导入全部经服务端代理；前端不直连外部域名，平台不执行上游安装命令。
- 平台运营端不收集、不存储、不回显连接器密钥；只生成 `key_ref`。本计划不实现客户端授权，连接器导入成功仅表示草稿与 key_ref 已生成，不得宣称客户端可用。
- 客户端技能/插件/连接器的安装、授权、钥匙串桥、内核注入与运行验收全部另立计划；本计划禁止修改 `uwork-client/**`。
- OpenAPI 连接器在内核适配完成前不开放可点击入口。
- 文档与代码注释一律中文；新术语先登记 `docs/design/glossary.md`。
- 表、字段、接口、错误码先回写 `software-design.md` 再实现；已应用 Flyway 迁移不修改。
- 控制台视觉只走 Ant Design 6 token/组件 API；不新增 CSS 文件，不在 feature 页写色值字面量和静态硬编码内联样式。
- Java scoped 命令带 `-am`，IT 同时带 `-Dtest`、`-Dgroups=it`、`-Dsurefire.exclude.it=`、`-Dsurefire.failIfNoSpecifiedTests=false`，清 surefire 报告后以 XML 用例数为证据。
- 未经授权不得运行 `make cloud-db-reset`、手动清库、数据库重建、真实外部同步、真实 SMTP/上传或提交/推送/合并。

---

## 0. 执行前置门与隔离策略

### 0.1 并行 worktree 影响裁定

| 项目 | 当前事实 | 本计划处置 |
|---|---|---|
| main | `a2ae1e4`，含最新设计文档与模型图标整改 | 作为本计划最终基线 |
| 聊天重设计 worktree | `feat/chat-window-redesign-2026-11`，98 个未提交文件，占用 V10/V11 | 只读参照，不修改、不复用 |
| 旧能力市场 worktree | `feat/console-capability-market-2026-11`，`cd3f698` 已合入 main | 废弃，不复用 |
| 共享文件 | `software-design.md`、`main/index.ts`、preload/index.ts`、`renderer/src/api.ts` 被聊天 worktree 修改 | 聊天分支先合入，本计划从合入后的 main 建树 |
| 本计划范围 | 仅 `uwork-console` 与 `uwork-server` | 不修改 `uwork-client/**` |

### 0.2 Worktree 创建命令（实施时执行，本计划阶段不执行）

```bash
git worktree list --porcelain
git log --oneline --all -- uwork-server/src/main/resources/db/migration/V10__chat_round_contract.sql uwork-server/src/main/resources/db/migration/V11__billing_stopped_reason.sql
# 确认 main 已包含 V10/V11 后：
git check-ignore -v .worktrees .worktrees/capability-redesign-2026-11
git worktree add .worktrees/capability-redesign-2026-11 -b feat/capability-redesign-2026-11
```

若 `.worktrees` 未被忽略，停止并请求用户确认忽略策略；不得把 worktree 内容提交进仓库。

### 0.3 当前可执行子集（2026-11-30）

> **已过期，以无人值守指令为准**：剩余范围＝T0、T1～T6、T10、T11（T7～T9 已合入只复核）。

- **立即可执行**：T7 → T8 → T9，仅修改 `uwork-console/**`，从 main `a2ae1e4` 建隔离 worktree。
- **暂缓**：T0～T6、T10、T11，等待聊天重设计 V10/V11 合入 main，并具备服务端新契约后再实施。
- **隔离结论**：聊天重设计 worktree 当前未修改 `uwork-console/**`；T7～T9 也不修改 `software-design.md`、`uwork-client/**` 或 Flyway 迁移，因此与并行会话无文件重叠。
- **禁止**：复用旧 `uwork-capability-market-2026-11` worktree；在 main 工作树直接实施；修改聊天重设计 worktree；提前创建 V12。

### 0.4 实施前审核（ZCode 无人值守，2026-12-01）

基线：worktree `feat/capability-redesign-2026-11` 基于 main `aa0a651`（聊天整改轮已合入，晚于指令基线 6ca0e8e；§1 要求核实项全部通过，可继续）。

**已核实成立**：
- `V10__chat_round_contract.sql`、`V11__billing_stopped_reason.sql` 已在 main；`uwork_cloud_it.flyway_schema_history` 已应用 11 个迁移，`V12` 空闲（测试库经 MCP MySQL 实测可达）。
- `1bcb76d` 为 main 祖先；T7～T9 交付物均已在 main：`deepSeaGraphite #1F4FA6`（presets/tokens/contrast.test）、`CapabilityIcon.tsx`、`DetailDrawer` width 支持 `'100%'`、Overview/Model 页已重构。
- 计划引用的全部服务端/控制台文件存在；`SessionResolver.resolve(String)`→`SessionPrincipal`、`ItBase`（JdbcTemplate/MockMvc）、Hutool 5.8.38、`make terms` 目标、控制台 typecheck/test/build 脚本均在。
- 客户端参照 `uwork_kernel/installer_links.py` 存在（只读）。
- §0.2 的 `.worktrees` 路径已按指令弃用，改用同级目录 `/Users/flonchou/Code/GitCode/uwork-capability-redesign-2026-11`。
- 本文件在主工作树为 untracked，已复制进 worktree（本节即计划副本）。

**事实偏差（非阻断，就地适配）**：
1. Task 5 接口 `CapabilityAdminService.uploadBytes(capabilityId, version, byte[])` 当前不存在，现有 `uploadVersion(String, String, MultipartFile)`（`CapabilityAdminService.java:107`）。处置：从 `uploadVersion` 抽出字节核心方法 `uploadBytes`，`uploadVersion` 委托之，审计/扫描/签名/落盘链路不变。
2. 迁移号引用实际形态：`software-design.md:334` 为完整文件名 `V10__capability_external_source.sql`；`console-ui.md:500` 为「目标迁移 V10」。T0 两处均改 V12。
3. `business_capability` 建表位于 `V1__init_schema.sql:611`（非 V5）；`display_name VARCHAR(128)`，与 T1 迁移脚本无冲突。
4. `ArtifactScanner.ScanResult` 当前字段名 `manifestJson`，T2 更名 `capabilityJson` 并按计划扩展校验。
5. 控制台 `capability/__tests__/` 现有 5 文件（含 Task 10 所列 CapabilityMarketPage/CapabilityPanel 测试），Task 10 在其上修改并新增 ExternalMarketModal 测试。

**T0 执行结果（2026-12-01）**：两处迁移号已改 V12；`make terms` 退出码 0；`doc-links.py` 退出码 1，全部为既有 `docs/reports/` 附件断链（audit-client-ui、verify-client-console-systematic-remediation 等），本次设计文档零新增断链，符合允许口径；未创建 V12 SQL。

**T1 执行结果（2026-12-01）**：TDD 先写 CapabilitySchemaIT 跑红（2 失败：来源列/唯一键缺失；其间修正测试内 `'0'.repeat(64)` 误入 SQL 字面量笔误为 REPEAT('0',64)），后落 V12 迁移＋DO/Repository 跑绿。绿门 CapabilitySchemaIT(2)+CapabilityAdminIT(7)+CapabilityMarketIT(5)=14 用例 0 失败，surefire XML 为证。CapabilityDO 增六来源字段（record 扩展），唯一外部构造点 CapabilityAdminService.create 改传 manual＋空来源。

**T2 执行结果（2026-12-01）**：ArtifactScanner 重写为 capability.json 唯一根清单＋类型入口文件＋plugin.json 组件清单校验（capability_id/version/display_name/icon_key 白名单/source 对象）；CapabilityIconRegistry 初始白名单 skillhub/modelscope；Admin/Market 控制器响应改 capability_json＋source_*（DB 列 manifest 保留）；ApiError 增 §3.17 九个新码。绿门＝ArtifactScannerTest（单测，含插件组件声明红验）＋CapabilityAdminIT(7)＋CapabilityMarketIT(5)；控制台 typecheck 0 错、vitest 全量 286 用例仅 CapabilityVersionFlows 一处旧文案断言预期红，已同步 capability.json 后 7/7 过。journeyA 中插入的市场详情断言曾误置于发布前（draft 404），已移至发布后市场断言——非阻断处置。

**T3 执行结果（2026-12-01）**：CanonicalJson（Jackson3 propertyNames 口径＋Hutool sha256）＋CapabilityImportIdempotencyService（三重载：4 参 Object 映射重放／带 resultType／带 statusOf 声明 partial）落地。计划骨架偏差两处已在计划副本留痕：测试构造器补 mapper 三参；计划单测的裸 mock 无法表达主键冲突语义，改用 Mockito doAnswer 内存仓库夹具（insert 冲突/complete 就地更新）。绿门＝CapabilityImportIdempotencyServiceTest 4 用例（重放/冲突/处理中 409/failed 落库/调用方声明 partial）。

**T4 执行结果（2026-12-01）**：CapabilitySourceProperties（base URL 部署注入＋响应上限默认 100MB）＋SourceHttpClient（连接/读取超时分级 5s/30s、分块有界读取、错误脱敏）＋SkillHubGateway（固定每页 20、page 从 1 起、slug 白名单）＋ModelScopeSkillGateway（search/page_size/page_number、owner 含 @ 合法）＋SkillMarketGateway 门面（source 白名单分发）落地；application.yml 增 uwork.capability.sources 三端点配置。上游响应契约以网关注释登记（部署侧固定）。绿门＝SkillMarketGatewayTest 6 用例（本地 HttpServer 夹具，不调真实外部服务）：分页参数、@ owner、非 2xx/缺数组/超限/坏 JSON 脱敏映射、未知 source 与路径穿越拒绝。语义裁定留痕：上游成功但列表结构缺数组→UNAVAILABLE，空数组→合法空结果。

**T5 执行结果（2026-12-01）**：CapabilityPackageBuilder（skill/connector 两变体，capability_id 缺省 ShortId 生成）＋CapabilitySyncService（搜索 exists 标注、预览代理、批量同步：Idempotency-Key 必填、单批 ≤20、逐项独立事务、来源唯一 findCapabilityBySource 前置＋名称唯一键 DuplicateKeyException 兜底→CAPABILITY_EXTERNAL_DUPLICATE、无版本回退 1.0.0＋warning、非法版本拒绝）＋CapabilityExternalSkillController（search/preview/sync；操作者取 SessionResolver）落地；CapabilityAdminService.uploadBytes 从 uploadVersion 抽出（审核节预裁定项 1 兑现）。DTO 组件统一 snake_case 与 API 字段名一致；重放断言改语义树比较（Jackson 重放反序列化不保键序，capability_id 相同证明未重执行）。绿门＝CapabilitySkillSyncIT 7 用例（本地假上游 @DynamicPropertySource）＋SkillMarketGatewayTest 6。

**T6 执行结果（2026-12-01）**：ModelScopeMcpGateway（publisher 白名单、config 缺失＝hosted-only 禁选 CAPABILITY_EXTERNAL_ITEM_UNSUPPORTED）＋McpImportService（魔搭批量导入仅 stdio＋EnvSchema 键白名单子集校验；手动 stdio/http 两分支；key_ref＝uwork:connector:{capability_id}:{KEY}；connector.json 只写 mcp_type/command/args/url/env_key_refs/headers_key_refs；审计只含键名与 key_ref）＋CapabilityExternalConnectorController（4 端点，操作者取 SessionResolver）落地。两处语义裁定留痕：①MCP 来源 external_id 统一 mcp/ 前缀，与技能 owner/name 命名空间隔离避免 (source_type,external_id) 跨类型撞键；②手动注册 capability.json 不写 source 节（扫描要求 source.type/external_id 非空；来源归属只落 DB 行 source_type='mcp'，external_id NULL）。名称重名验证改用两次手动注册（publisher 恒为 mcp，跨 publisher 同名合法属 uq_capability_name 设计语义）。connector.json 内容断言取自落盘 zip（DB manifest 列只存 capability.json）。绿门＝CapabilityConnectorImportIT 7 用例（本地假上游）。

**T7～T9 复核结果（2026-12-01，只复核不重做）**：1bcb76d 已交付且复核通过——运行 contrast.test.ts、CapabilityIcon.test.tsx、DetailDrawer.test.tsx、OverviewPage.test.tsx、ModelPages.test.tsx 共 5 文件 96 用例全绿；deepSeaGraphite #1F4FA6、CapabilityIcon/registry、DetailDrawer '100%'、概览四指标与健康带、渠道品牌卡均在 main。无真实缺口，未改动任何代码。

**T10 执行结果（2026-12-01）**：RequestOptions 增 headers（Idempotency-Key）；catalog.ts 增外部来源全套类型与 7 个 API 函数；Tab 三类带图标；CapabilityCard 用 CapabilityIcon（icon_key→注册表→类型回退）＋标题点击进同一 Drawer；CapabilityCreateChooser 按 kind 分流（技能＝SkillHub/魔搭目录、连接器＝魔搭 MCP/手动 MCP/OpenAPI 禁用态带原因）；ExternalMarketModal 单层 Modal＋Checkbox 多选＋Pagination＋Collapse 行内预览＋逐项结果（sync/import/manual-mcp 三模式；手动表单零凭证值）；DetailDrawer 增来源 Tag（来源中文名/external_id/许可/上游版本）。样式守卫 A1 曾红（fontSize: 12 裸数字）→ 改 token.fontSizeSM 修到机制层。绿门＝console typecheck 0 错＋capability __tests__ 28 用例（多选/禁选原因/行内预览/逐项结果/Idempotency-Key 头/OpenAPI 禁用/图标回退/标题进 Drawer）＋styleGuard 过。

**计划头部说明**：「REQUIRED SUB-SKILL executing-plans」与「未获授权不得 commit/worktree」被无人值守指令 §2.5 的显式预授权取代；其余约束全部有效。

---

## 1. 文件结构与职责

### 1.1 服务端新增

- `uwork-server/src/main/resources/db/migration/V12__capability_external_source.sql`：能力来源字段、唯一键、幂等请求表。
- `uwork-server/src/main/java/com/uwork/server/catalog/model/CapabilityImportRequestDO.java`：幂等请求行。
- `uwork-server/src/main/java/com/uwork/server/catalog/dao/CapabilityImportRequestRepository.java`：幂等请求读写。
- `uwork-server/src/main/java/com/uwork/server/catalog/service/CapabilityImportIdempotencyService.java`：规范化请求哈希、重放/冲突/处理中判定。
- `uwork-server/src/main/java/com/uwork/server/catalog/service/CanonicalJson.java`：对象键排序、数组保序、UTF-8 无空白序列化。
- `uwork-server/src/main/java/com/uwork/server/catalog/service/CapabilityIconRegistry.java`：本地 `icon_key` 白名单。
- `uwork-server/src/main/java/com/uwork/server/catalog/service/SkillMarketGateway.java`：外部技能来源接口。
- `uwork-server/src/main/java/com/uwork/server/catalog/service/SkillHubGateway.java`：SkillHub 搜索/预览/下载。
- `uwork-server/src/main/java/com/uwork/server/catalog/service/ModelScopeSkillGateway.java`：魔搭技能搜索/预览/下载。
- `uwork-server/src/main/java/com/uwork/server/catalog/service/ModelScopeMcpGateway.java`：魔搭 MCP 搜索/预览/权威配置回读。
- `uwork-server/src/main/java/com/uwork/server/catalog/service/CapabilitySyncService.java`：技能同步与包转换。
- `uwork-server/src/main/java/com/uwork/server/catalog/service/CapabilityPackageBuilder.java`：生成 `capability.json + SKILL.md/connector.json` zip。
- `uwork-server/src/main/java/com/uwork/server/catalog/service/McpImportService.java`：MCP 连接器导入与 key_ref 生成。
- `uwork-server/src/main/java/com/uwork/server/catalog/controller/CapabilityExternalSkillController.java`：技能外部目录端点。
- `uwork-server/src/main/java/com/uwork/server/catalog/controller/CapabilityExternalConnectorController.java`：连接器外部导入端点。
- `uwork-server/src/main/java/com/uwork/server/catalog/dto/CapabilityExternalDtos.java`：外部目录与导入 DTO。

### 1.2 服务端修改

- `ArtifactScanner.java`：改校验 `capability.json`、入口文件和 `plugin.json`。
- `CapabilityDO.java`：增加能力级来源字段。
- `CapabilityRepository.java`：来源字段读写。
- `CapabilityAdminService.java`：包字段读取、来源写入、内部上传入口。
- `CapabilityAdminController.java`：响应 `capability_json/source_*`。
- `CapabilityMarketController.java`：消费面返回 `capability_json/source_*`。
- `ApiError.java`：新增外部来源、幂等、图标键错误码。
- `ArtifactScannerTest.java`、`CapabilityAdminIT.java`、`CapabilityMarketIT.java`：包契约与来源/幂等验收。

### 1.3 控制台新增

- `uwork-console/src/components/CapabilityIcon.tsx`：能力图标与默认回退。
- `uwork-console/src/components/capabilityIconRegistry.tsx`：本地品牌图标注册表。
- `uwork-console/src/domains/platform/capability/CapabilityCreateChooser.tsx`：新建方式分流。
- `uwork-console/src/domains/platform/capability/ExternalMarketModal.tsx`：第三方目录、多选、行内预览、逐项结果。

### 1.4 控制台修改

- `theme/presets.ts`、`theme/tokens.ts`、`theme/__tests__/contrast.test.ts`：深海蓝与深色链接。
- `components/DetailDrawer.tsx`：支持 `size="100%"`。
- `domains/platform/overview/OverviewPage.tsx`：健康摘要、四核心指标、待办/快捷、可收起明细。
- `domains/platform/model/ChannelsPage.tsx`：品牌图标与卡片任务分层。
- `api/catalog.ts`：`capability_json/source_*` 与外部目录 API。
- `domains/platform/capability/CapabilityMarketPage.tsx`、`CapabilityPanel.tsx`、`CapabilityCards.tsx`、`CapabilityCreateModal.tsx`、`CapabilityDetailDrawer.tsx`、`../catalog/VersionUploadWizard.tsx`：图标、新建方式、第三方入口、详情来源与上传文案。

### 1.5 客户端范围

本计划不新增或修改 `uwork-client/**`。以下内容移交后续独立计划：
- 技能/插件/连接器安装接线与端侧市场展示；
- 连接器 safeStorage 凭证仓库、授权 IPC 与内核内存注入；
- 客户端真实安装、授权、撤销、切账号与缺授权验收。

---

## 2. 批次与依赖

| 批次 | 任务 | 依赖 | 交付 |
|---|---|---|---|
| A | T0～T2 | 聊天 V10/V11 已合入 | worktree、V12、领域模型、统一能力包契约 |
| B | T3～T6 | T1、T2 | 幂等、SkillHub/魔搭技能同步、MCP 连接器导入 |
| C | T7～T10 | T2 | 深海蓝主题、三页标杆、能力市场 UI |
| D | T11 | 全部管理端/服务端任务 | 管理端包契约、第三方同步/导入、浏览器验收与报告 |

---

### Task 0: 执行前置门、worktree 与设计迁移号修正

**Files:**
- Modify: `docs/design/software-design.md`
- Modify: `docs/design/console-ui.md`
- Create: `docs/plans/capability-market-redesign-2026-11.md`（本文件）

**Interfaces:**
- Consumes: main 已包含聊天 V10/V11。
- Produces: 隔离 worktree、V12 目标迁移号、可执行基线。

- [x] **Step 1: 确认聊天迁移已合入**

Run: `git log --oneline --all -- uwork-server/src/main/resources/db/migration/V10__chat_round_contract.sql uwork-server/src/main/resources/db/migration/V11__billing_stopped_reason.sql`
Expected: main 历史中存在两项迁移；否则停止，不创建 V12。

- [x] **Step 2: 创建隔离 worktree**

Run: `git check-ignore -v .worktrees && git worktree add .worktrees/capability-redesign-2026-11 -b feat/capability-redesign-2026-11`
Expected: 新 worktree 路径存在，分支为 `feat/capability-redesign-2026-11`。

- [x] **Step 3: 修正设计迁移号**

将 `software-design.md` §2.7.1 与 `console-ui.md` §12 中 `V10__capability_external_source.sql` 改为 `V12__capability_external_source.sql`，保留“若实施前迁移号变化顺延”说明。

- [x] **Step 4: 文档门**

Run: `make terms && python3 scripts/guardrails/doc-links.py`
Expected: terms 通过；doc-links 仅允许既有 `docs/reports/` 附件断链，本次三份设计文档零断链。

---

### Task 1: V12 迁移、能力来源模型与幂等请求表

**Files:**
- Create: `uwork-server/src/main/resources/db/migration/V12__capability_external_source.sql`
- Modify: `uwork-server/src/main/java/com/uwork/server/catalog/model/CapabilityDO.java`
- Create: `uwork-server/src/main/java/com/uwork/server/catalog/model/CapabilityImportRequestDO.java`
- Create: `uwork-server/src/main/java/com/uwork/server/catalog/dao/CapabilityImportRequestRepository.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/catalog/dao/CapabilityRepository.java`
- Create: `uwork-server/src/test/java/com/uwork/server/it/CapabilitySchemaIT.java`

**Interfaces:**
- Produces: `CapabilityDO` 新增 `sourceType/sourceExternalId/sourceUrl/sourceLicense/upstreamVersion/lastSyncedAt`。
- Produces: `CapabilityImportRequestRepository.find(actor,key)`、`insertProcessing(...)`、`complete(...)`。

- [x] **Step 1: 写迁移**

```sql
ALTER TABLE business_capability
  ADD COLUMN source_type VARCHAR(16) NOT NULL DEFAULT 'manual'
    CHECK (source_type IN ('manual','skillhub','modelscope','mcp','openapi')),
  ADD COLUMN source_external_id VARCHAR(255) NULL,
  ADD COLUMN source_url VARCHAR(1024) NULL,
  ADD COLUMN source_license VARCHAR(128) NULL,
  ADD COLUMN upstream_version VARCHAR(64) NULL,
  ADD COLUMN last_synced_at TIMESTAMP(6) NULL,
  ADD UNIQUE KEY uq_capability_source (source_type, source_external_id),
  ADD UNIQUE KEY uq_capability_name (kind, publisher, display_name);

CREATE TABLE business_capability_import_request (
  actor_account_id VARCHAR(12) NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL,
  source_type VARCHAR(16) NOT NULL,
  request_hash CHAR(64) NOT NULL,
  status VARCHAR(16) NOT NULL CHECK (status IN ('processing','succeeded','partial','failed')),
  result_json JSON NOT NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  completed_at TIMESTAMP(6) NULL,
  PRIMARY KEY (actor_account_id, idempotency_key),
  INDEX ix_capability_import_actor (actor_account_id, created_at)
) ENGINE=InnoDB;
```

- [x] **Step 2: 写失败测试**

```java
@Test
void sourceColumnsAndIdempotencyTableExist() {
    assertThat(jdbc.queryForObject(
        "SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE()"
            + " AND table_name='business_capability' AND column_name='source_external_id'",
        Integer.class)).isEqualTo(1);
    assertThat(jdbc.queryForObject(
        "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()"
            + " AND table_name='business_capability_import_request'",
        Integer.class)).isEqualTo(1);
}
```

- [x] **Step 3: 跑红**

Run: `cd uwork-server && mvn -q -Dtest=CapabilitySchemaIT -Dgroups=it -Dsurefire.exclude.it= -Dsurefire.failIfNoSpecifiedTests=false test`
Expected: FAIL，列/表不存在。

- [x] **Step 4: 实现模型与仓库**

`CapabilityDO` 增加六个来源字段；`CapabilityRepository.insertCapability/findCapability/listCapabilities` 全部显式列名映射，禁止 `SELECT *`。手工创建写 `source_type='manual'`，其余来源字段为空。

- [x] **Step 5: 跑绿与迁移镜像**

Run: `cd uwork-server && mvn -q -Dtest=CapabilitySchemaIT,CapabilityAdminIT,CapabilityMarketIT -Dgroups=it -Dsurefire.exclude.it= -Dsurefire.failIfNoSpecifiedTests=false test`
Expected: PASS；清 surefire 后 XML 用例数大于 0。

---

### Task 2: 统一 `capability.json` 扫描与 API 响应

**Files:**
- Modify: `uwork-server/src/main/java/com/uwork/server/catalog/service/ArtifactScanner.java`
- Create: `uwork-server/src/main/java/com/uwork/server/catalog/service/CapabilityIconRegistry.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/catalog/service/CapabilityAdminService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/catalog/controller/CapabilityAdminController.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/catalog/controller/CapabilityMarketController.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/common/ApiError.java`
- Modify: `uwork-server/src/test/java/com/uwork/server/catalog/service/ArtifactScannerTest.java`
- Modify: `uwork-server/src/test/java/com/uwork/server/it/CapabilityAdminIT.java`
- Modify: `uwork-server/src/test/java/com/uwork/server/it/CapabilityMarketIT.java`
- Modify: `uwork-console/src/api/catalog.ts`
- Modify: `uwork-console/src/domains/platform/catalog/VersionUploadWizard.tsx`

**Interfaces:**
- Produces: `ArtifactScanner.ScanResult(String capabilityJson, long entryCount, long uncompressedBytes)`。
- Produces: API 版本字段 `capability_json`，能力字段 `source_type/source_external_id/source_url/source_license/upstream_version/last_synced_at`。

- [x] **Step 1: 写失败扫描测试**

```java
@Test
void requiresCapabilityJsonAndTypeEntryFile() throws Exception {
    byte[] missing = zipOf(Map.of("SKILL.md", "# demo"));
    assertThatThrownBy(() -> scanner.scan(missing, "skill"))
        .hasMessageContaining("capability.json");

    byte[] noEntry = zipOf(Map.of("capability.json",
        "{\"capability_id\":\"skaaaaaaaaaa\",\"kind\":\"skill\",\"version\":\"1.0.0\",\"display_name\":\"demo\"}"));
    assertThatThrownBy(() -> scanner.scan(noEntry, "skill"))
        .hasMessageContaining("SKILL.md");
}
```

- [x] **Step 2: 跑红**

Run: `cd uwork-server && mvn -q -Dtest=ArtifactScannerTest test`
Expected: FAIL，当前仍读取 `manifest.json`。

- [x] **Step 3: 实现扫描契约**

`ArtifactScanner` 只读取根 `capability.json`，校验：
- `capability_id` 匹配 `^[a-z2-7]{12}$`；
- `kind` 为 `skill/connector/plugin`；
- `version` 为 SemVer；
- `display_name` 长度 1–100；
- 可选 `icon_key` 命中 `CapabilityIconRegistry`；
- 可选 `source` 为对象且 `type/external_id` 非空；
- skill 必须含 `SKILL.md`，connector 必须含 `connector.json`，plugin 必须含 `plugin.json`；
- plugin 的 `plugin.json` 必须含 `skills[]/connectors[]`，元素校验 `capability_id/version/path/compat_range`，与客户端 `installer_links.py` 同口径。

- [x] **Step 4: 改 API 字段**

`CapabilityAdminController.versionView` 将 `manifest` 改为 `capability_json`；`capabilityView` 增加 `source_*`。`CapabilityMarketController.detailView/versionSummary` 同步返回 `source_*` 与 `capability_json`。数据库列 `manifest` 保留，存规范化后的 `capability.json`。

- [x] **Step 5: 更新控制台类型与文案**

`CapabilityVersion.manifest` 改为 `capability_json`，增加 `icon_key/source`；`Capability` 增加 `source_*`；`capabilityErrorText` 的缺清单文案改为 `capability.json`；上传 label 改为“根目录须含 capability.json 与类型入口文件”。

- [x] **Step 6: 跑绿**

Run: `cd uwork-server && mvn -q -Dtest=ArtifactScannerTest,CapabilityAdminIT,CapabilityMarketIT -Dgroups=it -Dsurefire.exclude.it= -Dsurefire.failIfNoSpecifiedTests=false test`
Expected: PASS；控制台 `pnpm typecheck && pnpm test` PASS。

---

### Task 3: 规范化幂等请求服务

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/catalog/service/CanonicalJson.java`
- Create: `uwork-server/src/main/java/com/uwork/server/catalog/service/CapabilityImportIdempotencyService.java`
- Create: `uwork-server/src/test/java/com/uwork/server/catalog/service/CapabilityImportIdempotencyServiceTest.java`

**Interfaces:**
- Produces: `String CanonicalJson.sha256(Object request)`。
- Produces: `<T> T execute(String actorAccountId, String idempotencyKey, String sourceType, Object request, Supplier<T> work)`。

- [x] **Step 1: 写失败测试**

```java
@Test
void sameKeySameHashReplaysAndDifferentHashConflicts() {
    var service = new CapabilityImportIdempotencyService(repo, new CanonicalJson(mapper));
    var request = Map.of("items", List.of(Map.of("slug", "a")));
    String first = service.execute("op1", "k1", "skillhub", request, () -> "ok");
    String replay = service.execute("op1", "k1", "skillhub", request, () -> "fail");
    assertThat(first).isEqualTo("ok");
    assertThat(replay).isEqualTo("ok");
    assertThatThrownBy(() -> service.execute("op1", "k1", "skillhub",
        Map.of("items", List.of(Map.of("slug", "b"))), () -> "fail"))
        .isInstanceOfSatisfying(ApiException.class,
            error -> assertThat(error.code()).isEqualTo("CAPABILITY_IDEMPOTENCY_CONFLICT"));
}
```

- [x] **Step 2: 跑红**

Run: `cd uwork-server && mvn -q -Dtest=CapabilityImportIdempotencyServiceTest test`
Expected: FAIL，类不存在。

- [x] **Step 3: 实现规范化哈希**

```java
import cn.hutool.crypto.digest.DigestUtil;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.StringJoiner;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.JsonNodeFactory;

public final class CanonicalJson {
    private final ObjectMapper mapper;

    public CanonicalJson(ObjectMapper mapper) {
        this.mapper = mapper;
    }

    public String sha256(Object value) {
        JsonNode node = mapper.valueToTree(value);
        return DigestUtil.sha256Hex(writeCanonical(node).getBytes(StandardCharsets.UTF_8));
    }

    private String writeCanonical(JsonNode node) {
        if (node.isObject()) {
            List<String> names = new ArrayList<>();
            node.fieldNames().forEachRemaining(names::add);
            Collections.sort(names);
            StringJoiner joiner = new StringJoiner(",", "{", "}");
            for (String name : names) {
                joiner.add(JsonNodeFactory.instance.stringNode(name).toString()
                    + ":" + writeCanonical(node.get(name)));
            }
            return joiner.toString();
        }
        if (node.isArray()) {
            StringJoiner joiner = new StringJoiner(",", "[", "]");
            node.forEach(item -> joiner.add(writeCanonical(item)));
            return joiner.toString();
        }
        return node.toString();
    }
}
```

- [x] **Step 4: 实现幂等状态机**

`execute` 先计算 hash并尝试插入 `processing`；唯一键冲突时读取既有行：hash 不同返回 409，`processing` 返回 409，否则反序列化 `result_json` 返回。`work` 完成后按结果写 `succeeded/partial/failed` 与 `completed_at`。

- [x] **Step 5: 跑绿**

Run: `cd uwork-server && mvn -q -Dtest=CapabilityImportIdempotencyServiceTest test`
Expected: PASS。

---

### Task 4: SkillHub 与魔搭技能网关

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/catalog/service/SkillMarketGateway.java`
- Create: `uwork-server/src/main/java/com/uwork/server/catalog/service/SkillHubGateway.java`
- Create: `uwork-server/src/main/java/com/uwork/server/catalog/service/ModelScopeSkillGateway.java`
- Create: `uwork-server/src/main/java/com/uwork/server/catalog/service/CapabilitySourceProperties.java`
- Modify: `uwork-server/src/main/resources/application.yml`
- Create: `uwork-server/src/main/java/com/uwork/server/catalog/dto/CapabilityExternalDtos.java`
- Create: `uwork-server/src/test/java/com/uwork/server/catalog/service/SkillMarketGatewayTest.java`

**Interfaces:**
- Produces: `SearchResult search(String source, String keyword, int page)`。
- Produces: `SkillPreview preview(String source, String externalId)`。
- Produces: `SkillPackage download(String source, String externalId)`。

- [x] **Step 1: 写本地 HTTP 夹具测试**

使用 JDK `com.sun.net.httpserver.HttpServer` 在本机随机端口模拟上游，覆盖：
- SkillHub 固定每页 20 条，`page` 从 1 起始；
- 魔搭 `search/page_size/page_number` 参数生效；
- 魔搭 owner 含 `@` 时合法；
- 非 2xx、空列表、响应超限、非法 JSON 均返回脱敏错误；
- 前端请求不得包含任意 base URL。

- [x] **Step 2: 跑红**

Run: `cd uwork-server && mvn -q -Dtest=SkillMarketGatewayTest test`
Expected: FAIL，网关类不存在。

- [x] **Step 3: 实现网关**

配置项仅部署注入：

```yaml
uwork:
  capability:
    sources:
      skillhub:
        base-url: ${UWORK_SKILLHUB_BASE_URL:https://api.skillhub.cn}
      modelscope:
        base-url: ${UWORK_MODELSCOPE_BASE_URL:https://modelscope.cn/openapi/v1}
        archive-base-url: ${UWORK_MODELSCOPE_ARCHIVE_BASE_URL:https://www.modelscope.cn}
```

所有 URL 由固定路径 + 白名单标识拼接；标识正则包含 `@`；响应体读取上限 100MB；连接/读取超时分级；不执行 `install_command`。

- [x] **Step 4: 跑绿**

Run: `cd uwork-server && mvn -q -Dtest=SkillMarketGatewayTest test`
Expected: PASS。

---

### Task 5: 技能同步服务与外部目录端点

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/catalog/service/CapabilityPackageBuilder.java`
- Create: `uwork-server/src/main/java/com/uwork/server/catalog/service/CapabilitySyncService.java`
- Create: `uwork-server/src/main/java/com/uwork/server/catalog/controller/CapabilityExternalSkillController.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/catalog/service/CapabilityAdminService.java`
- Create: `uwork-server/src/test/java/com/uwork/server/it/CapabilitySkillSyncIT.java`

**Interfaces:**
- `GET /api/v1/admin/capabilities/external/skills/search?source=&keyword=&page=`
- `GET /api/v1/admin/capabilities/external/skills/preview?source=&external_id=`
- `POST /api/v1/admin/capabilities/external/skills/sync`，Header `Idempotency-Key`，body `{source,items:[{external_id,display_name?}]}`。
- `CapabilityPackageBuilder.skill(String capabilityId, String version, String displayName, String iconKey, Map<String,Object> source, List<String> permissions, String skillMd): byte[]`。
- `CapabilityPackageBuilder.connector(String capabilityId, String version, String displayName, String iconKey, Map<String,Object> source, List<String> permissions, Map<String,Object> connectorManifest): byte[]`。
- `CapabilityAdminService.uploadBytes(String capabilityId, String version, byte[] archive): CapabilityVersionDO`。
- 控制器通过 `SessionResolver.resolve(authorization).accountId()` 取得幂等操作者，不信任请求体账号字段。

- [x] **Step 1: 写失败 IT**

覆盖：搜索返回 `icon_key` 而非远程图片；同步成功落 draft；来源/许可可见；同来源重复拒绝；同 key 重放返回首次结果；部分失败不中断；无版本回退 1.0.0；非法非空版本拒绝。

- [x] **Step 2: 跑红**

Run: `cd uwork-server && mvn -q -Dtest=CapabilitySkillSyncIT -Dgroups=it -Dsurefire.exclude.it= -Dsurefire.failIfNoSpecifiedTests=false test`
Expected: FAIL，端点 404。

- [x] **Step 3: 实现包转换**

```java
byte[] packageBytes = CapabilityPackageBuilder.skill(
        capabilityId, version, displayName, iconKey, source, skillMd);
```

`CapabilityPackageBuilder` 只生成 `capability.json + SKILL.md`，`capability.json` 含 `capability_id/kind/version/display_name/icon_key/source/permissions`。包字节交 `CapabilityAdminService.uploadBytes(capabilityId, version, packageBytes)`，复用 sha256、扫描、签名、draft 入库与审计。

- [x] **Step 4: 实现逐项事务与幂等**

每项独立 `TransactionTemplate`；`CapabilityImportIdempotencyService.execute(...)` 包住整批；来源重复/名称唯一冲突转 `CAPABILITY_EXTERNAL_DUPLICATE`；失败项写 `error`，成功项保留。

- [x] **Step 5: 跑绿**

Run: `cd uwork-server && mvn -q -Dtest=CapabilitySkillSyncIT -Dgroups=it -Dsurefire.exclude.it= -Dsurefire.failIfNoSpecifiedTests=false test`
Expected: PASS。

---

### Task 6: 魔搭 MCP 与手动 MCP 连接器导入

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/catalog/service/ModelScopeMcpGateway.java`
- Create: `uwork-server/src/main/java/com/uwork/server/catalog/service/McpImportService.java`
- Create: `uwork-server/src/main/java/com/uwork/server/catalog/controller/CapabilityExternalConnectorController.java`
- Create: `uwork-server/src/test/java/com/uwork/server/it/CapabilityConnectorImportIT.java`

**Interfaces:**
- `GET /api/v1/admin/capabilities/external/connectors/modelscope/search`
- `GET /api/v1/admin/capabilities/external/connectors/modelscope/preview?publisher=`
- `POST /api/v1/admin/capabilities/external/connectors/modelscope/import`
- `POST /api/v1/admin/capabilities/import/mcp`
- 请求只含 `publisher/display_name/transport/command/url/args/env_keys/header_keys/permissions`，不含凭证值。
- 控制器通过 `SessionResolver.resolve(authorization).accountId()` 取得幂等操作者。
- 本计划只验证草稿、来源与 key_ref 生成；客户端安装/授权/调用不在本计划验收范围。

- [x] **Step 1: 写失败 IT**

覆盖：仅 stdio 可导入；hosted-only 禁选；EnvSchema 键白名单；生成 key_ref 格式；包内无明文；重名拒绝；逐项结果；手工 MCP 的 stdio/http 两分支。

- [x] **Step 2: 跑红**

Run: `cd uwork-server && mvn -q -Dtest=CapabilityConnectorImportIT -Dgroups=it -Dsurefire.exclude.it= -Dsurefire.failIfNoSpecifiedTests=false test`
Expected: FAIL，端点 404。

- [x] **Step 3: 实现 key_ref 与包生成**

```java
String keyRef = "uwork:connector:" + capabilityId + ":" + credentialKey;
```

`credential_key` 正则 `^[A-Z][A-Z0-9_]{0,63}$`。`connector.json` 只写 `mcp_type/command/args/url/env_key_refs/headers_key_refs/permissions`；`capability.json` 写来源与图标；交统一上传流水线落 draft。

- [x] **Step 4: 实现服务端代理与安全边界**

魔搭 base URL 仅部署配置；publisher 白名单；Readme 仅返回原文由前端净化；平台不执行 command；导入请求、日志、审计不含 env 值。

- [x] **Step 5: 跑绿**

Run: `cd uwork-server && mvn -q -Dtest=CapabilityConnectorImportIT -Dgroups=it -Dsurefire.exclude.it= -Dsurefire.failIfNoSpecifiedTests=false test`
Expected: PASS。

---

### Task 7: 控制台深海蓝主题、深色链接与共享图标/抽屉

**Files:**
- Modify: `uwork-console/src/theme/presets.ts`
- Modify: `uwork-console/src/theme/tokens.ts`
- Modify: `uwork-console/src/theme/__tests__/contrast.test.ts`
- Modify: `uwork-console/src/components/DetailDrawer.tsx`
- Create: `uwork-console/src/components/CapabilityIcon.tsx`
- Create: `uwork-console/src/components/capabilityIconRegistry.tsx`
- Create: `uwork-console/src/components/__tests__/CapabilityIcon.test.tsx`
- Create: `uwork-console/src/components/__tests__/DetailDrawer.test.tsx`

**Interfaces:**
- Produces: `deepSeaGraphite` 预设，主色 `#1F4FA6`。
- Produces: `CapabilityIcon({iconKey,kind,size=40})`。
- Produces: `DetailDrawer width?: 480|560|640|720|'100%'`。

- [x] **Step 1: 写失败对比度测试**

```ts
it('深色普通链接使用暗色板 Text[8] 且达到 AA', () => {
  const palette = deriveDarkPalette(deepSeaGraphite);
  expect(buildDarkTokens(deepSeaGraphite).colorLink).toBe(palette[8]);
  expect(contrastRatio(palette[8]!, graphiteNeutral.dark.colorBgContainer)).toBeGreaterThanOrEqual(4.5);
});
```

- [x] **Step 2: 跑红**

Run: `cd uwork-console && pnpm exec vitest run src/theme/__tests__/contrast.test.ts`
Expected: FAIL，当前仍为 petrol 且深色链接未覆盖。

- [x] **Step 3: 实现主题**

`presets.ts` 默认导出改为 `deepSeaGraphite`，主色 `#1F4FA6`；`tokens.ts` 深色 seed 增加 `colorLink/colorPrimaryText=darkPalette[8]`，组件覆盖 `Menu`、`Tabs.itemSelectedColor`、`Segmented.itemSelectedColor`；chartPalette 首色改深海蓝。

- [x] **Step 4: 实现图标与抽屉**

`CapabilityIcon` 按 `iconKey` 查本地注册表，失败回退 `AppstoreOutlined/ThunderboltOutlined/ApiOutlined`；`DetailDrawer` 宽度联合类型增加 `'100%'` 并直接传 `Drawer size`。

- [x] **Step 5: 跑绿**

Run: `cd uwork-console && pnpm exec vitest run src/theme/__tests__/contrast.test.ts src/components/__tests__/CapabilityIcon.test.tsx src/components/__tests__/DetailDrawer.test.tsx && pnpm typecheck`
Expected: PASS。

---

### Task 8: 运营概览重构

**Files:**
- Modify: `uwork-console/src/domains/platform/overview/OverviewPage.tsx`
- Modify: `uwork-console/src/domains/platform/overview/__tests__/OverviewPage.test.tsx`

**Interfaces:**
- Consumes: 现有 `listCapabilities/listExperts/listChannels/listPlans/getPricing/getReconcileDaily/getReconcileHourly/getReconcileUnpaired`。
- Produces: 健康摘要、四核心指标、待办/快捷、可收起对账明细。

- [x] **Step 1: 写失败组件测试**

断言：首屏只渲染 4 个核心 MetricCard；治理三信号在同一健康带；“恒等”文案改为“正常”；描述不含“只读源指标/不含正文”；对账明细默认收起且有异常数量。

- [x] **Step 2: 跑红**

Run: `cd uwork-console && pnpm exec vitest run src/domains/platform/overview/__tests__/OverviewPage.test.tsx`
Expected: FAIL。

- [x] **Step 3: 实现结构**

```tsx
<PageHeader title="运营概览" description="查看市场供给、模型商业化与治理风险" />
<HealthStrip daily={daily} hourly={hourly} unpaired={unpaired} />
<MetricGrid columns={4}>...</MetricGrid>
<Row gutter={[token.marginLG, token.marginLG]}>
  <Col xs={24} lg={16}><TodoPanel /></Col>
  <Col xs={24} lg={8}><QuickActions /></Col>
</Row>
<Collapse items={[{key:'diff', label:`对账差异明细（${violations.length}）`, children:<DataTable ... />}]} />
```

- [x] **Step 4: 跑绿与浏览器量测**

Run: `cd uwork-console && pnpm exec vitest run src/domains/platform/overview/__tests__/OverviewPage.test.tsx && pnpm typecheck`
Expected: PASS；1440/1024/375 × 浅/深无横向溢出，核心指标与待办首屏可见。

---

### Task 9: 模型渠道品牌卡片与操作分层

**Files:**
- Modify: `uwork-console/src/domains/platform/model/ChannelsPage.tsx`
- Modify: `uwork-console/src/domains/platform/model/__tests__/ModelPages.test.tsx`

**Interfaces:**
- Consumes: `Channel.icon_url/provider_label/status/api_key_configured/model_count/last_probe_*`。
- Produces: Logo + 渠道名 + 状态、正文指标、管理/探活/启停分层。

- [x] **Step 1: 写失败测试**

断言：每张渠道卡渲染 `ModelIcon`；未知图标回退；卡片标题为渠道名、供应商为副标题；“管理”为主按钮；空态包含新建 CTA。

- [x] **Step 2: 跑红**

Run: `cd uwork-console && pnpm exec vitest run src/domains/platform/model/__tests__/ModelPages.test.tsx`
Expected: FAIL。

- [x] **Step 3: 实现卡片**

使用 `Card.Meta` 或 `Card title/extra` + `Flex`，不改接口；Logo 复用 `ModelIcon`，尺寸 40；停用动作保留现有逻辑与后续确认规范。

- [x] **Step 4: 跑绿**

Run: `cd uwork-console && pnpm exec vitest run src/domains/platform/model/__tests__/ModelPages.test.tsx && pnpm typecheck`
Expected: PASS。

---

### Task 10: 能力市场图标、新建方式与第三方目录 UI

**Files:**
- Modify: `uwork-console/src/api/http.ts`
- Modify: `uwork-console/src/api/catalog.ts`
- Modify: `uwork-console/src/domains/platform/capability/CapabilityMarketPage.tsx`
- Modify: `uwork-console/src/domains/platform/capability/CapabilityPanel.tsx`
- Modify: `uwork-console/src/domains/platform/capability/CapabilityCards.tsx`
- Modify: `uwork-console/src/domains/platform/capability/CapabilityCreateModal.tsx`
- Create: `uwork-console/src/domains/platform/capability/CapabilityCreateChooser.tsx`
- Create: `uwork-console/src/domains/platform/capability/ExternalMarketModal.tsx`
- Modify: `uwork-console/src/domains/platform/capability/CapabilityDetailDrawer.tsx`
- Modify: `uwork-console/src/domains/platform/catalog/VersionUploadWizard.tsx`
- Modify: `uwork-console/src/domains/platform/capability/__tests__/CapabilityMarketPage.test.tsx`
- Modify: `uwork-console/src/domains/platform/capability/__tests__/CapabilityPanel.test.tsx`
- Create: `uwork-console/src/domains/platform/capability/__tests__/ExternalMarketModal.test.tsx`

**Interfaces:**
- `RequestOptions` 增加 `headers?: Record<string,string>`，用于 `Idempotency-Key`。
- `searchExternalSkills/searchExternalConnectors/previewExternalSkill/previewExternalConnector/syncExternalSkills/importExternalConnectors/importMcp`。
- `ExternalMarketModal` 单层 Modal，详情用 `Collapse/Card` 行内展开。

- [x] **Step 1: 写失败 API 与组件测试**

覆盖：请求携带 Idempotency-Key；三类 Tab 有图标；卡片图标回退；新建方式按 kind 展示；第三方目录多选、禁选原因、行内预览、逐项结果；OpenAPI 不渲染可点击入口。

- [x] **Step 2: 跑红**

Run: `cd uwork-console && pnpm exec vitest run src/domains/platform/capability/__tests__`
Expected: FAIL。

- [x] **Step 3: 实现 API 与类型**

`CapabilityVersion.capability_json` 增加 `icon_key/source`；`Capability` 增加 `source_*`；外部 DTO 与 error code 映射齐全；`request` 支持自定义 headers。

- [x] **Step 4: 实现页面**

`CapabilityMarketPage` Tab 增加官方图标；`CapabilityCard` 使用 `CapabilityIcon`，标题与详情按钮进入同一 Drawer；`CapabilityCreateChooser` 按类型展示创建/上传/SkillHub/魔搭/MCP；`ExternalMarketModal` 使用 `Modal + Input + Checkbox + Pagination + Collapse`，不叠 Drawer；详情显示来源 Tag；上传文案改 `capability.json`。

- [x] **Step 5: 跑绿**

Run: `cd uwork-console && pnpm exec vitest run src/domains/platform/capability/__tests__ && pnpm typecheck`
Expected: PASS。

---

### Task 11: 管理端包契约、第三方同步/导入、浏览器验收与报告

**Files:**
- Create: `docs/reports/verify-capability-market-redesign-2026-11.md`
- Modify: `docs/README.md`
- Modify: `docs/plans/capability-market-redesign-2026-11.md`

**Interfaces:**
- Consumes: T0～T10 全部管理端与服务端交付。
- Produces: 可复现管理端验收报告与剩余环境限制；明确客户端安装/授权未执行。

- [x] **Step 1: 服务端包契约 E2E**

构造 `capability.json + SKILL.md/connector.json/plugin.json` zip，经管理端上传→发布→市场下载；断言下载字节的 sha256、签名、根清单、入口文件与 `plugin.json` 组件结构一致。客户端安装验收不在本计划范围。

- [x] **Step 2: 第三方同步/导入 E2E**

使用本地假上游完成 SkillHub/魔搭技能同步与魔搭 MCP 导入；断言来源、许可、icon_key、key_ref、逐项结果与幂等重放；不得调用真实外部服务，不得宣称客户端已可用。

- [x] **Step 3: 控制台浏览器验收**

1440/1024/375 × 浅/深：概览无卡片墙；渠道 Logo 与操作分层；能力市场图标、新建方式、行内预览、详情来源、上传文案；深色链接 ≥4.5；无横向溢出；Modal 不叠 Drawer；375px Drawer 全宽。

- [x] **Step 4: 管理端与服务端全量门**

```bash
make terms
make guardrails
make console-check
make cloud-test
(cd uwork-console && pnpm build)
git diff --check
```

Expected: 除既有 `docs/reports/` 附件断链外全部退出码 0；所有失败先归因，不改阈值绕过。不得运行或修改 `uwork-client/**`。

- [x] **Step 5: 输出报告**

报告记录：命令、退出码、XML/测试数、浏览器视口、截图、未执行项、环境归因、剩余风险；客户端安装/授权/调用统一写“未执行，移交后续独立计划”，不得写成通过。

---

**T11 执行结果（2026-12-01）**：包契约 E2E＝CapabilityPackageContractIT（三类包上传→发布→市场下载字节逐位一致＋sha256/签名一致＋根清单唯一 capability.json 无 manifest.json）；第三方同步/导入 E2E 由 CapabilitySkillSyncIT＋CapabilityConnectorImportIT 本地假上游覆盖；最终六门禁：make terms 0、make guardrails 仅 doc-links 既有基线红（对照 main 逐条 diff 零新增，2 条为主树 untracked 资产在 worktree 缺席的伪红）、make console-check 0（294 用例）、make cloud-test 0（246 XML）、pnpm build 0、git diff --check 0；报告＝docs/reports/verify-capability-market-redesign-2026-11.md；浏览器交互走查与客户端安装/授权登记「未执行，移交后续独立计划」。

## 3. 风险与闭环

| 风险 | 触发条件 | 闭环任务 | 验收 |
|---|---|---|---|
| 聊天 V10/V11 乱序 | 在 V9 基线直接建 V12 | T0 | main 含 V10/V11 后才建树 |
| 双清单继续存在 | 服务端仍读 manifest.json | T2 | 全仓能力包仅 capability.json |
| 插件组件清单分叉 | capability.json 与 plugin.json 重复 components | T2 | components 只在 plugin.json |
| 第三方重复导入 | 无来源唯一键/幂等 | T1、T3、T5、T6 | 并发重放仅一条成功 |
| 密钥落盘或回显 | 管理端收集 env 值 | T6 | 请求/响应/日志/目录零明文 |
| 客户端可用性误宣 | 导入成功被描述为客户端可用 | T6、T10、T11 | 管理端明确仅草稿/key_ref，客户端另立计划 |
| OpenAPI 假入口 | 内核无适配 | T10 | 不渲染可点击入口 |
| 深色链接低对比 | 只修 Menu | T7 | colorLink/Tabs/Segmented 全部 ≥4.5 |
| 浮层嵌套 | 第三方目录再开 Drawer | T10 | 单层 Modal + 行内预览 |
| 窄屏抽屉溢出 | DetailDrawer 不支持 100% | T7、T11 | 375px 全宽且操作可达 |

---

## 4. 完成定义

- [x] `capability.json` 成为服务端扫描、第三方转换与后续客户端安装的唯一根清单。
- [x] `business_capability.source_*`、来源/名称唯一键与 `business_capability_import_request` 已由 V12 落地。
- [x] SkillHub/魔搭技能同步、魔搭 MCP 导入、手动 MCP 注册全部经服务端代理并逐项返回真实结果。
- [x] 控制台深海蓝主题、深色链接、运营概览、模型渠道、能力市场三页标杆：组件级/构建级通过（T7～T9 已合入只复核 96 用例；能力市场 UI 组件测试 28 用例）；真实浏览器交互走查未执行（无人值守无凭证），移交人工。
- [x] 三类能力卡均有品牌/默认图标，OpenAPI 未适配前无可点击入口。
- [x] 管理端连接器导入只生成草稿与 key_ref，不收集密钥、不宣称客户端可用。
- [x] 本计划未修改 `uwork-client/**`；客户端安装/授权/调用明确移交后续独立计划。
- [x] 管理端与服务端门禁通过，报告诚实记录未执行项。
