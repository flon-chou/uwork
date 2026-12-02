# 能力市场八项完善需求（2026-12）

> 文档角色：需求基线（供用户拍板范围与优先级，作为后续计划/实现/评审/测试的依据）｜状态：草案，含待裁决项｜更新：2026-12-02
> 上游真源：[software-design.md](software-design.md) §3/§3.17/§3.18、[console-ui.md](console-ui.md) §6/§7.4、[client-ui.md](client-ui.md) §5/§6.3、[platform.md](platform.md) US-PLT-02/03、[client.md](client.md) US-CLI-35~41；工作纪律见根 AGENTS.md。
> 前序基线：一轮 AgentCore 移植（合入 bda6d6b）＋二轮 UI 重做（管理端设计系统/弹窗/编辑页＋客户端市场页，终门三端绿）；已知未做项与走查清单见 [verify-capability-market-agentcore-port-2026-12.md](../reports/verify-capability-market-agentcore-port-2026-12.md)。本文不重复其已覆盖内容。
> 截图核对：图 1、图 2 均已读图核对（见 §0.2），非仅凭文字描述。
> 铁律（本文全部目标态在其内求解；冲突项列入 §10 待裁决）：`icon_key` 只命中本地图标注册表、禁远程 URL；市场安装 Ed25519 签名 fail-closed；凭证不出客户端（`key_ref`／客户端钥匙串），云端不保管凭证；`draft/published/retired` 三态（UI 文案 retired＝已下架）；`capability.json` 唯一清单；版本不可变。
> 术语沿用 [glossary.md](glossary.md)，本文无新增术语。文中「拟新增」端点/字段/错误码均为需求提案，**拍板后先登记 software-design 再实现**，不在本文平行定义契约。

## 0. 范围与读法

### 0.1 八项总览

| # | 需求 | 结论类 | 主责端 | 关键依赖 |
|---|---|---|---|---|
| 1 | 同步图标 | 缺陷（全链路丢弃＋注册表空） | 服务端＋三端展示 | 与第 5 项共享图标资产机制（D4） |
| 2 | 缺省样式 | 缺陷（多兜底并存＋空态重复＋偏离规格） | 管理端＋客户端 | 图标兜底形态裁决（D1）、空态布局裁决（D2） |
| 3 | 删除 | 缺口（有下架、无删除） | 服务端＋管理端 | 删除语义裁决（D3） |
| 4 | Skill 编辑 | 缺口（文件管理无入口）＋缺陷（编辑入口/动作条重复） | 管理端＋服务端 | 动作条裁决（D6）、二进制通道裁决（D7） |
| 5 | 图标上传/编辑 | 缺口（无上传与存储机制） | 服务端＋管理端 | 与第 1 项共享机制（D4/D5） |
| 6 | MCP 注册表单 | 缺口（认证声明面不全）＋缺陷（key_ref 形态错配） | 管理端＋服务端 | 认证范围裁决（D9）；形态修复与第 8 项同落点 |
| 7 | 客户端市场 UI | 需裁决（优化点候选） | 客户端 | 图标口径依赖第 2 项（D1/D10） |
| 8 | 客户端全生命周期 | 缺陷（装配链多处断链）＋缺口（钥匙串桥/授权 UI 缺失） | 内核＋主进程＋渲染层 | 生效口径裁决（D11）、钥匙串载体裁决（D12） |

### 0.2 截图核对记录

- **图 1**（`23be144f-…png`，已核对）：管理端能力市场连接器 Tab 空列表态。同屏并存两个虚线缺省区——左上「新建插件」虚线卡（＋图标＋说明）与整行「暂无插件」虚线空态（插图＋说明＋刷新钮）。顶部为搜索框＋来源分段（全部/手动/SkillHub/魔搭/MCP/OpenAPI）＋状态分段（全部/草稿/已发布/已下架）。此即用户所述「出现多个缺省样式」的直接场景。
- **图 2**（`ef0a5b95-…png`，已核对）：技能在线编辑器。顶栏自左向右＝返回、标题「未命…」＋**标题旁铅笔**（红框标注）、草稿胶囊、已保存态、编辑/预览分段、**独立铅笔钮**、保存、发布；底部固定栏＝返回＋提示＋**保存草稿＋发布**。即「切编辑时出现多个编辑按钮」：标题改名铅笔、编辑信息铅笔、编辑/预览分段三者并存，且保存/发布在顶栏与底栏重复。

### 0.3 证据口径

下文代码证据均为仓库相对路径＋行号（2026-12-02 main 基线）。外部契约核实（第 1、6 项）单列 §9，附官方链接与核实日期。凡「缺失/无调用」结论均经全仓检索（含生产代码与测试）确认，非凭记忆。

---

## 1. 第 1 项：同步图标

### 1.1 现状（代码证据）

同步链路＝管理端触发 → 服务端网关拉取 → 转换落库 → 管理端/客户端展示。逐段图标处理：

| 段 | 证据 | 图标处理 |
|---|---|---|
| SkillHub 搜索/下载 | `uwork-server/src/main/java/com/uwork/server/catalog/service/SkillHubGateway.java:26,77,125` | 上游 `iconUrl` 显式忽略，`icon_key=null` |
| 魔搭技能搜索/下载 | `.../ModelScopeSkillGateway.java:80,122` | `icon_key=null`；上游实际有 `logo_url` 字段（§9.1 实证）但代码未读取 |
| 魔搭 MCP 搜索 | `.../ModelScopeMcpGateway.java:17-18` | `FromSiteIcon` 忽略，`icon_key=null` |
| 技能同步组包 | `.../CapabilitySyncService.java:196-203` | 以 `pkg.icon_key()`（null）组包；且只打包 SKILL.md（见 §4.1 资源丢失） |
| MCP 导入组包 | `.../McpImportService.java:306-309` | 魔搭来源传 `icon_key="modelscope"`（与技能侧不一致）；手动注册传 null |
| 图标键白名单 | `.../CapabilityIconRegistry.java:14` | 硬编码 `Set.of("skillhub","modelscope")`，无上传/扩充端点 |
| 上传扫描校验 | `.../ArtifactScanner.java:240-245` | `icon_key` 不在白名单即拒 `CAPABILITY_ICON_KEY_INVALID` |
| 管理端注册表 | `uwork-console/src/components/capabilityIconRegistry.tsx:2` | **空对象 `{}`**——与服务端白名单键集不一致，品牌键无资产 |
| 管理端卡片渲染 | `uwork-console/src/components/market/MarketIconTile.tsx:15-16` | 注册表查不到 → 回退名称首字符 |
| 客户端市场渲染 | `uwork-client/frontend/src/renderer/src/pages/Capabilities.tsx:11-18,36-38,127` | `MarketItem` 类型不含 `icon_key`/`capability_json`，首字符字形兜底 |

