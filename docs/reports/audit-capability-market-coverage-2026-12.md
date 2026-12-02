# 能力市场八项完善逐项需求覆盖审计（2026-12）

> 类型：审计｜基线：main @ `4dcece9`（C1/A/B/C2/D/stdio/D10a 已合入，工作树干净）｜方法：以需求 GWT 为准逐条追代码与用户可见行为，不接受泳道自报摘要
> 需求真源：[capability-market-enhancement-2026-12.md](../design/capability-market-enhancement-2026-12.md)（§1–§8 目标态/GWT、§10 D1–D12、§11 分组）；计划：[capability-market-enhancement-2026-12.md](../plans/capability-market-enhancement-2026-12.md)；设计：software-design §3.17/§3.18、console-ui §6/§7.4/UI-15、client-ui §5/§6.3
> 取证口径：仓库相对路径:行＋符号；测试/IT 区分「本审计亲跑」与「引用存在未亲跑」；已披露边界逐项核实，**未走查不等于已通过**。

## 0 总结表

| # | 需求 | 状态 | 关键缺口（详见逐项） |
|---|---|---|---|
| 1 | 同步图标 | 已实现 | 无（孤儿图标回收为披露边界，非本项范围） |
| 2 | 缺省样式 | **部分实现** | G1 我的能力页图标仅类型图标、未消费 icon_key/资产（D1 三端一致未完全落地）；G3 死组件/陈旧注释清理 |
| 3 | 删除 | 已实现 | 无（制品删除失败 warning＋另行对账为披露口径） |
| 4 | Skill 编辑 | 已实现 | 无 |
| 5 | 图标上传/编辑 | 已实现 | 无 |
| 6 | MCP 注册 | 已实现 | 无 |
| 7 | 客户端 UI | **部分实现** | G2 D10d 分页未实施（size=100 硬顶），未见「低成本」判定留痕；a/b/c 已实现 |
| 8 | 全生命周期 | 已实现 | 无功能缺口；G5–G8 为披露边界/待走查 |

**计数：已实现 6 ／ 部分实现 2 ／ 未实现 0。**

**关键缺口清单（不粉饰）**：

- **G1（真缺口·本期范围）**：客户端设置中心「我的能力」列表图标恒为类型图标（`KIND_ICON`），不读 `icon_key`/资产 → 自定义图标能力在市场页/管理端显示资产图标、在我的能力页显示类型图标，跨页不一致；D1「解析顺序三端一致」未在该页落地。
- **G2（范围待确认）**：D10d 分页未实施，市场列表仍 `size=100` 硬顶；需求口径为「低成本否则另期」，但无成本判定/另期裁定留痕，当前按另期披露、待负责人确认。
- **G3（清理类·非用户可见）**：`MarketEmpty.tsx` 已无消费方（死组件）、`market.css .mk-empty*` 残留、`SkillEditorPage.tsx:392` 注释仍提顶栏保存/发布（实际已无）。
- **G4（披露边界·非八项范围）**：能力删除不回收图标资产（孤儿图标），无回收端点/对账。
- **G5（待走查）**：管理端三 Tab/弹窗/编辑器与客户端市场/我的能力的浏览器×亮暗×壁纸、真机授权/stdio 走查未补；本审计以代码+定向测试为据，**视觉/真机未验证**。
- **G6（披露边界）**：未注 `kernel_base_url` 的构造面 stdio 凭证仍 fail-closed（`CONNECTOR_SECRET_INJECTION_UNSUPPORTED`）；产品装配面（cli 注地址）已走启动器。退役条件保留。
- **G7（披露边界）**：授权三态 `invalid` 仅判「本机密文存在但不可读」；跨设备不传播 invalid（他机未授权仍 missing）。
- **G8（披露边界·已登记恢复条件）**：LRU 淘汰重建工作区后 `.mcp` 含已消费 spawn 令牌，官方重连 skip/失败；靠弱引用首见集合 `ensure_session` 重播种新令牌恢复（同名先 remove 再 add），重启经 bootstrap 重签。

## 1 需求1 同步图标 — 已实现

