# 能力市场图标整改调研报告（2026-12）

> 类型：调研｜日期：2026-12-04｜基线：`main @ f428fd1`（工作树干净；本轮只做取证，未改代码、未提交）
> 范围：能力市场四类能力（插件 / 技能 / MCP 连接器 / OpenAPI 连接器）的第三方图标同步、默认图标落点、上传与编辑流程
> 方法：三张截图核对＋仓内代码/测试/迁移逐行取证＋上游接口 2026-12-04 只读抽样＋参考实现（AgentCore 仓）对照
> 路径口径：uwork 文件均为仓库相对路径；小节内首次出现给仓库路径，同目录复用以文件名简写；AgentCore 参考实现标注为外部仓库绝对路径

## 0. 结论速览

| # | 用户报告 | 调研结论 |
|---|---|---|
| 1 | 第三方技能在源站有图标，我方导入/目录展示全部默认图标 | **上游三接口确有图标字段且抽样非空**（SkillHub `iconUrl`、魔搭技能 `logo_url`、魔搭 MCP `FromSiteIcon`）。断点在**目录搜索**：服务端三处搜索结果把 `icon_key` 固定为 `null`，且不存在按 `source + external_id` 取条目图标的端点，前端只能回退类型默认（截图1 即此现象）。**导入落库**自 `e63feb7`（2026-12-02）起已实现图标下载落本地注册表，管理端/客户端展示也已接通；但**存量已导入能力无回填**，且同来源重复同步被拒，无法靠重同步补图标。 |
| 2 | 四类默认图标不对，管理端与客户端要统一 | 当前两端都用同一套 AntD 线性图标，且只有三类：插件 `AppstoreOutlined`、技能 `ThunderboltOutlined`、连接器 `ApiOutlined`。**不存在第四类**：MCP 与 OpenAPI 连接器共用 `ApiOutlined`。管理端有「品牌图标」解析层但**无任何品牌资产且无注册入口**，客户端无该层。四类 SVG 替换需覆盖两端多处落点（清单见 §2.5）并补 `source_type` 解析。 |
| 3 | 上传图标步骤不对，应向截图2/3 形态对齐 | **截图2/3 是 AgentCore 参考控制台，不是当前 uwork 实现**（截图2 的 Streamable HTTP/SSE 命名在 uwork 不存在；截图3 对应 AC `ToolConnectionModal` 插件「编辑信息」分支）。uwork 现状：MCP 注册与编辑信息均把图标放在**独立区块＋按钮式上传＋文字「清除」**；MCP 注册/空白技能创建是**创建成功后二次 `PUT info` 写图标**；插件上传、技能导入、编辑连接、OpenAPI 导入**完全没有图标入口**；图标**选择即上传注册资产**，取消表单会留下孤儿资产（无删除端点）。 |

**阻塞/待确认项（影响范围与验收，详见 §1.6、§3.4、§5.4）：**
1. 目录条目图标的实现机制（品牌图标 / 搜索时取图登记 / 服务端代理）——推荐「搜索时取图并登记为本地资产，导入复用」，但涉及资产增长与回收，需裁定。
2. 「上传图标步骤」的覆盖范围——插件上传、技能导入、编辑连接是否都补图标入口；图标是「选择即上传注册」还是「表单保存时才注册」。推荐至少补齐插件上传与编辑连接（技能导入可复用编辑信息），并改为保存时注册或为取消路径提供清理，需确认。
3. 四类默认图标的判定口径——`connector` 按 `source_type=openapi` 区分 OpenAPI，其余连接器一律 MCP；OpenAPI 导入入口继续禁用（图标先行）。推荐按此执行，需确认是否随本轮启用 OpenAPI 导入（不建议）。

---

## 1. 第三方图标同步断点

### 1.1 全链路与断点位置

同步链路＝管理端触发 → 服务端网关拉取 → 转换/落库 → 管理端/客户端展示。逐段图标处理：

| 段 | 证据（文件:行） | 图标处理现状 |
|---|---|---|
| SkillHub 搜索 | `uwork-server/src/main/java/com/uwork/server/catalog/service/SkillHubGateway.java:63-73` | 条目构造第 8 参 `icon_key` 固定传 `null`（第 71 行）；上游 `iconUrl` 不进 API 响应 |
| 魔搭技能搜索 | `uwork-server/src/main/java/com/uwork/server/catalog/service/ModelScopeSkillGateway.java:60-74` | `icon_key` 固定 `null`（第 72 行）；上游 `logo_url` 不进 API 响应 |
| 魔搭 MCP 搜索 | `uwork-server/src/main/java/com/uwork/server/catalog/service/ModelScopeMcpGateway.java:53-63` | `icon_key` 固定 `null`（第 58 行）；上游 `FromSiteIcon` 不进 API 响应 |
| 外部搜索响应透传 | `uwork-server/src/main/java/com/uwork/server/catalog/service/CapabilitySyncService.java:89-101`、`McpImportService.java:91-104` | 原样透传 `icon_key`（即 `null`），只补 `exists` 标记 |
| 技能同步落库 | `CapabilitySyncService.java:209-233`、`:272-296`、`:298-321` | 已实现：同步时按 `gateway.iconUrl()` 下载上游图标 → `registerSynced` 注册 → 写版本 `capability.json.icon_key` ＋能力级 `icon_key`；缺失/失败仅 warning |
| MCP 导入落库 | `McpImportService.java:233-247`、`:378-390` | 已实现：导入时按 `gateway.iconUrl(publisher)` 下载 → 注册 → 能力级 `icon_key`＋版本清单写入 |
| 管理端展示 | `uwork-console/src/domains/platform/capability/CapabilityCards.tsx:79-87`、`CapabilityDetailDrawer.tsx:48-54`、`CapabilityIcon.tsx:32-100` | 已实现：能力级 `icon_key` → 版本 `capability_json.icon_key` → 品牌 → 类型默认 |
| 客户端展示 | `uwork-client/frontend/src/renderer/src/pages/Capabilities.tsx:39-103`、`uwork-client/frontend/src/renderer/src/pages/settings/CapabilitiesPage.tsx:124-142`、`uwork-client/frontend/src/main/capabilities.ts:63-87` | 已实现：经主进程登录态读取图标资产 → data URL；无键/失败回退类型默认 |
| 第三方目录弹窗 | `uwork-console/src/domains/platform/capability/ExternalMarketModal.tsx:366-367`、`ModelscopeMcpImportModal.tsx:268-269` | `CapabilityIcon iconKey={item.icon_key}`，而该值为 `null`，必然回退类型默认 |