### 1.2 根因（缺陷类）

1. **网关层主动丢弃**：三个网关均把上游图标字段置 null（一轮铁律「上游 iconUrl/logo_url 一律忽略回退类型图标」的落地），但回退目标（本地注册表资产）从未建立。
2. **注册表有名无实**：服务端白名单仅 2 个品牌键、管理端注册表为空、客户端无注册表——三端不同源，品牌键即使写入也渲染不出。
3. **同步与导入图标口径不一致**：魔搭 MCP 写品牌键、技能侧全 null。

### 1.3 目标态

- 同步/导入时，服务端下载上游图标 → 落**本地图标资产存储** → 注册图标键 → 写入 `capability.json.icon_key`（随制品参与扫描与签名）。上游无图标或下载失败 → 不写 `icon_key`，展示端按统一兜底（D1）渲染，不静默伪造。
- 图标注册表三端同源：服务端为键与资产的唯一真源，管理端/客户端经同一资产读取面消费本地资产（机制见 D4）。
- 同步与导入图标口径一致；既有已同步能力可经重新同步或编辑信息（第 5 项）补图标。

### 1.4 范围边界

- **不做**：`icon_key` 存远程 URL（铁律）；客户端/管理端直连上游 CDN 取图（政务网不可达＋隐私边界）；从包内图标文件推断（抽样上游包均不含图标文件，§9.1，不可靠来源）。
- 图标下载失败不阻断同步主流程（逐项 warning，沿用同步逐项结果口径）。
- 不改 Ed25519 签名链与幂等链；图标作为包内文件自然纳入签名覆盖。

### 1.5 验收判据（Given-When-Then）

- **服务端**：Given 上游条目带有效图标字段，When 同步成功，Then 制品 `capability.json.icon_key` 命中本地注册表、资产可经资产读取面取回、扫描/签名通过；Given 上游图标缺失或下载失败，When 同步，Then 该项仍成功且 `icon_key` 缺省、结果带 warning。
- **管理端**：Given 已同步带图标能力，When 打开市场列表/详情/第三方目录，Then 渲染本地资产图标（非首字符、非破图）；Given 无图标能力，Then 按 D1 统一兜底。
- **客户端**：Given 已发布带图标能力，When 打开市场页，Then 渲染同一本地资产图标（与管理端同源）。

---

## 2. 第 2 项：缺省样式

### 2.1 现状（代码证据）

**现象 A：空态双虚线区同屏（图 1 主场景）**

- `uwork-console/src/domains/platform/capability/CapabilityPanel.tsx:166-191`：栅格恒渲染 `CapabilityNewCard`（虚线新建卡），列表为空时**追加** `MarketEmpty`（虚线整行空态）——两个虚线缺省区并存。
- `uwork-console/src/theme/market.css:518-526`（`.mk-new-card` 虚线）、`:691-700`（`.mk-empty` 虚线）。
- 筛选无结果与空目录两态已区分（`CapabilityPanel.tsx:177-191`），此点合规保留。

**现象 B：图标兜底多形态并存**

| 渲染点 | 兜底形态 | 证据 |
|---|---|---|
| 管理端市场卡/第三方目录/魔搭导入 | 名称首字符（文字图标） | `MarketIconTile.tsx:16`；消费方 `CapabilityCards.tsx:79`、`ExternalMarketModal.tsx:366`、`ModelscopeMcpImportModal.tsx:268` |
| 管理端 `CapabilityIcon`（类型图标） | 类型默认图标（Appstore/Thunderbolt/Api） | `CapabilityIcon.tsx:15-19`；**生产代码无消费方，仅测试引用**（全仓检索确认） |
| 管理端详情抽屉 | 不渲染图标 | `CapabilityDetailDrawer.tsx` 全文无 icon 渲染（检索零命中） |
| 客户端市场卡 | 名称首字符 | `Capabilities.tsx:36-38,127` |
| 客户端我的能力列表 | 类型默认图标 | `settings/CapabilitiesPage.tsx:33-37,90` |

**规格偏离**：[console-ui.md](console-ui.md) §7.4 与 UI-15 要求解析顺序 `icon_key → 已知发布者品牌图标 → 类型默认图标`、**无文字图标**；software-design §3.17「图标与来源」同口径。`MarketIconTile` 首字符兜底违反 UI-15；`CapabilityCards.tsx:78` 注释自定「icon_key → 名称首字符」与 §3.17 不一致；品牌图标层在代码中不存在。

### 2.2 根因（缺陷类）

1. 二轮 UI 重做引入 `MarketIconTile`（首字符）与既有 `CapabilityIcon`（类型图标）两套兜底，未收敛单源，且偏离已登记规格。
2. 空态设计未考虑「新建卡常驻」前提，空目录时新建卡与整行空态叠加。
3. 详情抽屉漏渲染图标（§7.4 要求详情显示图标）。

### 2.3 目标态

- 全平台能力图标兜底**单一形态、单一落点**（D1 裁决：推荐回归类型默认图标，符合 UI-15「无文字图标」）；解析顺序统一为 `icon_key → 品牌图标（若有资产）→ 类型默认图标`，三端一致。
- 空目录态不再出现两个虚线区（D2 裁决：推荐保留新建卡、空态收为栅格内一行弱提示；或合并为单卡）。
- 详情抽屉补图标渲染；加载/失败/空三态分离现状保留。

### 2.4 范围边界