- **代码证据**：上游图标取址 `SkillHubGateway.java:129 iconUrl()`、`ModelScopeSkillGateway.java:124 iconUrl()`、`ModelScopeMcpGateway.java:90 iconUrl()`（FromSiteIcon）；技能同步下载落注册表 `CapabilitySyncService.java:205 syncIcon→:291`（缺失/失败仅 warning `:296,300,304`，不阻断 `:248`）；MCP 导入下载 `McpImportService.java:237 gateway.iconUrl(publisher)`；资源保留 `CapabilitySyncService.java:207 syncResources`；能力级＋版本 icon_key 同写 `:219,227,271-286`；注册表/资产 `CapabilityIconService.java:54 upload`＋`CapabilityIconRegistry`（动态表）；管理端取资产 `capabilityIconRegistry.tsx:23 loadCapabilityIcon`→`api/catalog.ts:615 fetchCapabilityIconObjectUrl`；客户端桥 `main/capabilities.ts:63-81 capabilities:iconDataUrl`（GET capability-icons→base64 dataUrl）＋`Capabilities.tsx:40 capabilityIconKey`（能力级→版本）。
- **测试/IT**：`CapabilitySyncServiceTest`、`CapabilityIconServiceTest`、`ModelScopeMcpGatewayTest`（引用存在，本审计未亲跑）。
- **GWT（§1.5）**：服务端同步成功写 icon_key＋资产可取回✓；图标缺失/失败 warning 不阻断✓；管理端/客户端渲染本地资产✓（代码面；视觉走查待补 G5）。
- **缺口**：无本项缺口；孤儿图标回收见 G4（非本项范围）。
- **建议**：补浏览器走查确认三端同源渲染；孤儿图标回收另立清理项。

## 2 需求2 缺省样式 — 部分实现

- **代码证据**：空态 D2 `CapabilityPanel.tsx:177-199`（栅格内一行弱提示，保留新建卡 `:167`，不叠整行虚线区）→ 图1 双虚线区消除✓；`MarketIconTile` 物理删除（`components/market/` 无该文件）＋检索断言 `CapabilityIcon.test.tsx:92-94`✓；单源 `CapabilityIcon.tsx:32`（类型默认兜底、无文字图标）消费于 `CapabilityCards.tsx:80`、`CapabilityDetailDrawer.tsx:48`、`ExternalMarketModal.tsx:367`、`ModelscopeMcpImportModal.tsx:269`✓；客户端市场 `Capabilities.tsx:92 CapabilityIconMark`（资产＋类型兜底）✓。
- **真缺口 G1**：`settings/CapabilitiesPage.tsx:140 icon: KIND_ICON[row.kind]` 恒类型图标，未消费 icon_key/资产（`:137` 注释仅称「兜底同源」）→ 有自定义图标的能力在该页与管理端/市场不一致；D1 解析顺序（icon_key→品牌→类型）未在该页落地。
- **测试/IT**：`CapabilityIcon.test.tsx`（单源/兜底/MarketIconTile 删除断言）、`CapabilityPanel.test.tsx`（引用存在未亲跑）。
- **GWT（§2.5）**：管理端空态单虚线区✓、兜底单源✓；客户端「兜底形态一致」✓ 但「有图标能力三端一致」✗（G1）。
- **缺口是否本期批准**：G1 属本期 D1 范围（真缺口）；G3 清理类非用户可见。
- **建议**：我的能力页接资产图标桥（复用 D10a `iconDataUrl`）＋类型兜底；删除死组件 MarketEmpty/残留 css/陈旧注释。

## 3 需求3 删除 — 已实现