**结论：**「导入落库」与「三端展示」两环已具备图标能力；**唯一硬断点在第三方目录搜索**——搜索响应没有任何条目图标可用，前端无图可取。此外存在一个存量数据缺口（§1.4）。

### 1.2 上游图标字段存在性实证（否定「上游没有图标字段」）

仓内既有实证（`docs/design/capability-market-enhancement-2026-12.md:392-408`，2026-12-02 curl）登记：

| 上游 | 接口 | 图标字段 | 形态 |
|---|---|---|---|
| SkillHub | `GET https://api.skillhub.cn/api/skills?...` | `iconUrl` | 独立 CDN 资源，部分为 `null` |
| 魔搭技能 | `GET https://modelscope.cn/openapi/v1/skills?...` | `logo_url` | 独立 CDN 资源，部分为空串 |
| 魔搭 MCP | `PUT https://modelscope.cn/api/v1/dolphin/mcpServers` | `FromSiteIcon` | 独立 CDN 资源，部分为空串 |

本轮 2026-12-04 只读抽样复核（未鉴权、只读）：

- SkillHub 首页 20 条（上游忽略 `size`）：条目键集含 `iconUrl`，抽样 6 条中 5 条非空。
- 魔搭技能首页 6 条：键集含 `logo_url`，4 条非空。
- 魔搭 MCP 首页 6 条：键集含 `FromSiteIcon`，5 条非空。
- 按标识精确召回抽样（导入取图标依赖此路径）：`keyword=dev-god / multi-search-engine / aigccerts / dev-expert` 四个 SkillHub 标识均首页命中且取到非空 `iconUrl`；`search=@anthropics/skill-creator / iic/fun-denoise / BaiduDrive/baidu-drive` 三个魔搭技能均精确命中（`iic/fun-denoise` 上游 `logo_url` 为空，属上游无图）；`Query=@amap/amap-maps / bailian/BailianAutoMcp / @modelcontextprotocol/fetch` 三个 MCP 发布者均精确命中且 `FromSiteIcon` 非空。

**截图1 条目逐项核对**（与前四项样本同名同标识）：`编程大神.Skill`（dev-god）、`多引擎搜索`（multi-search-engine）、`编程专家.Skill`（dev-expert）、`AIGC过程存证服务`（aigccerts）在源站均有非空图标；列表末条同名 `dev-expert` 上游图标为空。即截图1 中至少 4/5 条目「源站确有图标」。

> 结论：不是「上游没有图标」，而是**我方目录搜索不取、不回传**。上游图标字段仍可能为空（如 `dev-expert` 重复项），验收需允许条目自身无图时回退类型默认。

### 1.3 断点一：目录搜索固定 `icon_key=null`（截图1 根因）

证据链（SkillHub；魔搭技能与魔搭 MCP 同构）：

1. 网关搜索映射显式传 `null`：`SkillHubGateway.java:70-71`（`icon_key` 第 8 参）、`ModelScopeSkillGateway.java:72`、`ModelScopeMcpGateway.java:58`。
2. 服务端搜索透传该值：`CapabilitySyncService.java:89-101`、`McpImportService.java:91-104`；DTO 虽定义 `icon_key` 字段（`CapabilityExternalDtos.java:25,41,51,63,80`），但调用方从未填充。
3. 控制台目录行直接消费：`ExternalMarketModal.tsx:366-367`（技能目录，`kind="skill"`）、`ModelscopeMcpImportModal.tsx:268-269`（魔搭 MCP，`kind="connector"`）；`iconKey=null` → `CapabilityIcon` 回退类型默认（技能为闪电，连接器为 API 图标）。
4. 该行为已被测试固化，属当前既定口径而非偶发缺陷：`uwork-server/src/test/java/com/uwork/server/catalog/service/SkillMarketGatewayTest.java:201-208,223,230,259,278,286`（断言 `icon_key` 为 null）、`ModelScopeMcpGatewayTest.java:110-111,135`、`uwork-server/src/test/java/com/uwork/server/it/CapabilitySkillSyncIT.java:176-177`（「远程 iconUrl 不回传」）。
5. **不存在条目级图标取址端点**：外部技能控制器仅有 search/preview/sync（`CapabilityExternalSkillController.java:31,39,46`），外部连接器控制器仅有 search/preview/import（`CapabilityExternalConnectorController.java:32,39,44,57`）。前端即便想按 `source+external_id` 取图也无接口。
6. 品牌兜底层也帮不上：目录行未传 `sourceType`（`ExternalMarketModal.tsx:367`），且品牌键无资产（§2.4）。

**截图1 与代码逐项对应：** 弹窗标题「SkillHub 技能目录」＝`ExternalMarketModal.tsx:196`；行结构（复选框＋36px 图标砖＋名称/版本 chip＋两行描述＋发布者/标识/下载量/详情）＝`ExternalMarketModal.tsx:339-424`；每行都显示同一闪电＝`CapabilityIcon.tsx:20-24` 的 `skill: ThunderboltOutlined`。魔搭技能目录与魔搭 MCP 导入弹窗为同一模式。

### 1.4 断点二（存量数据）：已导入能力无回填、重同步被拒

导入落库本身已实现，但只对「本次同步」生效：