- **不做**：远程图片兜底；文字图标（若 D1 选首字符则须先回写 console-ui §7.4/UI-15 与 software-design §3.17 改判，不得代码先行）。
- 不改筛选/URL 命名空间/排序等二轮已验收布局。
- 客户端市场页其余优化归第 7 项，本项只统一图标兜底与空态。

### 2.5 验收判据

- **管理端**：Given 空目录，When 打开任一 Tab，Then 同屏仅一个虚线缺省区（D2 形态）；Given 无图标能力，When 渲染卡片/目录/详情，Then 三处兜底形态一致且符合 D1；Given 筛选无结果，Then 仍显示「清除筛选」恢复动作。
- **客户端**：Given 无图标能力，When 渲染市场卡与我的能力行，Then 兜底形态与管理端一致（D1）。
- **规格**：UI-15 组件测试与三类卡片走查通过；`CapabilityIcon` 与 `MarketIconTile` 收敛后无平行兜底残留（检索断言）。

---

## 3. 第 3 项：删除

### 3.1 现状（代码证据）

- **服务端只有下架、没有删除**：`uwork-server/.../controller/CapabilityAdminController.java:130`（版本退役）、`:135`（能力下架 `status→retired`）；全控制器无 `DeleteMapping`（检索确认）。software-design §3.17 端点表亦无删除端点。
- **管理端只有下架/回滚**：`uwork-console/src/domains/platform/catalog/VersionActions.tsx:82-150`（`CapabilityActions`＝下架＋回滚），确认文案明示「不删除制品文件与版本记录（审计需要）」；无删除入口。
- 草稿版本删除仅为内部方法（上传同版本替换链路用），非用户面。
- **客户端卸载独立存在**：`uwork-client/backend/uwork_kernel/installer_core.py:141-172`（移备份位→写 `uninstalled`→回收）；但**不校验引用影响面**（`installer_core.py` 全文无 references 处理，检索确认；`references_json` 仅由 `installer_links.py` 插件组件链路写入），与 §3.18「内核校验引用影响面」不符；卸载也不清理云端启用偏好。

### 3.2 根因（缺口类）

一轮/二轮范围只覆盖「上架/下架/回滚」状态机，未提供物理删除；下架保留制品与版本（审计口径）使得误建/测试草稿无法清理，列表长期堆积。

### 3.3 目标态（语义待 D3 裁决）

推荐默认（两级删除）：

1. **草稿能力可物理删除**：无 published 版本的能力，删除＝删能力行＋草稿工作区＋draft 版本制品；有 published 版本者拒绝直接删除。
2. **已发布能力须先下架再删除**：删除＝删目录行＋版本行＋制品文件（审计日志保留删除事件）；**不触碰客户端已安装实体**（设备级目录独立，客户端卸载走自有链路）；云端启用偏好中的该 ID 由客户端读取时按「未安装/已失效」收敛（不静默装配）。
3. 删除入口＝卡片「···」/详情抽屉，危险操作经 ConfirmChange 二次确认，展示影响面（版本数/草稿/已安装提示）。

### 3.4 范围边界

- **不做**：批量删除（另期）；删除已安装客户端实体的远程指令（隐私与离线边界）；恢复已物理删除能力（回收站另期）。
- 版本不可变铁律不破坏：删除是整能力级操作，不是改已发布版本内容。
- 审计：删除写审计事件（元数据级，不含正文）。

### 3.5 验收判据

- **服务端**：Given 纯草稿能力，When DELETE，Then 能力行/草稿工作区/draft 制品清除、审计留痕；Given 有 published 版本，When 直接 DELETE，Then 拒绝（拟新增错误码，登记后定名）；Given 已下架能力，When DELETE，Then 目录与制品清除、市场不再返回。
- **管理端**：Given 可删除能力，When 点击删除，Then 二次确认展示影响面、成功后列表刷新；Given 不可删除，Then 入口置灰或点击给明确原因。
- **客户端**：Given 云端能力已删除但本机曾安装，When 读取市场/我的能力，Then 不崩溃、启用清单失效项按未安装收敛、不装配该能力。

---

## 4. 第 4 项：Skill 编辑

### 4.1 现状（代码证据）

**文件管理缺口**：

- 编辑器文件树只读选择：`uwork-console/src/domains/platform/capability/SkillEditorPage.tsx:453-465`（Tree 仅 onSelect）；全页无新建/上传/删除/重命名控件（检索确认）。
- 服务端端点**部分已存在**：`uwork-server/.../controller/CapabilitySkillDraftController.java:69-73`（POST 新建文件）、`:81-85`（DELETE 删除文件）、`:75-79`（PUT 保存）；均为**文本 content**（String），无 multipart 上传端点。
- 存储层二进制能力仅在导入路径：`.../SkillDraftStore.java:81`（`write(String)`）vs `:88`（`writeImported(byte[])`）；扩展名白名单 `:41`（含 png/jpg/svg）。
- 管理端 API 客户端缺新建/删除函数：`uwork-console/src/api/catalog.ts:431-543` 仅 createDraft/importZip/get/read/save/revert/publish。
- **同步丢资源（相邻缺陷）**：`CapabilitySyncService.java:196-203` 调 `CapabilityPackageBuilder.skill` 七参重载（`CapabilityPackageBuilder.java:30-40` → `extraFiles=Map.of()`），只打包 SKILL.md；上游包内 `references/`、`scripts/` 被丢弃（§9.1 抽样实证：multi-search-engine 包含 references＋scripts）。zip 导入则保留资源（`SkillDraftService.java:155-157` 逐文件 `writeImported`）。故同步技能在编辑器中「只有一个 SKILL.md 可编辑」。

**重复编辑按钮（图 2 已核对）**：

| 控件 | 位置 | 语义 |
|---|---|---|
| 标题旁铅笔 | `SkillEditorPage.tsx:337-352`（Typography editable） | 改展示名（PUT info） |
| 编辑/预览分段 | `:366-376` | Markdown 视图切换 |
| 独立铅笔钮 | `:377-387`（Tooltip「编辑信息」） | 打开 EditInfoModal（摘要/分类） |
| 顶栏保存/发布 | `:388-403` | 保存草稿/发布 |
| 底栏保存草稿/发布 | `:520-557` | 与顶栏**重复** |