- **代码证据**：端点 `CapabilityAdminController.java:144 @DeleteMapping("/capabilities/{id}")`；语义 `CapabilityAdminService.java:327 deleteCapability`（published 拒 409 `:329-333`；draft/retired 物理删＝版本行＋能力行 `:337-338`＋制品 `:344`＋草稿工作区 `:350`；审计元数据级 `:354+`；制品失败 warning 不阻断行删除）；管理端入口 `CapabilityCards.tsx:130-142`（published 禁用＋「须先下架」说明；ConfirmChange 二次确认）；客户端已装实体不动＋偏好收敛 `installer_api.py:160 drop_cached_enabled`、`capability_assembly.py:350-356`（读取面收敛失效 ID）。
- **测试/IT**：`CapabilityAdminServiceTest.java:134-177`（draft 删/retired 删/published 拒）、`CapabilityAdminIT.java:460-470`（409 码）、`CapabilityCards.test.tsx:54-71`（引用存在；server 两例本审计未亲跑）。
- **GWT（§3.5）**：草稿物理删✓、published 拒✓、retired 后删✓、审计✓、入口＋影响面✓、客户端实体不动/偏好收敛✓。
- **缺口**：无；制品删除失败 warning＋另行对账为披露口径（孤儿制品对账另期）。
- **建议**：补管理端删除浏览器走查。

## 4 需求4 Skill 编辑 — 已实现

- **代码证据**：文件管理 `SkillEditorPage.tsx:182,264,511-518`（新建文件/文件夹）、上传单文件/文件夹（前端逐文件）、删除 `:578-580`；multipart 端点 `CapabilitySkillDraftController.java:88-93`→`SkillDraftService.java:222 uploadFile`（字节无损写工作区、白名单/越界复用）；动作条单落点 D6：顶栏 `:392-461` 仅返回/标题/状态/编辑预览/单编辑信息入口（**无保存/发布**、标题不可编辑＝改名并入 EditInfoModal），保存/发布仅底栏 `:620-655`；同步资源保留 `CapabilitySyncService.java:207`。
- **测试/IT**：`SkillEditorPage.test.tsx:115-123`（删除入口/SKILL.md 不删）、`SkillDraftServiceTest`/`SkillDraftStoreTest`（字节无损/白名单）、`CapabilitySyncServiceTest`（资源保留）（引用存在未亲跑）。
- **GWT（§4.5）**：新建/上传单文件/文件夹/删除✓、二进制无损✓、动作条单落点✓、同步资源保留✓、published 先 revert✓（`:478`）。
- **缺口**：无（G3 陈旧注释清理类）。
- **建议**：补编辑器浏览器走查（文件夹上传/二进制往返）。

## 5 需求5 图标上传/编辑 — 已实现

- **代码证据**：入口 `CapabilityCreateChooser.tsx:231`、`EditInfoModal.tsx:141`、`McpRegisterModal.tsx:563`（CapabilityIconPicker）；上传 `CapabilityIconPicker.tsx:30 uploadCapabilityIcon`→`CapabilityIconController.java:45`→`CapabilityIconService.java:54`（512KB/1024px/SVG 活动内容拒）；能力级 icon_key `PUT info`（§3.17 登记＋CapabilityAdminService info）。
- **测试/IT**：`CapabilityIconServiceTest`、`api/__tests__/catalog.test.ts:55,75`（引用存在未亲跑）。
- **GWT（§5.5）**：三入口上传/选择✓、非法拒✓、PUT info icon_key✓、客户端经读取面✓。
- **缺口**：无。
- **建议**：补上传/编辑走查。

## 6 需求6 MCP 注册 — 已实现

- **代码证据**：认证声明 `McpImportService.java:41 AUTH_TYPES={none,bearer,custom-header}`、oauth2 拒 `:158-160`、键元数据 `:319,406-458`（bearer 单键 Authorization+Bearer 前缀、custom-header ≥1 键、none 不得声明键）；key_ref dict `:464 keyRefMap`（name→key_ref）×内核 `connector_directory.py:104-109`（数组拒 CONNECTOR_MANIFEST_INVALID）；console `McpRegisterModal.tsx:536-538`（Bearer/自定义头/OAuth2 置灰）；零凭证值（服务端只收键名、console parse 丢值）。
- **测试/IT**：`McpImportServiceTest`、`test_connector_directory.py:104-127`（数组负例）、`mcpJson.test.ts`（引用存在；kernel 数组负例含于本审计亲跑 44 例）。
- **GWT（§6.5）**：三类声明＋oauth2 置灰✓、元数据✓、dict 共锚✓、数组负例拒✓、零凭证值✓。
- **缺口**：无。
- **建议**：补注册表单走查（bearer/custom-header/JSON 粘贴丢值）。