- 图标下载/注册只在 `syncItem`/`importModelScopeItem` 首次建行时发生：`CapabilitySyncService.java:209-233`、`McpImportService.java:233-247`。测试证据：`uwork-server/src/test/java/com/uwork/server/catalog/service/CapabilitySyncServiceTest.java:130-186`（下载成功写清单与能力行、无图/失败仅 warning）、`uwork-server/src/test/java/com/uwork/server/it/CapabilitySkillSyncIT.java:184-202`（能力级 `icon_key`＋注册行＋制品清单同键）、`McpImportServiceTest.java:195,218,240`（MCP 图标有无/失败分支）。
- 同来源 `external_id` 已存在即拒（`CAPABILITY_EXTERNAL_DUPLICATE`）：`CapabilitySyncService.java:193-197`；无「更新同步 / 重新同步」端点（控制器映射见 §1.3 第 5 条）。
- 图标同步能力由提交 `e63feb7`（2026-12-02，「同步图标落注册表与资源保留、能力级 icon_key 编辑」）引入；此前导入的能力没有图标，**当前只能逐个经「编辑信息」手工上传**，不能靠重同步补齐。
- 首次同步时上游图标为空/下载失败也只记 warning（`CapabilitySyncService.java:298-321`），之后不会自动重试。

**影响：** 用户若在 2026-12-02 前同步过截图1 中的技能，这些能力在管理端卡片/客户端市场仍显示类型默认图标；而目录行对所有条目（无论是否已导入）都显示默认图标。两种现象叠加，与用户描述「导入/目录展示没有同步」一致。

### 1.5 已确认可工作的展示环（避免误判为全链路丢失）

- 管理端列表/详情均下发 `icon_key`：`CapabilityAdminController.java:157-158`（`capabilityView`）；卡片消费 `CapabilityCards.tsx:79-87`，详情消费 `CapabilityDetailDrawer.tsx:48-54`。
- 客户端市场接口下发 `icon_key`：`CapabilityMarketController.java:119-120`；客户端解析顺序 `Capabilities.tsx:39-45`，取图桥 `uwork-client/frontend/src/main/capabilities.ts:63-87`（登录态 GET `/api/v1/capability-icons/{key}` → data URL），「我的能力」页也已接资产图标（`pages/settings/CapabilitiesPage.tsx:124-142,226-236`；此前审计报告 G1 所述「仅类型图标」在 `0ce66e5` 后已不成立）。
- 资产读取面访问控制：已发布能力引用的图标消费面可读，仅草稿引用仅运营可见（`CapabilityIconController.java:51-72`）。

### 1.6 目录条目图标：候选机制与影响（待裁定）

在不违反「`icon_key` 只命中本地注册表、禁远程 URL」铁律（`CapabilityIconRegistry.java:11-15`、`software-design.md:1809`）的前提下，目录条目图标只有三种可选路径：

| 方案 | 做法 | 满足「显示源站图标」 | 代价/风险 |
|---|---|---|---|
| A 品牌图标 | 目录行按来源传 `sourceType`，用 `skillhub`/`modelscope` 品牌资产 | 否（同源全部同一个图标） | 最低；但用户诉求是条目图标，A 只能作兜底 |
| B 搜索时取图登记 | 服务端对搜索结果逐条下载上游图标→登记本地资产→回 `icon_key`；导入时复用同键 | 是 | 每页最多 20 次取图；注册表随浏览增长，需要去重与回收策略；与导入复用可减少重复 |
| C 服务端代理 | 新增按 `source+external_id` 取图的代理端点，前端直接渲染字节 | 是 | 相当于第二套图标消费面，与 D1「单源」冲突；仍要下载与缓存；收益低于 B |

**推荐默认：B**（保持单源注册表与三端同源；需配套「同 `source+external_id` 已有图标键则复用」与孤儿资产回收口径）。此项属实现机制决策，建议由 Team Leader 结合成本裁定；不改变「断点已定位」的结论。

---

## 2. 四类默认图标落点清单

### 2.1 类型模型事实：当前是「三类 kind ＋ 来源细分」，不是四个 kind

- 服务端 kind 白名单＝`skill/connector/plugin`：`uwork-server/src/main/java/com/uwork/server/catalog/controller/CapabilityAdminController.java:29`。
- 连接器来源 `source_type`∈`manual/skillhub/modelscope/mcp/openapi`：`uwork-server/src/main/resources/db/migration/V12__capability_external_source.sql:7-8`。
- OpenAPI 导入入口当前**禁用**：`uwork-console/src/domains/platform/capability/CapabilityCreateChooser.tsx:168-177`（`disabled: true`，理由「内核当前仅支持 MCP stdio/http」）。
- 客户端能力类型同样只有三类：`uwork-client/frontend/src/renderer/src/pages/Capabilities.tsx:25-30`。

**含义：** 用户所说「四类」＝`plugin`、`skill`、`connector(MCP)`、`connector(OpenAPI)`。默认图标要区分 MCP 与 OpenAPI，判断依据只能是 `source_type`（`openapi` → OpenAPI 图标；其余连接器 → MCP 图标）。当前所有渲染点只按 `kind` 取图标，均无此区分。

### 2.2 管理端（uwork-console）落点