### 4.2 根因

- 缺口：一轮 Task 17 只移植了「文件树＋Monaco＋保存/发布」，文件 CRUD 的服务端端点已建但管理端未接；上传通道（multipart/二进制）未建。
- 缺陷：二轮 L-B 加顶栏工具栏时未移除底栏动作，且标题改名与编辑信息两个铅笔入口语义重叠（改名 ⊂ 编辑信息）。

### 4.3 目标态

- 编辑器文件树支持：新建文件/文件夹、上传单个文件、上传文件夹（前端逐文件写入）、删除文件；重命名可选（D6 一并裁决）。
- 二进制文件（png/jpg/svg 等白名单内）经 multipart 单文件端点上传（D7 推荐），文本文件沿用现有 PUT；文件夹上传＝前端遍历逐文件调同一端点，剔除 `.DS_Store/__MACOSX/Thumbs.db`（沿用插件目录打包口径）。
- 动作条单落点（D6 推荐：保留底部固定栏保存/发布，顶栏移除保存/发布；标题改名并入编辑信息弹窗，顶栏仅留一个编辑信息入口＋编辑/预览分段）。
- 同步保留上游资源（D8 推荐：与 zip 导入同口径，逐文件落草稿工作区），使同步技能可编辑其 scripts/references。

### 4.4 范围边界

- **不做**：在线运行/调试脚本；Git 式版本对比； published 直接编辑（仍须先 revert，状态机不变）；白名单外文件类型。
- 路径安全与扩展名白名单沿用 `SkillDraftStore`（越界拒、`..` 拒）。
- 发布闸（扫描→签名→版本递增→清草稿）不变。

### 4.5 验收判据

- **管理端**：Given 草稿工作区，When 新建/上传单文件/上传文件夹/删除，Then 文件树即时反映、保存后发布制品含对应文件；Given 白名单外类型或越界路径，Then 拒绝并给原因；Given published 技能，When 进入编辑，Then 仍提示先生成草稿基线。
- **管理端（动作条）**：When 打开编辑器，Then 保存/发布仅一处（D6）、编辑信息入口仅一个；图 2 场景不再出现三个编辑类控件叠加。
- **服务端**：Given multipart 上传二进制文件，When 写入草稿，Then 字节无损（往返摘要一致）、白名单校验生效；Given 同步含资源上游包，When 同步成功，Then 草稿工作区含 SKILL.md 与资源文件（D8）。

---

## 5. 第 5 项：图标上传/编辑

### 5.1 现状（代码证据）

- 空白创建技能：`CapabilityCreateChooser.tsx:87` 直接 `createSkillDraft({})` 跳编辑器，无图标字段。
- 编辑信息弹窗：`EditInfoModal.tsx:112-137` 仅名称/摘要/分类，无图标。
- MCP 注册/编辑连接：`McpRegisterModal.tsx`、`ConnectorEditModal.tsx` 均无图标字段（检索确认）。
- 服务端无图标上传/存储端点（`CapabilityAdminController` 全量端点检索确认）；注册表硬编码（§1.1）；`PUT info` 仅 `display_name/summary/category_code`（software-design §3.17）。
- `icon_key` 目前只存在于版本级 `capability.json`，能力级无图标列。

### 5.2 根因（缺口类）

图标机制只设计了「键引用＋本地注册表」的消费面，未设计生产面（上传/存储/注册）；注册表静态硬编码无法容纳用户自定义图标。

### 5.3 目标态

- 提供图标上传（png/jpg/svg，尺寸/体积上限拟登记）→ 服务端本地资产存储 → 注册键 → 创建/编辑表单可选可改图标。与第 1 项共享同一资产存储与注册表机制（D4）。
- 图标变更载体（D5 推荐）：作为**能力级展示字段**（`PUT info` 扩展 `icon_key`），展示解析优先能力级、回退版本 manifest；上传制品时 `capability.json.icon_key` 仍按注册表校验。
- 空白创建技能/注册连接器/编辑信息三处入口均可设图标；未设时按 D1 兜底。

### 5.4 范围边界

- **不做**：远程 URL 图标（铁律）；图标在线裁剪/编辑（另期）；SVG 脚本执行（资产按图片渲染，禁内联 HTML）。
- 图标资产访问控制：市场消费面可读已发布能力图标；草稿图标仅运营可见（拟登记，随 D4）。
- 不改身份锚点（capability_id/kind/publisher 禁改）。

### 5.5 验收判据

- **管理端**：Given 创建/编辑表单，When 上传合法图标，Then 预览即时、保存后卡片/详情渲染该图标；Given 非法类型/超限，Then 拒绝并给原因。
- **服务端**：When 上传图标，Then 资产落本地存储、键入注册表、`PUT info` 可引用；Given 未注册键，When 上传制品引用，Then 仍拒 `CAPABILITY_ICON_KEY_INVALID`。
- **客户端**：Given 能力带自定义图标，When 市场/我的能力渲染，Then 经资产读取面取回本地资产（不直连外部）。

---

## 6. 第 6 项：MCP 注册表单

### 6.1 现状（代码证据）

- 表单字段：`McpRegisterModal.tsx:166,399`（transport 仅 stdio/http）；stdio＝command/args/env_keys（`:408-424`）；http＝url/header_keys（`:426-439`）；JSON 粘贴解析 `:55-114`（忽略社区 `type` 字段、密钥值丢弃）。
- 编辑连接：`ConnectorEditModal.tsx:36-37,50-57`（resetHeaders 开关开启才提交请求头声明）。
- 服务端 `connector.json` 生成：`McpImportService.java:202-206`（魔搭 stdio）、`:258-267`（手动）——`env_key_refs`/`headers_key_refs` 写为 **key_ref 字符串数组**（`keyRefs()` `:338-344` 返回 List）。
- **契约错配（缺陷，须修复）**：内核适配器要求 **name→key_ref 映射（dict）**——`uwork-client/backend/uwork_kernel/connector_directory.py:90-94`（非 dict 即拒 `CONNECTOR_MANIFEST_INVALID`）。software-design §3.10 登记口径亦为「环境变量/请求头名 → key_ref 映射」。当前服务端数组形态使导入/注册的连接器在内核扫描面必然失败。
- 认证语义缺失：无认证方式类型字段；header_keys 只有键名，无 header 名语义（Authorization vs X-API-Key）、无 scheme（Bearer 前缀）、无 isRequired/isSecret/description 元数据。