## 7 需求7 客户端 UI — 部分实现（本期 a/b/c 已实现；d 另期待确认）

- **代码证据**：D10a 资产图标桥真渲染 `main/capabilities.ts:63-81`（登录态取资产→dataUrl）＋`Capabilities.tsx:48-90`（缓存/useIconDataUrl）＋`:92 CapabilityIconMark`（资产＋类型兜底）✓；详情增补 `:267-310 CapabilityDetail`（图标/摘要/来源/版本历史）✓；反馈主题化 `:129 AntdApp.useApp()`✓（D10c）。
- **真缺口 G2**：分页未实施——`main/capabilities.ts:53` 仍 `size=100`、无 page UI；需求 D10d「低成本否则另期」无判定留痕。
- **测试/IT**：客户端组件测试引用存在（本审计未亲跑）；D10a 合入 `d280e1c`/`4dcece9`。
- **GWT（§7.4）**：图标统一✓、详情增补✓、反馈主题化✓、三态分离✓；分页✗（G2）。
- **缺口是否本期批准**：a/b/c 本期已实现；d 为条件项，未实施且无另期裁定留痕 → 待负责人确认（不计为缺陷，计为范围待确认）。
- **建议**：负责人裁定 d 本期补（消费面已支持分页，成本低）或正式另期留痕；补亮暗×壁纸走查。

## 8 需求8 全生命周期 — 已实现（含披露边界）

- **安装/验签**：`main/capabilities.ts:40-75`（下载→cache→内核 install＋X-UWork-Signature 透传）；`installer_guard` fail-closed（CAPABILITY_SIGNATURE_REQUIRED，前序已验）。
- **卸载引用校验/偏好收敛**：`installer_api.py:137-148 uninstall_impact_view`（references_json plugin/expert 引用）＋`:287` 卸载前影响面＋`:293 runtime.apply_disabled` 撤销装配＋`:160 drop_cached_enabled` 偏好收敛。
- **认证三态**：`connector-secrets-store.ts:123-144 mergeSecretStatus`（configured/missing/invalid＝本机密文不可读）；`settings/CapabilitiesPage.tsx:66-72,133,176`（三态展示＋授权入口）；主进程 safeStorage `connector-secrets-store.ts:104-117`（D12）。
- **启停/运行时增量装配（下一轮生效，非启动快照）**：`capability_assembly.py:45 LiveSeedList`＋`:161 RuntimeAssembly`（apply_enabled `:189` add_skill 逐分区／apply_disabled `:207` remove_skill 撤销）＋启停端点接 runtime `:377-379`；`app.py:233,252-254`（活列表交管理器）＋`:200-201` 每轮首见会话 `ensure_session`；连接器进 LLM 工具集 `connector_runtime.py:3-4`（default_mcps 活列表＋add_mcp/remove_mcp）。
- **stdio spawn-env 零明文/更新重建**：`connector_launcher.py:35-37`（令牌 120s/票据 60s）＋`:104-114`（启动器 args：kernel-url/ticket/capability-id/spawn-token，env 恒空）＋`:162-176`（spawn-env 消费即失效）＋`:226 execvpe`；`connector_runtime.py:7-9,176-191`（stdio 凭证不进模板、按会话播种；refresh_existing 撤旧令牌＋remove/add 重建取新 env）；构造面 fail-closed `connector_launcher.py:122`＋`connector_runtime.py:112`（G6）。
- **测试/IT（本审计亲跑）**：`uv run pytest tests/test_connector_launcher.py tests/test_connector_secrets.py tests/test_capability_assembly.py tests/test_connector_directory.py -q` → **44 passed**（含零明文/重放拒/数组负例/增量装配/撤销）。
- **GWT（§8.5）**：安装/验签✓、卸载影响面＋撤销＋收敛✓、三态✓、下一轮生效✓（代码+定向测试）、连接器进工具集✓、stdio 零明文/更新重建✓（定向测试；真机走查待补 G5）。
- **缺口**：无功能缺口；G6/G7/G8 为披露边界（已登记恢复/退役条件）。
- **建议**：补真机 stdio 授权/轮换/卸载走查与 LRU 淘汰重连负例走查。