| 落点 | 证据 | 当前图标 | 备注 |
|---|---|---|---|
| 能力图标单源组件兜底表 | `uwork-console/src/components/CapabilityIcon.tsx:20-24` | plugin `AppstoreOutlined`／skill `ThunderboltOutlined`／connector `ApiOutlined` | 全管理端图标兜底的单源；替换四类 SVG 的主落点 |
| 解析顺序 | `CapabilityIcon.tsx:42-44` | 能力级 → 版本级 → 品牌（`sourceType`）→ 类型默认 | 品牌层现状见 §2.4 |
| 能力卡 | `CapabilityCards.tsx:79-87` | 经 `CapabilityIcon`，传入 `sourceType` | 可据 `source_type` 区分 MCP/OpenAPI |
| 详情抽屉标题 | `CapabilityDetailDrawer.tsx:48-54` | 同上，传 `sourceType` | 同上 |
| 第三方技能目录行 | `ExternalMarketModal.tsx:366-367` | 经 `CapabilityIcon`，仅传 `kind="skill"`，`iconKey` 恒 null | 图标兜底＝技能默认 |
| 魔搭 MCP 导入行 | `ModelscopeMcpImportModal.tsx:268-269` | 经 `CapabilityIcon`，仅传 `kind="connector"` | 图标兜底＝连接器默认（应为本类中的 MCP） |
| 图标选择器预览 | `uwork-console/src/components/capability/CapabilityIconPicker.tsx:45` | `CapabilityIcon iconKey={value} kind={kind}` | 无图标时同样显示类型默认；未传 `sourceType` |
| Tab 图标 | `uwork-console/src/domains/platform/capability/capabilityMeta.ts:14-17` | 插件/技能/连接器三枚 AntD 图标 | 与卡片默认「同源」（注释 T10）；连接器 Tab 用哪一类需裁定 |
| 测试冻结 | `uwork-console/src/components/__tests__/CapabilityIcon.test.tsx:19-29` | 断言 `anticon-appstore/thunderbolt/api` | 替换图标需同步改断言 |
| 设计登记 | `docs/design/console-ui.md:426,434` | 明文登记三种 AntD 图标与 D1/D5 口径 | 按文档纪律须回写为四类资产 |

### 2.3 客户端（uwork-client）落点

| 落点 | 证据 | 当前图标 | 备注 |
|---|---|---|---|
| 市场页类型默认表 | `uwork-client/frontend/src/renderer/src/pages/Capabilities.tsx:32-37` | plugin `AppstoreOutlined`／skill `ThunderboltOutlined`／connector `ApiOutlined` | 市场卡片与详情共用；`CapabilityIconMark` 取图失败回退（`:92-103`），详情也用（`:280`） |
| 我的能力页类型默认表 | `uwork-client/frontend/src/renderer/src/pages/settings/CapabilitiesPage.tsx:59-63` | 同上三种 | 行图标 `CapabilityRowIcon`（`:124-134`）；资产键来自市场列表映射（`:136-142,226-236`） |
| 通用列表兜底 | `uwork-client/frontend/src/renderer/src/components/InstalledList.tsx:22` | `item.icon ?? <AppstoreOutlined />` | 仅在调用方未给 `icon` 时出现；不是类型级默认，但属共享组件兜底，替换时应一并核对 |
| 图标资产桥 | `uwork-client/frontend/src/main/capabilities.ts:62-87` | 登录态读取资产→data URL，失败 null | 已工作；客户端**无品牌图标层** |
| 市场数据类型 | `uwork-client/frontend/src/renderer/src/queries/capabilities.ts:22-23` | `icon_key`、`source_type` 均下发 | 具备区分 MCP/OpenAPI 的数据条件；但现有渲染只按 `kind` 取默认 |
| 设计登记 | `docs/design/client-ui.md:87,113` | 明文「与管理端同源、类型默认兜底」 | 需随四类图标口径回写 |

**两端是否一致：** 当前字形选择一致（同一套 AntD 三图标），但存在两处潜在不一致：
1. **品牌层只在管理端**：管理端会尝试 `sourceType→brand key`（`capabilityIconRegistry.tsx:8-11`），客户端完全没有该逻辑；若将来补齐品牌资产，两端会不一致。
2. **已下架能力**：管理端列表含 retired 能力并渲染其 `icon_key`；客户端「我的能力」页的图标键来自**已发布市场列表**（`CapabilitiesPage.tsx:170-184`），能力下架后该页可能回退类型默认，与管理端不一致（已安装行仍可能存在）。

### 2.4 品牌图标层现状：存在解析代码，但无资产、无注册入口（空转）

- 管理端品牌映射：`uwork-console/src/components/capabilityIconRegistry.tsx:8-11`（skillhub/modelscope）。
- 服务端品牌键白名单：`uwork-server/src/main/java/com/uwork/server/catalog/service/CapabilityIconRegistry.java:20`（`BRAND_KEYS`）。
- 但 `business_capability_icon` 没有任何品牌键种子行（唯一迁移 `V15__capability_icon_asset.sql` 只有 `CREATE TABLE`/`ALTER TABLE`，无 INSERT）；上传端点生成的键恒为 `icon-{short_id}`（`CapabilityIconService.java:133`），没有写入 `skillhub`/`modelscope` 键的入口。
- 读取面要求注册行存在（`CapabilityIconService.java:153-156`），因此品牌键永远 404 → 回退类型默认。`uwork-console/src/components/__tests__/CapabilityIcon.test.tsx:52-59` 亦按「品牌无资产回退类型默认」断言。

**含义：** 现状不存在任何「品牌图标」实际展示；四类默认 SVG 若以资产方式实现，需要明确品牌键是否需要落资产，否则「品牌层」继续是死代码。

### 2.5 替换清单（供实施阶段直接使用）