### 6.2 官方基线（穷举，核实日期 2026-12-02，详见 §9.2）

当前规范修订号 **2026-07-28（Final）**。传输与认证全部形态：

| 形态 | 性质 | 要点 |
|---|---|---|
| stdio | 规范定义（标准绑定） | 子进程标准流；凭证**从环境取**，SHOULD NOT 走 OAuth 流程 |
| Streamable HTTP | 规范定义（标准绑定） | 单端点 POST，响应 JSON 或请求级 SSE 流；2025-03-26 起取代旧 HTTP+SSE |
| 旧 HTTP+SSE | 历史传输（2024-11-05 定义，2025-03-26 被取代） | 最新标准绑定不含；registry schema 仍允许 `sse` 类型（遗留兼容） |
| 自定义传输 | 规范允许（MAY） | 须保留 JSON-RPC 与消息模式；本期不做 |
| 无认证 | 规范允许（Authorization OPTIONAL） | 公开服务器 |
| 静态 Bearer / 自定义 header | 业界惯例（registry `remotes[].headers[]`、社区 mcp.json） | RFC 6750 Bearer 用法；registry 携 name/description/isRequired/isSecret 元数据 |
| OAuth 2.1 | 规范定义（HTTP SHOULD） | RFC 9728 保护资源元数据 MUST；RFC 8414/OIDC 发现；客户端注册三机制（Client ID Metadata Documents/预注册/DCR〈已弃用〉）；stdio 不适用 |

内核官方承载（AgentScope 2.0.12，本地源码核实 §9.3）：`HttpMCPConfig` 按 URL 后缀自动区分 SSE/Streamable HTTP；`MCPClient.set_runtime_headers` 支持 Streamable HTTP 运行时凭证注入；stdio env 在进程spawn 时固定。

### 6.3 目标态

- 注册/编辑连接表单增**认证方式声明**（管理端只声明类型与元数据，**不配置凭证值**，铁律）：
  - `none`（无认证）；
  - `bearer`（Authorization: Bearer，键名→key_ref）；
  - `custom-header`（自定义 header 名＋可选前缀，键名→key_ref）；
  - `oauth2`（D9 推荐：本期置灰预留，说明「客户端授权流程另期」，避免声明无法履约的认证方式）。
- 每个凭证键携元数据：header/env 名、description、isRequired、isSecret（对齐 registry 业界惯例）；stdio 侧 env 键同口径。
- **修复 key_ref 形态**：`env_key_refs`/`headers_key_refs` 改为 name→key_ref 映射（与 §3.10 登记和内核契约一致），服务端生成与内核解析同锚（跨域一致性测试）。
- transport 命名维持 stdio/http 伞口径（内核已覆盖 Streamable HTTP/SSE 自动识别），表单补 URL 约定说明；不新增 sse 选项（遗留）。
- 魔搭 MCP 导入维持仅 stdio（上游虽有 `SSEServerConfig`/`StreamableHTTPServerConfig`，§9.1，远程导入另期）。

### 6.4 范围边界

- **不做**：管理端收集/存储/回显凭证值（铁律）；OAuth 2.1 客户端授权流程（内核无 OAuth 客户端，另期）；OpenAPI 导入（仍阻塞）；自定义传输。
- 认证声明随新版本制品落库（沿用编辑连接＝重声明口径），不新增「声明读写端点」。
- 既有已导入连接器经编辑连接重声明迁移到新形态（开发期未发布，不留双形态兼容）。

### 6.5 验收判据

- **管理端**：Given 注册表单，When 选 bearer/custom-header，Then 仅收键名与元数据、请求/响应零密钥值；When 选 oauth2，Then 置灰并说明另期；Given JSON 粘贴含密钥值，Then 值丢弃仅留键名。
- **服务端**：When 生成 connector.json，Then `env_key_refs`/`headers_key_refs` 为 name→key_ref 映射；Given 非法键名/形态，Then 拒 `CAPABILITY_CONNECTOR_CONFIG_INVALID`。
- **内核**：Given 新形态 connector.json，When 扫描，Then 解析成功（不再 `CONNECTOR_MANIFEST_INVALID`）；Given 旧数组形态，Then 拒（负例，开发期不兼容）。

---

## 7. 第 7 项：客户端市场 UI（需用户裁决）

### 7.1 现状（代码证据）

`uwork-client/frontend/src/renderer/src/pages/Capabilities.tsx`：

- 四列卡片网格（`theme/recipes.css:142-161` 响应式降列），市场 token 块已接入（`theme/tokens.css:53,74`）——二轮规格已落地部分。
- 图标＝首字符字形（`:36-38,127`）；chips＝类型/来源/已安装·可安装/组织未授权/版本（`:130-138`）。
- 详情抽屉仅摘要/发布者/版本三行（`:176-184`），无图标/来源许可/版本历史。
- 搜索＋类型分段（`:82-98`）；无分类/来源筛选；市场列表 `size=100` 无分页（`src/main/capabilities.ts:30`）。
- 安装状态仅「已安装/可安装」，无「可更新」；反馈用静态 `message`（`:2,67,70`），我的能力页卸载用静态 `Modal.confirm`（`settings/CapabilitiesPage.tsx:69`）——antd v6 静态方法不吃主题 context。
- 空态/错误态已分离（`:99-117`），合规保留。

### 7.2 可优化点候选（对照二轮规格与 client-ui §6.3）