## 9 D1–D12 逐项核对

| 裁决 | 落地 | 证据/边界 |
|---|---|---|
| D1 类型默认兜底 | **部分** | 管理端/市场单源✓；我的能力页仅类型图标未消费资产（G1） |
| D2 空态一行弱提示 | ✓ | CapabilityPanel:177-199 |
| D3 删除两级 | ✓ | CapabilityAdminService:327 |
| D4 服务端资产＋动态注册表 | ✓ | CapabilityIconService/Registry＋三端读取面 |
| D5 能力级 icon_key | ✓ | PUT info＋展示解析能力级优先 |
| D6 动作条单落点 | ✓ | SkillEditorPage 顶栏无保存/发布、底栏单落点 |
| D7 multipart 单文件 | ✓ | draft/files/upload＋文件夹逐文件 |
| D8 同步资源保留 | ✓ | CapabilitySyncService:207 |
| D9 三类认证＋oauth2 置灰 | ✓ | McpImportService:41,158＋McpRegisterModal:538 |
| D10 客户端 a/b/c | **部分** | a/b/c✓；d 分页未实施（G2 待确认）；e/f 另期✓ |
| D11 运行时增量＋撤销 | ✓ | RuntimeAssembly＋LiveSeedList＋ensure_session |
| D12 safeStorage | ✓ | connector-secrets-store（account+device+key_ref） |

## 10 已披露边界核实

| 边界 | 核实 | 结论 |
|---|---|---|
| CONNECTOR_SECRET_INJECTION_UNSUPPORTED 构造面兜底 | connector_launcher:122／connector_runtime:112 | 真实存在，仅未注 kernel_base_url 面；产品面已走启动器（G6） |
| .mcp args 60s 票据＋kernel-url | connector_launcher:37,110-114 | 真实；票据非凭证、TTL 仅覆盖 add→spawn 窗口（已回写 §3.18） |
| LRU 淘汰重连边界 | connector_runtime:12-13,246,253-255 | 真实；弱引用重播种新令牌恢复（已回写 §3.18） |
| invalid 仅本机密文不可读 | connector-secrets-store:123-144 | 真实；跨设备不传播 invalid（G7） |
| 孤儿图标回收 | CapabilityAdminService:327-353 不删图标资产 | 未实施（G4，非八项范围） |
| D10d 分页另期 | main/capabilities.ts:53 size=100 | 未实施；无另期裁定留痕（G2 待确认） |
| 浏览器/真机走查待补 | 无走查记录 | **未走查≠已通过**（G5） |

## 11 验证记录

- 本审计亲跑：内核定向 44 例绿（connector_launcher/connector_secrets/capability_assembly/connector_directory）。
- 引用存在未亲跑：server（CapabilitySyncServiceTest/CapabilityIconServiceTest/McpImportServiceTest/CapabilityAdminServiceTest/CapabilityAdminIT/SkillDraft*Test）、console（CapabilityIcon/CapabilityPanel/CapabilityCards/SkillEditorPage/catalog/mcpJson 等）、客户端组件测试。
- 禁用词：`make terms` 绿（本报告与 §3.18 回写后）。
- 视觉/真机：未验证（G5）。

## 12 结论与建议动作

1. **G1（本期真缺口）**：我的能力页接资产图标桥＋类型兜底，兑现 D1 三端一致；建议独立小泳道修复。
2. **G2（范围待确认）**：负责人裁定 D10d 本期补分页或正式另期留痕。
3. **G3（清理）**：删除死组件 MarketEmpty/残留 css/陈旧注释。
4. **G4/G6/G7/G8（披露边界）**：维持登记；孤儿图标回收与构造面退役另立清理/退役项（退役条件＝零明文＋重放拒红验通过）。
5. **G5（走查）**：补管理端＋客户端浏览器×亮暗×壁纸与真机授权/stdio/卸载走查，未走查前不宣称视觉/真机已通过。