| 序 | 文件:行 | 现状 | 目标（四类 SVG） | 必要信息/注意 |
|---|---|---|---|---|
| 1 | `uwork-console/src/components/CapabilityIcon.tsx:20-24` | 3 个 AntD 图标映射 | 四类映射：plugin / skill / connector-MCP / connector-OpenAPI | 需把 `kind+sourceType` 归一到「展示类型」；`source_type=openapi` 判 OpenAPI，其余 connector 判 MCP |
| 2 | `uwork-console/src/domains/platform/capability/capabilityMeta.ts:14-17` | 3 个 Tab AntD 图标 | 插件/技能/连接器 Tab；连接器 Tab 用 MCP 或通用？需裁定 | Tab 只有 3 个，OpenAPI 无独立 Tab |
| 3 | `uwork-console/src/components/capability/CapabilityIconPicker.tsx:45` | 预览继承 `CapabilityIcon`，未传 `sourceType` | 按目标类型显示四类默认 | 新增 `sourceType`/展示类型参数 |
| 4 | `CapabilityCards.tsx:79-87` / `CapabilityDetailDrawer.tsx:48-54` | 已传 `sourceType` | 无需改调用，随 #1 生效 | 验证 OpenAPI 判定取 `source_type` |
| 5 | `ExternalMarketModal.tsx:367`、`ModelscopeMcpImportModal.tsx:269` | 未传 `sourceType` | 技能行→技能 SVG；魔搭 MCP 行→MCP SVG | 若同时落 §1.6 方案 B，则优先显示条目资产 |
| 6 | `uwork-client/frontend/src/renderer/src/pages/Capabilities.tsx:32-37` | 3 个 AntD 图标 | 四类映射 | `CapabilityMarketItem.source_type` 已可用 |
| 7 | `uwork-client/frontend/src/renderer/src/pages/settings/CapabilitiesPage.tsx:59-63` | 3 个 AntD 图标 | 四类映射 | 已安装行无 `source_type`，需从市场映射带出或缺省 MCP |
| 8 | `uwork-client/frontend/src/renderer/src/components/InstalledList.tsx:22` | 通用 `AppstoreOutlined` 兜底 | 建议保持通用或改为不可达兜底 | 非类型图标，避免误替换 |
| 9 | 设计登记 `docs/design/console-ui.md:426,434`、`docs/design/software-design.md:1809`、`docs/design/client-ui.md:87,113` | 明文三种 AntD 图标 | 回写四类 SVG 资产与判定口径 | 文档纪律：改当前口径直接回写正文 |
| 10 | 测试 `uwork-console/src/components/__tests__/CapabilityIcon.test.tsx:19-29` | 断言 AntD class | 改为断言四类 SVG/展示类型 | 客户端 `__tests__/CapabilitiesIcon.test.tsx` 同步 |

**资产现状：** 两个前端均无能力图标 SVG 资产——`uwork-console/src` 无 assets 目录；客户端 `src/renderer/src/theme/assets` 仅有壁纸 PNG。四类 SVG 需分别落两端（两个独立构建，无共享包；仓规只禁服务端引用客户端资产，未提供跨端共享机制）。另注意现有图标砖样式：管理端 `.mk-icon-tile` 用主色软底＋主色前景（`uwork-console/src/theme/market.css:410-430`），客户端 `.uw-market-card-icon` 用市场强调色软底（`uwork-client/frontend/src/renderer/src/theme/recipes.css:200-211`）；若提供的 SVG 为多色图形，需核对与底色的对比度与内边距（现状 `img` 有 6px padding，管理端）。

---

## 3. 图标上传/编辑流程差异

### 3.0 基准截图来源核实：截图2/3 是 AgentCore 参考实现，不是当前 uwork

- 截图2 标题「注册 MCP Server」、传输方式「Streamable HTTP（远端服务，推荐）/ SSE 已废弃」——该文案只存在于 AgentCore 仓：`/Users/flonchou/Code/GitCode/lthink/agentcore/agentcore-ui/apps/admin/src/features/tools/McpRegisterModal.tsx:230-301`（标题 230、名称/展示名称/图标同排 243-266、`extra="支持 PNG/JPG/SVG，最大 512KB"` 259、`<LogoUpload/>` 261）。
- uwork 当前无 Streamable 命名：`uwork-console/src/domains/platform/capability/McpRegisterModal.tsx:25` 明示「transport 使用 uwork 内核口径 stdio/http（不引入 streamable_http/sse）」；仓内 `streamable` 命中仅为文档、测试夹具（`__tests__/mcpJson.test.ts:38`）与这句刻意不引入的注释。当前弹窗标题为「注册 MCP（草稿）」（`McpRegisterModal.tsx:459`）。
- 截图3 对应 AgentCore `ToolConnectionModal.tsx` 的插件「编辑信息」分支：标题 `:234`，图标/名称（插件禁用）/展示名称同排 `:250-272`，图标 `Form.Item`＋`LogoUpload`＋「PNG/JPG/SVG，≤512KB」`:253-256`，描述/能力类别 `:385-391`，单次保存 mutation `:149-150`。
- 图标上传控件基准＝AgentCore `LogoUpload.tsx`：512KB 上限 `:34`，类型/体积校验 `:37-50`，有值时 40×40 预览＋**红色圆形删除角标** `:79-100`，无值时 40×40 虚线「＋」上传框 `:101-111`，点击预览可替换（`Upload` 包裹）。

**结论：** 截图2/3 是「目标形态」参考，不是 uwork 现状。对齐应限定在**图标交互形态**（内嵌位置、＋框、限制文案、预览/删除/替换、同表单保存）；截图2 的传输模型（Streamable HTTP/SSE）与 uwork 既有裁定冲突，不应随本次搬运（`docs/plans/capability-market-agentcore-port-2026-12.md:25,341`）。

### 3.1 目标形态拆解（由截图2/3 提炼）