| 候选 | 内容 | 建议 |
|---|---|---|
| a | 图标兜底与管理端统一（消费 icon_key＋本地资产） | 本期（依赖第 1/2 项） |
| b | 详情抽屉增补：图标/来源/许可/版本历史/制品摘要 | 本期 |
| c | 反馈主题化（静态 message/Modal.confirm → App.useApp hook） | 本期（对齐管理端 UI-13 口径） |
| d | 分页/懒加载（去掉 size=100 硬顶） | 本期成本低则做，否则另期 |
| e | 分类筛选（消费面列表需云端扩 category 参数，§3.17 消费面现仅 kind） | 另期（涉云端端点扩展） |
| f | 「可更新」状态与更新入口（已装版本 vs 最新发布版本） | 另期（client-ui §6.3 市场页不承载更新动作，须先定入口归属） |

### 7.3 目标态与边界

- 推荐本期范围＝a＋b＋c（＋d 若低成本），**需用户裁决**（D10）。
- **不做**：市场页承载停用/移除/检查更新动作（client-ui §6.3 已决：收敛到设置中心我的能力页）；远程图标；第二套主题。
- 我的能力页（`settings/CapabilitiesPage.tsx`）图标兜底随 D1 统一；启停/卸载入口现状保留。

### 7.4 验收判据

- **客户端**：Given 带图标能力，When 打开市场/详情，Then 渲染本地资产图标与增补详情字段；Given  mutation 失败，Then 反馈吃主题、展示原因（不静默）；Given 空目录/筛选无结果/加载失败，Then 三态分离现状保持。
- **走查**：亮暗×壁纸主题下市场页与我的能力页图标/卡片对比度达标（client-ui §10）。

---

## 8. 第 8 项：客户端全生命周期（装配链重点）

### 8.1 逐环节现状（Skill 与 MCP 连接器）

| 环节 | Skill | MCP 连接器 | 证据 |
|---|---|---|---|
| 安装（下载→验签→存储） | ✅ 主进程流式下载入 cache/→内核 install；Ed25519 fail-closed | ✅ 同链 | `src/main/capabilities.ts:40-75`；`installer_api.py:195-222`；`installer_guard.py`（CAPABILITY_SIGNATURE_REQUIRED） |
| 认证（凭证录入→钥匙串 key_ref） | 不适用 | ❌ **全链缺失**：无 secret_fetch IPC、无授权 UI、无 key_ref 存储；safeStorage 仅用于 BYOK 自定义模型 | `src/preload/index.ts:116-125`（无凭证通道）；`src/main/custom-models-ipc.ts:64-65`（safeStorage 仅 BYOK）；全仓检索无连接器授权界面 |
| 启用/停用 | ✅ 端点写云端单源＋本地缓存 | ✅ 同端点 | `capability_assembly.py:211-300`；`src/main/capabilities.ts:78-90` |
| LLM 装配·技能 | ⚠️ **仅启动时快照**：`skill_paths` 内核启动算一次；启动后安装/启用永不进种子集 | — | `app.py:225-237`；官方 `_local_workspace_manager.py:51,130-135`（快照）；官方 `_local_workspace.py:201`（initialize 播种） |
| LLM 装配·连接器 | — | ❌ **零接线**：`ConnectorDirectory.scan`/`build_clients` 无生产消费方；`default_mcps` 未传；`add_mcp` 无调用 | `connector_directory.py:117-184`（仅定义）；`app.py:236-238`（仅 basedir＋skill_paths）；全仓检索确认 |
| 装配撤销（停用/卸载） | ❌ `revoke_skill_copies` 零生产调用；`build_or_raise` 仅测试调用 | ❌ 无撤销 | `capability_assembly.py:70,151`（检索：生产无调用） |
| 凭证运行时注入 | — | ❌ `secret_fetch` 参数存在但无实现；官方 `set_runtime_headers` 可用未接 | `connector_directory.py:141-151`；官方 `_mcp_client.py`（set_runtime_headers） |
| 卸载 | ⚠️ 磁盘＋台账 ✅；不校验引用、不清启用偏好、不撤销装配 | ⚠️ 同 | `installer_core.py:141-172`；`installer_api.py:224-234` |
| 契约形态 | ✅ | ❌ key_ref 数组 vs dict 错配（§6.1） | `McpImportService.java:338-344` vs `connector_directory.py:90-94` |

**装配时机结论**：技能种子＝内核启动快照（官方 manager 构造时捕获 `skill_paths`，TTL 驱逐重建仍用旧快照）；「启停下一轮生效」（`capability_assembly.py:288`、§3.18 登记）**未兑现**——启动后安装/启用/停用均须重启内核才反映；连接器工具从不进入 LLM 工具集。

### 8.2 根因

1. 装配输入只在启动构造一次，无运行时增量装配/撤销接线（官方 `add_skill`/`remove_skill`/`add_mcp` 公开面存在但未用）。
2. 连接器适配器为「死代码」：扫描/构造/注入三段均无生产消费方。
3. 钥匙串桥（主进程 secret_fetch＋授权 UI＋内核注入）整段未建（登记 blocker，console-ui §12）。
4. 服务端 key_ref 形态偏离登记契约。
5. 卸载缺引用影响面校验与偏好清理。

### 8.3 目标态（分两段，D11/D12 裁决）

**C1 契约修复＋装配接线（推荐先行）**：

- key_ref 映射形态修复（§6.3，服务端＋内核同锚）。
- 运行时增量装配：安装/启用后经官方公开面把合格能力注入既有工作区（技能 `add_skill`、连接器 `add_mcp`），停用/卸载经 `remove_skill`/移除 MCP 撤销副本，兑现「下一轮生效」；启动快照仍作新工作区播种面。装配前校验（`build_or_raise`）接入生产路径。
- 连接器装配接线：`ConnectorDirectory.scan` → `build_clients` → `default_mcps`（新工作区）＋`add_mcp`（既有工作区），按启用∩安装∩策略交集逐能力构造。
- 卸载补引用影响面校验（§3.9/§3.18）＋启用偏好失效收敛。

**C2 钥匙串桥＋授权 UI**：

- 主进程凭证存储（D12 推荐 safeStorage，OS 级加密，BYOK 先例；按 account＋device＋key_ref 隔离）＋ preload 白名单通道＋内核 `secret_fetch` 注入。
- 我的能力页连接器授权界面：只展示键名/用途/状态（missing/configured/invalid）与更新时间，**永不回显值**（§3.10）；录入/轮换/撤销。
- http 连接器凭证经 `set_runtime_headers` 运行时注入（Streamable HTTP）；stdio 凭证更新触发进程重建（env spawn 固定）。
- 缺授权调用返回 `CONNECTOR_AUTHORIZATION_MISSING`，不静默降级（§3.10）。

### 8.4 范围边界

- **不做**：OAuth 2.1 客户端流程（另期，§6）；云端保管凭证（铁律）；自研平行装配通道（官方公开面优先，AGENTS.md）；monkeypatch/私有模块（GUARDRAIL-14）。
- 沙箱后端种子模板无公开移除面的边界如实披露（`capability_assembly.py:11-13`），不虚构全模式撤销。
- 插件安装七步/软链接/中断恢复现状不在本项改动（已验收）。

### 8.5 验收判据

- **内核（C1）**：Given 内核运行中，When 安装并启用一个技能，Then 下一轮会话可调用该技能（不重启）；When 停用，Then 下一轮不可调用且既有副本撤销（本地模式红验）；Given 连接器新形态清单，When 启用，Then MCP 工具进入工具集可调用。
- **内核（C2）**：Given 需授权连接器，When 未授权调用，Then `CONNECTOR_AUTHORIZATION_MISSING`；When 授权后，Then 调用成功且目录/日志零凭证明文（扫描断言）；When 撤销，Then 回到 missing。
- **客户端**：Given 我的能力页连接器，When 打开授权，Then 只见键名/状态、录入走安全存储；Given 卸载被引用能力，Then 确认展示影响面。
- **跨域**：服务端生成与内核解析 key_ref 形态一致性测试共锚（直调真实接口，ADR-022）。

---

## 9. 外部核实记录（核实日期 2026-12-02）

### 9.1 上游图标字段与包内形态（curl 实证，免鉴权只读）

| 上游 | 接口 | 图标字段（机器可读） | 形态 |
|---|---|---|---|
| SkillHub | `GET https://api.skillhub.cn/api/skills?page=1&order=desc&sortBy=score&size=20` | `iconUrl`（条目键集含 iconUrl；值如 `https://skillhub-1388575217.cos.accelerate.myqcloud.com/skill-icons/uploads/…png`，部分为 null） | 独立 CDN 资源 |
| 魔搭技能 | `GET https://modelscope.cn/openapi/v1/skills?page_size=20&page_number=1` | `logo_url`（值如 `https://resources.modelscope.cn/skill-cover/…png`，部分为空串） | 独立 CDN 资源 |
| 魔搭 MCP | `PUT https://modelscope.cn/api/v1/dolphin/mcpServers`（body PageSize/PageNumber/Query/Criterion） | `FromSiteIcon`（值如 `https://resources.modelscope.cn/mcp-server-cover/…png`，部分为空串）；条目另含 `SSEServerConfig`/`StreamableHTTPServerConfig`/`SupportedDeployTransportType` | 独立 CDN 资源 |

**包内图标抽样（均不含图标文件）**：

- SkillHub `multi-search-engine`（`GET /api/v1/download?slug=…&source=dsh`）：包内＝SKILL.md、references/engines.md、references/operators.md、scripts/multi_search.py、_meta.json；`_meta.json`＝{ownerId,slug,version,publishedAt}，无图标。
- SkillHub `dev-god`：包内＝SKILL.md＋agents/＋大量 references/，无图标文件。
- 魔搭 `@anthropics/skill-creator`（`https://www.modelscope.cn/skills/@anthropics/skill-creator/archive/zip/master`）：剥包装目录后＝SKILL.md＋agents/＋assets/＋references/＋scripts/，无图标文件。

**三形态可行性结论**：① 接口字段——三上游均有机器可读图标字段，**可行**，但为远程 URL，须下载落本地注册表后以键引用（铁律）；② 包内文件——抽样均不含，**不可靠**，不作主来源；③ CDN URL 直引——**违反铁律**且政务网不可达，不做。

### 9.2 MCP 官方规范（唯一基线）

| 项 | 结论 | 来源（核实 2026-12-02） |
|---|---|---|
| 当前修订号 | **2026-07-28（Final）**；修订列表含 2024-11-05/2025-03-26/2025-06-18/2025-11-25/2026-07-28/2026-11-18（后者状态未单独核实） | https://modelcontextprotocol.io/specification/versioning （页面原文「The current protocol version is 2026-07-28」） |
| 标准传输 | stdio＋Streamable HTTP；自定义传输 MAY | https://modelcontextprotocol.io/specification/2026-07-28/basic/transports |
| 旧 HTTP+SSE | 2025-03-26 起被 Streamable HTTP 取代 | https://raw.githubusercontent.com/modelcontextprotocol/modelcontextprotocol/main/docs/specification/2025-03-26/changelog.mdx （原文「Replaced the previous HTTP+SSE transport…」） |
| 认证 | OPTIONAL；HTTP SHOULD OAuth 2.1；stdio SHOULD NOT 走 OAuth、凭证从环境取；RFC 9728 MUST、RFC 8414/OIDC 发现、客户端注册三机制（DCR 已弃用） | https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization |
| registry server.json | `remotes[].type`∈{streamable-http, sse}；`remotes[].headers[]` 与 `packages[].environmentVariables[]` 携 name/description/isRequired/isSecret/default/choices；schema 2025-12-11 | https://github.com/modelcontextprotocol/registry/blob/main/docs/reference/server-json/generic-server-json.md |

注：弃用特性登记页（deprecated-features）本次抓取超时未核，SSE 弃用结论以 2025-03-26 changelog 原文为据。

### 9.3 官方 AgentScope 2.0.12 可用面（本地钉版源码核实）

- `LocalWorkspaceManager(basedir, default_mcps, skill_paths, ttl)`：`skill_paths`/`default_mcps` 构造时捕获；cache miss 重建工作区用同一快照（`.venv/.../agentscope/app/workspace_manager/_local_workspace_manager.py:51,130-135`）。
- `LocalWorkspace.initialize` 播种技能（`workspace/_local_workspace.py:201`）；公开 `add_skill`（:774）/`remove_skill`（:972）；`skill_paths` 不重播种、`default_mcps` 重播种（:435）。
- `StdioMCPConfig(command,args,env,cwd)`/`HttpMCPConfig(url,headers,timeout)`（`mcp/_config.py`）；`MCPClient` 按 URL 后缀区分 SSE/Streamable HTTP；公开 `set_runtime_headers`（Streamable HTTP 运行时替换请求头，不重连）。