| 编号 | 目标要点 | 参考证据 |
|---|---|---|
| R1 | 图标内嵌在**基本信息表单区**：注册表单中与名称/展示名称同排；编辑信息中位于表单左上角、与名称/展示名称同一行 | AC `McpRegisterModal.tsx:243-266`；`ToolConnectionModal.tsx:250-272` |
| R2 | 无图标时显示 40×40 **虚线「＋」上传框**，下方/字段提示「支持 PNG/JPG/SVG，最大 512KB」 | AC `LogoUpload.tsx:101-111`；`McpRegisterModal.tsx:257-261` |
| R3 | 有图标时显示预览，**右上角红色圆形删除角标**；点击预览可更换 | AC `LogoUpload.tsx:79-100` |
| R4 | 图标随**同一表单一次保存**（不是创建后再补一步） | AC `McpRegisterModal.tsx:76-77`（create 载荷携 icon）；AC `PluginUploadModal.tsx:130`（confirm 载荷携 icon）；AC `OpenApiImportWizard.tsx:149-153` |
| R5 | 编辑信息表单：图标左上、身份「名称」不可改、展示名称/描述/能力类别同表单 | AC `ToolConnectionModal.tsx:234,250-272,385-391` |
| R6 | 图标可选；未设置回退类型默认 | 截图2/3 的留空态；uwork D1 既有口径 |
| R7 | 存储与取用遵循 uwork 铁律（`icon_key`＋本地注册表），不照搬 AC 的 Base64 入业务表 | `CapabilityIconRegistry.java:11-15`；`docs/plans/capability-market-agentcore-port-2026-12.md:376`（Base64/远程图标均不搬） |

### 3.2 逐流程现状盘点（管理端；客户端无创建/编辑面）

| 流程 | 文件:行 | 图标入口 | 位置/形态 | 限制文案 | 预览/删除/替换 | 保存时机 | 与基准偏离 |
|---|---|---|---|---|---|---|---|
| 插件上传（新建） | `PluginUploadModal.tsx:151-158,370-400`；`api/catalog.ts:250-263`；服务端 `PluginUploadService.java:81-82,128-266` | **无** | — | — | — | confirm 请求无 icon 字段 | 缺整个图标步骤（R1/R2/R4） |
| 插件上传（上传新版） | 复用 `PluginUploadModal`；`VersionUploadWizard.tsx` 仅传 zip | **无** | — | — | — | 版本清单可自带 `icon_key` | 无手工图标入口（包内清单被动生效） |
| 技能·从空白创建 | `CapabilityCreateChooser.tsx:72,91-108,225-238` | 有 | 在「选择方式」弹窗顶部，与四个方式卡同屏；按钮式选择器 | 「png/jpg/svg；只存本地资产，禁远程 URL」 | 预览＋「更换图标/清除」文字按钮 | 先 `createSkillDraft`，再 `PUT info`（二次请求） | 位置不符（不在编辑表单内）；二次保存（R1/R4） |
| 技能·导入 zip / 单 SKILL.md | `SkillImportModal.tsx:144-178` | **无** | — | — | — | 导入后跳编辑器 | 缺图标入口；只能事后去编辑信息补 |
| 技能·SkillHub/魔搭同步 | `ExternalMarketModal.tsx`（整文件）；服务端 `CapabilitySyncService.java:209-233` | 无手工入口 | — | — | — | 服务端自动取上游图标 | 自动同步（非偏离，但受 §1.3/§1.4 影响） |
| MCP·注册 | `McpRegisterModal.tsx:219,270-295,459,624-634`；`CapabilityIconPicker.tsx:44-71` | 有 | **表单底部独立区块**「图标（可选）」，与连接信息/分类分离；按钮式 | 「png/jpg/svg；只存本地资产，禁远程 URL」（无 512KB） | 40px 预览＋「上传图标/更换图标」按钮＋「清除」文字按钮 | 先 `importManualMcp`，再 `listCapabilities` 查现值，再 `PUT info`（三次请求） | 位置/形态/文案不符（R1/R2/R3）；二次保存（R4） |
| MCP·魔搭导入 | `ModelscopeMcpImportModal.tsx`（整文件）；服务端 `McpImportService.java:233-247` | 无手工入口 | — | — | — | 服务端自动取上游图标 | 自动同步（非偏离） |
| OpenAPI·导入 | `CapabilityCreateChooser.tsx:168-177` | **无表单**（入口禁用） | — | — | — | — | 无可盘点表单；参考实现 AC 有图标字段（`OpenApiImportWizard.tsx:149-153`），启用时需一并补 |
| 连接器·编辑连接 | `ConnectorEditModal.tsx:233-458`；图标未携带 `:298-303` | **无** | — | — | — | 组新版本制品；分类单独 `PUT info` 不带图标 | 缺图标入口；改图标只能走「编辑信息」 |
| 三类·编辑信息 | `EditInfoModal.tsx:43,53,66-73,99,117-136,138-148`；`CapabilityIconPicker.tsx` | 有 | **独立「图标」区块**，位于「基本信息」与「分类」之间；按钮式 | 同上（无 512KB） | 预览＋「更换图标」按钮＋「清除」文字按钮 | 单次 `PUT info`（携全量 display_name/summary/category/icon_key） | 位置不符（不在名称行）；无删除角标；无身份「名称」字段；「摘要」≠「描述」（R1/R3/R5） |

补充现状：
- 图标选择器本身不受 `kind` 之外的来源信息影响（`CapabilityIconPicker.tsx:45`），连接器预览无法区分 MCP/OpenAPI。
- 编辑信息弹窗在详情抽屉与技能编辑器两处使用：`CapabilityDetailDrawer.tsx:63,70-75`、`SkillEditorPage.tsx:453-457,662`；技能编辑器工具栏提示仍写「编辑信息（摘要/分类）」（`SkillEditorPage.tsx:453`），未提及图标，属陈旧文案。

### 3.3 关键偏离点汇总与改动建议（对齐基准，不含实现细节）

| 编号 | 偏离点 | 证据 | 对齐建议 |
|---|---|---|---|
| D1 | 图标不在基本信息区，而是独立区块（MCP 注册在底部、编辑信息在中段） | `McpRegisterModal.tsx:624-634`；`EditInfoModal.tsx:138-148` | 迁入名称/展示名称同排或紧邻的基本信息区（R1/R5） |
| D2 | 上传控件是「按钮」而非「＋虚线框」，删除是文字按钮而非角标 | `CapabilityIconPicker.tsx:46-67` | 改为 40×40 虚线＋框；有图时预览＋右上角删除角标，点击预览可替换（R2/R3） |
| D3 | 限制文案缺「最大 512KB」，且未提示服务端隐藏约束（栅格单边 ≤1024px、SVG 白名单） | `CapabilityIconPicker.tsx:68-70`；`CapabilityIconService.java:52-55,262-375` | 文案对齐「支持 PNG/JPG/SVG，最大 512KB」；隐藏约束要么在提示中补充，要么在错误文案中给可读原因 |
| D4 | 创建类流程「先建后改」：图标经第二次 `PUT info` 写入；MCP 注册还需先查现值 | `McpRegisterModal.tsx:270-295`；`CapabilityCreateChooser.tsx:91-108`；服务端 `CapabilityAdminService.java:324-370` | 用户可见层面收敛为一次保存（表单提交即完成）；若后端仍走两请求，需保证失败可见且不产生「已创建但图标丢失」的静默分支 |
| D5 | 插件上传、技能导入、编辑连接无图标入口 | `PluginUploadModal.tsx:370-400`；`SkillImportModal.tsx:144-178`；`ConnectorEditModal.tsx:298-303` | 按基准补入口（至少插件上传与编辑连接；技能导入可复用编辑信息）；是否必做见 §3.4 |
| D6 | 图标「选择即上传注册」，取消表单留下孤儿资产（无删除端点/回收） | `CapabilityIconPicker.tsx:27-41`（上传即 POST）；`CapabilityIconService.java:127-150`（注册）；全仓无删除图标端点（grep `deleteIcon`/`DELETE business_capability_icon` 零命中） | 二选一：改为表单保存时注册；或保留即时上传但提供取消清理/定期回收口径 |
| D7 | 编辑信息缺身份「名称」（仅可编辑展示名），字段标签与基准不同 | `EditInfoModal.tsx:117-136` | 对齐截图3：身份名称只读展示＋展示名称可改；「摘要」是否改称「描述」需文案裁定 |
| D8 | 连接器图标预览/兜底不区分 MCP/OpenAPI | `CapabilityIconPicker.tsx:45`；`McpRegisterModal.tsx:627-632` | 传入目标展示类型（MCP 注册恒 MCP） |
| D9 | 用户提供的四个 SVG 若含 `<style>`/`style=`/`<image>`/外部引用，服务端上传会被拒 | `CapabilityIconService.java:64-87,262-375` | 四类默认图标按**内置静态资产**处理（不经上传校验）；若后续也要允许用户上传同类 SVG，需先核对白名单 |

### 3.4 「步骤不对」候选解读与待确认项

「步骤不对」在代码中可同时指向四层含义，均成立；其中 I3/I4 影响范围与资产生命周期，需要用户/Team Leader 确认后定实施边界：

| 编号 | 候选解读 | 代码证据 | 推荐默认 |
|---|---|---|---|
| I1 | 视觉形态：内嵌、＋框、512KB 文案、预览删除角标 | D1/D2/D3 | 按截图2/3 全量对齐（无争议） |
| I2 | 保存语义：图标应随同一表单一次保存，而非创建后二次 PUT | D4 | 按一次保存对齐（用户可见层面） |
| I3 | 覆盖范围：插件上传/技能导入/编辑连接是否也补图标入口 | D5 | **待确认**；建议至少补插件上传与编辑连接，技能导入可经编辑信息补，同步导入保持自动 |
| I4 | 上传时机：选择文件即注册资产 vs 表单保存时才注册 | D6 | **待确认**；建议保存时注册（与截图基准一致），或保留即时上传但登记取消清理口径 |

另需确认（与 §2 相关）：连接器 Tab/卡片的「第四类」判定是否按 `source_type=openapi`；OpenAPI 导入入口本轮是否仍保持禁用（推荐保持禁用，图标先行）。

---

## 4. 建议的可观察验收判据（供后续计划阶段引用）

1. **目录图标**：Given 上游条目 `iconUrl/logo_url/FromSiteIcon` 非空，When 打开 SkillHub/魔搭技能目录或魔搭 MCP 导入弹窗，Then 该行显示源站图标（非类型默认）；条目图标为空或取图失败时，Then 回退四类默认图标之一；API 响应不得出现远程图标 URL。
2. **导入图标**：Given 新同步/导入成功且上游有图标，Then 能力级 `icon_key` 与版本清单 `icon_key` 均指向本地注册资产，管理端卡片/详情与客户端市场/我的能力显示同一图标；Given 上游无图标或下载失败，Then 该项仍成功并带 warning。
3. **四类默认图标**：插件、技能、MCP 连接器、OpenAPI 连接器分别使用用户提供的四个 SVG；管理端与客户端同一类型显示同一图形；MCP 与 OpenAPI 连接器不再共用同一图标；全仓无残留的能力类型 AntD 图标兜底。
4. **上传/编辑形态**：注册/编辑表单中图标内嵌于基本信息区，空态为「＋」虚线框并标注「支持 PNG/JPG/SVG，最大 512KB」；有图时显示预览与右上角删除角标，可更换/删除；图标与名称、展示名称、描述/摘要、能力类别随同一表单保存。
5. **存量数据**：需明确 2026-12-02 前已导入能力的处置口径——回填脚本 / 允许重新同步 / 接受手工编辑（三者选一），否则「导入后仍有默认图标」的投诉会持续存在。

---

## 5. 设计方向简报（需求交接）

> 目的：把「截图2/3 的目标形态」收敛为工程师可直接执行的最小方向；复用既有组件与市场配方，不另造弹窗/表单体系。
> 既有组件参照：图标预览复用 `CapabilityIcon`（`uwork-console/src/components/CapabilityIcon.tsx`）；上传入口复用 Ant Design `Upload`（`CapabilityIconPicker.tsx`）；表单容器沿用市场配方（`sectionCard`＋`useMarketModalSurface`，见 `McpRegisterModal.tsx:54-68`、`EditInfoModal.tsx:14-23`）。
> 适用设计口径：`docs/design/console-ui.md` §6（组件）/ §7.4（能力市场）/ UI-15（禁文字图标、图标单源）、`docs/design/client-ui.md` §6.3（我的能力/市场图标同源）、`docs/design/software-design.md` §3.17（`icon_key` 本地注册表与 D1 解析顺序）。