---

## 10. 待裁决项清单（推荐默认值＋影响）

| # | 决策 | 推荐默认 | 影响 |
|---|---|---|---|
| D1 | 图标兜底统一形态 | **类型默认图标**（回归 console-ui §7.4/UI-15「无文字图标」） | 选首字符则须先改判 UI-15/§3.17 并三端统一；默认值零规格变更 |
| D2 | 空态与新建卡布局 | **保留新建卡，空态收为栅格内一行弱提示**（去整行虚线区） | 消除图 1 双虚线区；若选合并单卡则新建入口语义并入空态 |
| D3 | 删除语义 | **草稿可物理删；已发布须先下架再删；删除不动客户端实体** | 兼顾清理与审计/离线边界；若选「一律软删」则列表堆积问题不解 |
| D4 | 图标资产存储与注册表 | **服务端本地资产存储＋动态注册表，三端经同一资产读取面消费** | 第 1/5 项共享基础设施；若选前端打包资产则无法容纳用户上传与同步图标 |
| D5 | 图标变更载体 | **能力级展示字段（PUT info 扩展 icon_key）** | 改图标不必发新版；若选版本级则每次改图标须走发布闸 |
| D6 | 编辑器动作条与入口 | **保留底部固定栏保存/发布；顶栏去保存/发布；标题改名并入编辑信息（单入口）** | 消除图 2 重复；若保留顶栏动作则须去底栏，二选一 |
| D7 | 草稿二进制上传通道 | **新增 multipart 单文件端点（复用白名单）；文件夹＝前端逐文件** | 二进制无损；若选 base64 文本通道则体积膨胀且易错 |
| D8 | 同步保留上游资源 | **保留（与 zip 导入同口径）** | 同步技能可编辑 scripts/references；若不做则同步技能仍单文件（第 4 项体验受限） |
| D9 | MCP 认证声明范围 | **本期 none/bearer/custom-header＋键元数据；oauth2 置灰预留** | 不声明无法履约的认证；若本期实现 OAuth 客户端流程则范围显著扩大（另期推荐） |
| D10 | 客户端 UI 本期范围 | **a 图标统一＋b 详情增补＋c 反馈主题化（＋d 分页若低成本）** | e 分类筛选/f 更新检测另期（涉云端端点与入口归属裁决） |
| D11 | 装配生效口径 | **运行时增量装配＋撤销接线，兑现「下一轮生效」** | 修复启动快照断链；若选「重启生效」则须改判 §3.18 登记语义并如实披露 |
| D12 | 钥匙串载体 | **主进程 safeStorage（OS 级加密，BYOK 先例），按 account＋device＋key_ref 隔离** | 与 §3.10「OS 钥匙串」口径一致（Electron 官方承载）；OS 原生钥匙串条目为演进位；载体口径回写 §3.10 |

**与铁律冲突项**：无。第 1 项「同步图标」已按铁律求解为「下载落本地注册表＋键引用」，不存远程 URL；第 6 项认证声明不配置凭证，与凭证红线一致。

---

## 11. 分组与优先级建议（泳道亲和，非实施计划）

| 组 | 覆盖项 | 理由与依赖 |
|---|---|---|
| A 图标基础设施 | 1＋5＋2（图标部分） | 共享资产存储/注册表/三端消费（D4/D5）；一次建成三处受益 |
| B 管理端市场交互 | 2（空态）＋3＋4＋6（表单） | console 为主＋服务端端点；同属市场页/编辑器/弹窗落点，宜同泳道串行 |
| C 客户端装配链 | 8 | 内核＋主进程＋渲染层；建议拆 C1（契约修复＋装配接线）与 C2（钥匙串桥＋授权 UI）两段 |
| D 客户端市场 UI | 7＋2（客户端图标） | 渲染层；依赖组 A 图标口径与 D1 |

**优先级建议**：C1 ＞ A ＞ B ／ C2 ＞ D。

- C1 最先：key_ref 形态错配是硬缺陷（导入连接器在内核必然失败），且装配断链使「安装即可用」不成立，属功能性阻断。
- A 次之：图标机制是 1/5/2/7 的共同前置。
- B 与 C2 并行：B 偏管理端体验，C2 偏客户端授权闭环，落点不重叠。
- D 最后：纯呈现优化，依赖 A/D1。
- **同落点约束**：第 6 项 key_ref 形态修复与第 8 项 C1 契约修复是同一落点（服务端生成＋内核解析），须同泳道或严格串行，避免双改冲突。

---

## 12. 登记回写清单（拍板后执行，只列清单不展开）

- **software-design.md**：§3.17 端点表（能力删除、图标上传/资产读取、草稿 multipart 单文件、PUT info 扩展 icon_key、MCP 认证声明字段）；§2.6/§2.7.1（图标资产存储与注册表演进、能力级 icon_key 列，新增迁移顺延）；§3.10（key_ref 映射形态纠错＋钥匙串载体口径）；§3.18（装配生效语义、卸载引用校验）；§3.17 错误码表（删除前置拒绝等拟新增码）；§3.3.1（同步资源保留口径）。
- **console-ui.md**：§7.4（图标解析单源、空态布局、编辑器动作条单落点、删除入口、MCP 认证声明面）；§6 `CapabilityIcon`/`MarketIconTile` 收敛；UI-15 判据随 D1。
- **client-ui.md**：§5 我的能力、§6.3 市场页（图标统一、详情增补、反馈主题化）；市场 token 块如有新增。
- **三端故事 GWT**：platform.md US-PLT-02/03（删除/图标/编辑器/MCP 声明判据）；client.md US-CLI-35~41（装配下一轮生效、授权三态、卸载影响面判据）。
- **design/README.md**：§0 设计正文表登记本文。
- **glossary.md**：无新增（若裁决引入新术语先登记再使用）。