### 5.1 主操作与结果

用户在一个表单内完成「设置/更换/移除图标」：注册 MCP、从空白创建技能、插件上传确认、编辑信息时，图标控件与名称/展示名称等基本信息同区；保存成功后，该图标立即出现在管理端能力卡/详情与客户端市场/我的能力（经既有 `icon_key` 与资产读取面，不新增消费面）。未设置图标时，卡片回退四类默认 SVG 之一。

### 5.2 必须可见的状态与反馈

| 状态 | 呈现 | 反馈要求 |
|---|---|---|
| 空态 | 40×40 虚线「＋」框；注册表单带「图标」字段标签，编辑信息按截图3 左上角无标签；下方/字段提示「支持 PNG/JPG/SVG，最大 512KB」 | 点击/回车/空格打开文件选择；只接受 png/jpg/svg |
| 上传中 | 40×40 框内 loading；表单提交按钮禁用 | 不出现两个上传入口；重复点击无效 |
| 已设置 | 40×40 预览（`<img>` 渲染，object URL/data URL，绝不内联 SVG/HTML）；右上角红色圆形删除角标 | 点击预览可替换；角标可删除；角标为真实按钮（`aria-label="删除图标"`），视觉 16×16、命中区 ≥24×24 |
| 非法类型/超限 | 控件附近可读错误（如「图标须为 PNG/JPG/SVG，且不超过 512KB」） | 不只弹全局 toast；保留原图标；服务端额外约束（栅格单边 ≤1024px、SVG 白名单）给出可读原因 |
| 保存成功 | 表单关闭/停留按既有流程；卡片/详情刷新为新图标 | 走 `App.useApp()` hook 反馈（UI-13），文案说明「图标已更新」 |
| 保存失败 | 表单不关闭，错误可见 | 不得静默丢弃图标或只留下已创建的能力 |
| 无自定义图标 | 表单内不显示类型默认图标（空态就是＋框）；卡片/列表才回退四类默认 | 与截图2/3 一致 |

### 5.3 布局、键盘与可达性

- 布局：注册表单（MCP/插件确认）＝名称、展示名称、图标同排；编辑信息＝图标左上、名称（身份，只读）与展示名称同排，描述/能力类别在下，保存按钮在底部（沿用现有 footer）。窄弹窗允许换行，图标不压缩、不盖住输入框。
- 键盘：Tab 顺序为「图标控件 → 名称 → 展示名称 → 其余字段」；＋框与删除角标均可聚焦并有 `focus-visible` 焦点环；文件选择取消后焦点回到触发控件。
- 读屏：预览 `img` 提供可读替代（如 `alt="能力图标"`）或对装饰性图片 `aria-hidden` 并由控件 `aria-label` 说明用途；删除角标不得只靠颜色表达。
- 视觉：图标砖/表单预览沿用现有 token 与圆角；多色 SVG 与主色软底需保证对比度；禁文字图标（UI-15）。管理端与客户端使用同一组四类 SVG，尺寸沿用各自现有图标位（管理端 36/40px、客户端 36px）。

### 5.4 待 Team Leader/用户确认的选择（问题＋推荐默认＋代价）

| # | 问题 | 推荐默认 | 代价/另一选项 |
|---|---|---|---|
| Q1 | 插件上传、技能导入、编辑连接是否都补图标入口？ | 至少补**插件上传确认**与**编辑连接**；技能导入可经「编辑信息」补；两个第三方同步导入保持自动取图标 | 全补＝交互一致但改动面大；只补注册/编辑＝成本低但插件上传仍无法设图标 |
| Q2 | 图标选择即上传注册，还是表单保存时才注册？ | **表单保存时注册**（预览用本地 object URL）；与服务端 `icon_key` 模型兼容，取消无孤儿资产 | 即时上传＝实现简单（现状），但取消/失败会留下无引用资产且无删除端点 |
| Q3 | 四类默认 SVG 在「连接器」Tab 如何体现？ | Tab 只有三个，连接器 Tab 用 **MCP 连接器**默认图标；OpenAPI 图标只用于 `source_type=openapi` 的卡片/实例 | 若坚持 Tab 层区分 OpenAPI，需新增第四 Tab/信息架构改动，超出图标整改范围 |
| Q4 | 编辑信息是否补身份「名称」只读字段并把「摘要」改「描述」？ | 按截图3 补只读名称；文案是否改「描述」由文案口径裁定（当前 UI 统一用「摘要」） | 只改图标也可行，但与截图3 整表形态不完全一致 |

**已确认方向：** 截图2/3 的图标交互形态（内嵌基本信息区、＋虚线框、512KB 提示、预览＋红色删除角标、同表单保存）作为目标；存储仍走 uwork `icon_key` 本地注册表，不引入 AC 的 Base64 入业务表；传输模型不随截图调整。
**未决方向：** Q1–Q4；其中 Q1/Q2 影响范围与资产生命周期，建议在实施前由用户确认。

---

## 6. 取证边界与未做事项

- 本轮未修改任何代码、未创建分支、未提交；报告写入 `docs/reports/research-capability-icon-2026-12.md` 即止。
- 未做浏览器/真机走查：截图2/3 的来源通过代码与文案特征判定为 AgentCore 参考实现；uwork 实机效果仍需后续走查确认。
- 未查询运行库：存量能力是否缺图标需以实际 `business_capability.icon_key` 数据为准（本报告只给出代码路径与判定方法）。
- 上游抽样为 2026-12-04 的只读快照，字段值随上游变化；仓内 2026-12-02 设计实证与本轮抽样一致。
- 测试为代码阅读证据（未亲跑）；`make cloud-test` / `make console-check` 未在本轮执行。