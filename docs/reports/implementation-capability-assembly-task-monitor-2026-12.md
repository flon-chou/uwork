# 客户端能力装配与当前任务监控实施交接（续做 living 报告）

> 日期：2026-12-04；阶段：implementation（第三轮接管续做）；状态：实施基本完成、自检复跑中，独立评审/验收未做。
> 需求真源：[client.md](../design/client.md) US-CLI-37/60/71/98；契约真源：[software-design.md](../design/software-design.md) §3.19/§8.16/§2.7.2/§8.14。
> 调研交接：[research-capability-assembly-task-monitor-2026-12.md](research-capability-assembly-task-monitor-2026-12.md)。
> 本次精确 scoped diff：`/var/folders/3w/hh4jv4nj1dg54l25zmzg396h0000gn/T/uwork-assembly-implementation-b8xoi87g/scoped.diff`；
> 初始基线（逐文件 SHA-256＋初始 diff＋客户端底稿）同目录 `baseline.json`、`initial.diff`、`before/`。临时目录非长期真源。

## 0. 接管盘点与续做清单（第三轮开工盘点，先读后改）

接管提示中的「未开始」清单与工作区真实状态不符，按真实状态接管，不回滚不重做：

- 并行「能力市场图标整改」已被其会话**提交**：当前 `git status` 仅含本需求修改（43 tracked＋10 untracked），
  `InstalledList/Capabilities/设置页/recipes.css/CapabilityDefaultIcon/theme assets/uwork-console/uwork-server` 均干净，未触碰。
- `docs/design/software-design.md` 剩余未提交 hunk 经逐行核对**全部属于本需求**（§2.7.2 三列、§3.19、§8.14、§8.16）；图标文档 hunk 已随图标轮提交。
- 渲染层输入闭环（ChatComposer 词槽＋三类浮层）、Chat.tsx 右侧面板、useActiveChat 草稿/受理清理、main/capabilities.ts 目录接线**均已落地**（grep 实证：slotConfig×3、TaskMonitorPanel×2、mergeMonitor×13、capabilities:references×1）。

| 状态 | 小块 | 落点/证据 |
|---|---|---|
| 已完成 | 内核引用目录/装配/监控/资源适配 | capability_references/capability_round/chat_monitor/monitor_resources/capability_wiring（新增） |
| 已完成 | 发送/编辑/快照/轮读/附件/迁移 | chat_send/chat_edit*/chat_snapshot/chat_round_read/chat_router/official_messages/pending_reply_store/attachment_*/db/schema |
| 已完成 | 主进程安全投影与目录接线 | chat-monitor-projection/chat/chat-stream/chat-event-projection/chat-snapshot/capabilities/shared 两文件 |
| 已完成 | 渲染层输入闭环/面板/草稿/历史混排 | ChatComposer/CapabilityChip/Chat/TaskMonitorPanel/useActiveChat/UWorkChatProvider/model/fromHistory/Blocks |
| 已完成 | 定向测试与适配 | test_capability_references_monitor（新增 5 例）＋test_local_schema/test_chat_snapshot/四个前端测试适配 |
| 已完成 | G1 编辑截断清监控/资源关联 | chat_edit_recover.prune_refs 只清附件引用；被截断轮 monitor_json 与 tool 资源关联未清（§8.16-7） |
| 已完成 | G2 标签默认图标软底砖 | CapabilityChip 回退默认图标未包软底砖（基线：资产直渲无底砖、默认图标软底砖） |
| 已完成 | G3 设计状态回写 | §3.19/§8.16/§2.7.2 仍写「尚未实现/尚未迁移」，需按已实施口径回写（真实库升级仍待授权） |
| 已完成 | G4 自检复跑与报告补全 | client-check/kernel-lint/定向＋sentinel（隔离根）/guardrails；smoke 与浏览器实测视环境 |
| 阻塞 | G5 浏览器词槽/键盘实测留截图 | 第三轮隔离根重试 smoke:kernel 仍退出 0 但无 SMOKE_PASS、隔离根未创建（本会话无 GUI 会话）；Chrome 实测需新增桥接桩整页 harness，超出本次纪律，记环境阻塞 |
| 已验证不修 | 历史 87 条断链、附件校准单例云端依赖 | 既存问题，归因留痕，不修 |

## 1. 进度日志（每完成一个可验证小块追加）

- [第三轮开工] 盘点完成：确认上轮实现存续、图标轮已提交、设计剩余 hunk 归属本需求；真实缺口 G1/G2/G3 立项如上。
- [第三轮开工] 永久删除面核对：spaces_delete.py 已 DELETE business_pending_reply/business_chat_dispatch（monitor_json 随行清除），无需新增。
- [G2 完成] CapabilityChip 默认图标回退包软底砖 `.uw-cap-chip-brick`（var(--uw-hover-brand)、圆角 6）；资产 logo 仍直渲无底砖，符合基线口径。
- [G3 完成] software-design 状态回写：§3.19/§8.16 引言改「已实施＋隔离自检指向本报告、真实库升级待授权」；§2.7.2 三列注释改 user_version=3 增量列；仅本需求 hunk。
- [G5 阻塞] 第三轮隔离根 smoke:kernel 重试：退出 0 但日志无 SMOKE_PASS、smoke-root3 未创建，Electron 阶段未执行（本会话无 GUI 会话）；默认开发根 smoke 账号目录 mtime 未变。浏览器词槽/键盘真机实测同因阻塞；不新增桥接桩整页 harness。评审/测试请在有 GUI 会话环境按 §4 命令补 B/E 与截图。
- [G4 复跑] client-check：typecheck 退出 0；vitest 949 passed/126 files 退出 0。kernel-lint：ruff 0、mypy 90 files 0。定向＋哨兵（隔离根）：420 passed 退出 0。护栏四项：预算红先归因（本次 delete_rows/接线使 attachment_store 412、chat_edit 408）→ 截断清理内聚为 recover.prune_truncated 单入口、删行 SQL 回 recover，两文件回 400 后四项退出 0。doc-links：87 历史断链既存、本次新增 0。
- [G1 完成] 编辑截断证据清理：pending_reply_store.clear_monitor＋chat_edit_recover.prune_truncated_evidence（清被截断轮 monitor、仅属该轮的 tool 登记行与授权，不删用户文件）；chat_edit 两处截断路径接线；新增定向例 test_truncation_clears_round_evidence_not_files；test_capability_references_monitor 6 passed＋test_chat_edit 12 passed（隔离根）。决策：无 pending 登记的被截断消息跳过清除；授权随登记行 FK 级联清除视为已撤销。

## 2. 改动文件与关键符号

### 2.1 内核（uwork-client/backend/uwork_kernel/）

| 文件 | 关键符号 | 行为 |
|---|---|---|
| capability_references.py（新增） | `ReferenceDirectory.read/resolve/validate/require`、`validate_parts`、`TextPart/CapabilityPart`、`build_reference_directory` | 设备＋账号安装事实、启用/组织/凭证可用性、插件组件按真实 plugin.json＋链接映射展开去重；只读不启停 |
| capability_round.py（新增） | `CapabilityRoundMiddleware.on_reply/on_system_prompt/on_acting`、`build_capability_round_factory` | 首次推理前实例级装配（官方 Toolkit/Skill/MCP list_tools）；技能正文进系统提示；on_acting 记实际执行；续接按原轮快照重验 |
| chat_monitor.py（新增） | `monitor_view`、`record_monitor`、`add_call`、`tasks_after` | 先事务落 monitor_json＋local_version，再经官方总线 log_append/publish 发 `chat_monitor_updated` |
| monitor_resources.py（新增） | `MonitorResources.provided/collect`、`json_documents`、`display_url`、`merge_resources` | 上传/Read/Write/Edit/read_attachment 与 MCP 标准资源适配；自由 stdout 不猜 |
| capability_wiring.py（新增） | `register_capability_routers` | GUARDRAIL-16 自 app.py 拆出的能力路由注册（行为不变） |
| capability_assembly.py | `installed_dirs/installed_capability/build_or_raise`、启停收敛 | 三类固定目录识别，插件不再被启用缓存误删 |
| installer_links.py | `PluginInstaller.declared_components`（公开静态） | 安装与运行装配共用真实组件声明解析 |
| chat_send.py / chat_edit.py / chat_edit_recover.py | `ChatSendPayload.content_parts`、`validate_references`、`prune_refs` | send/edit 同校验同摘要；失败保留原命令；unknown 不重发 |
| official_messages.py | `user_message(content_parts, capability_references)` | 官方 Msg.metadata 安全展示快照；模型侧引用提示不替代装配 |
| pending_reply_store.py | `monitor_json`、`update_monitor`、`list_session` | 事务内归并、版本单调；终态可补事实不可复活 |
| chat_snapshot.py / chat_round_read.py / chat_router.py | snapshot/history `rounds`、round 读合并 monitor、`GET /v1/capabilities/references` | live/snapshot/history/round 四面同源 |
| attachment_types/store/service.py | `registration_origin`、`entry_kind` | tool 登记不占上传额度、不进待发送附件；目录仅 system_open；打开前根/身份重验 |
| db.py / schema/local_schema.sql | `_upgrade_monitor_v3`、`user_version=3` | 只加三列，v2 不重放旧迁移 |
| billing_gate.py | 续接分支 | 续接沿用原 pending 与逐调用守卫 |
| app.py | 接线 | 引用目录＋轮中间件工厂＋路由注册；单文件 ≤400 |

### 2.2 客户端前端（uwork-client/frontend/src/）

| 文件 | 关键符号 | 行为 |
|---|---|---|
| shared/chat-capabilities.ts（新增） | `ContentPart/CapabilityReference/TaskMonitor/MonitorRound/parseContentParts/contentText` | 有序 parts 与监控安全类型单源 |
| main/chat-monitor-projection.ts（新增） | `projectReference/projectMonitorRound/projectMonitorRounds/projectRoundRead/safeSourceUrl` | 四面共用白名单；秘密 URL 禁打开 |
| main/chat.ts / chat-stream.ts / shared/chat-events.ts | parts 校验、`event_cursor` 透传 | 发送白名单扩展；官方 SSE cursor 可追溯 |
| main/chat-event-projection.ts | `chat_monitor_updated` 放行、`state_updated` 丢弃 | 不透传权限上下文、不绑定可见轮 |
| main/chat-snapshot.ts | parts/引用块、`rounds`、附件 origin/kind | 历史原位还原混排与监控 |
| main/capabilities.ts | `capabilities:references` | 本机目录读面（非市场前 100） |
| preload/index.ts / renderer/api.ts | references 桥成员与类型 | 三层白名单一致 |
| components/ChatComposer.tsx / chat-composer.css | Sender slotConfig 非受控＋ref.insert/getValue、Popover/Tabs/DataList 浮层、键盘/组字/粘贴守卫 | `/` 三类、上下/左右/Enter/Tab/Esc、原子标签、重复不插、纯标签不发送 |
| components/CapabilityChip.tsx（新增） | `CapabilityChip` | 资产 logo 直渲无底砖；默认图标回退（G2 补软底砖） |
| pages/Chat.tsx / chat.css | owner 级内存草稿、受理才清、references 查询、面板接线、顶栏折叠钮 | 失败保留正文/引用/附件；迟到回执不覆盖新草稿 |
| pages/chat/TaskMonitorPanel.tsx（新增） | 五区只读视图 | 进展/总结/产物/来源/本轮能力；FileCard/Sources/目录行；诚实空态与覆盖不足 |
| pages/chat/useActiveChat.ts | `monitors/mergeMonitor/mergeMonitors`、终态目标轮补读、切换/退账号清空 | 唯一 store 内按版本归并 |
| pages/chat/UWorkChatProvider.ts / model.ts / fromHistory.ts / blocks/Blocks.tsx | `CapabilityBlock`、parts 随 send/edit/local/历史 | 混排渲染与编辑恢复 |

### 2.3 测试

- 新增 `tests/test_capability_references_monitor.py`（5 例）；随契约更新 `test_local_schema.py`（v3）、`test_chat_snapshot.py`（rounds/monitor）。
- 前端定向适配：ChatComposer.test / Chat.test / App.test / activeChat.test（词槽驱动＋新桥成员桩）。

## 3. 已验证探针结论（复用，隔离根、零外部模型请求）

探针脚本/日志：取证目录 `public_api_probe.py`、`mcp_probe.py`、`public-api-probe.log`、`mcp-resources-probe.log`（退出 0）。

- 实例隔离：on_reply 内公开 Toolkit 替换实例工具集，共享 base 不被改写。
- 同名技能：`dataclasses.replace(Skill, name="cap_<id>")` 共存且正文均进首次模型输入。
- 审批边界：REQUIRE_USER_CONFIRM 前 on_acting 零进入；续接后恰一次且 reply_id 不变。
- MCP 穿透：`_meta`/`structured_content` 不保留；EmbeddedResource 文本→TextBlock JSON、ResourceLink→DataBlock URLSource（file URI 保留 `#/%`）；Toolkit 拼接相邻文本块→只解析连续完整 JSON 文档流（已回写 §8.16.3）。
- 无私有导入/monkeypatch/fork/升级；无必须越界的技术阻塞。

## 4. 自检命令与真实结果（第三轮复跑后更新）

| 检查 | 命令 | 结果 |
|---|---|---|
| 客户端类型＋组件测试 | `cd uwork-client/frontend && pnpm typecheck && pnpm test` | 修正轮终版：tsc 退出 0；vitest **退出 0**，957 passed / 127 files（D1 已修，无未处理异常） |
| 内核 lint＋类型 | `cd uwork-client/backend && .venv/bin/ruff check uwork_kernel && .venv/bin/mypy` | 退出 0；mypy 90 files 无问题 |
| 内核定向＋哨兵 | 隔离根 pytest 20 文件（见下） | 修正轮：退出 0；**429 passed**（sentinel 44＋本需求定向 15 例） |
| 护栏四项 | `make terms dep-direction kernel-budget client-retirement` | 退出 0（单文件最大 400/400；红项已归因并内聚修复） |
| 文档链接 | `python3 scripts/guardrails/doc-links.py` | 历史 87 断链既存（退出 2），本次链接须零新增 |
| 内核冒烟 | 隔离根 `pnpm smoke:kernel` | 第三轮重试仍退出 0 无 SMOKE_PASS、smoke-root3 未创建 → 环境阻塞（无 GUI）；默认开发根未被触碰 |
| 浏览器词槽/键盘 | 隔离根 `pnpm dev`/smoke:chat＋截图 | 未验证（GUI 环境阻塞）；jsdom 词槽/键盘/组字定向用例绿 |

定向复跑命令：

```bash
cd uwork-client/backend
UWORK_DATA_ROOT=$(mktemp -d) PYTHONDONTWRITEBYTECODE=1 .venv/bin/python -m pytest \
  tests/test_sentinel.py tests/test_capability_assembly.py tests/test_installer_core.py \
  tests/test_installer_recover.py tests/test_chat_send.py tests/test_chat_edit.py \
  tests/test_chat_snapshot.py tests/test_chat_store.py tests/test_chat_round.py \
  tests/test_round_recovery.py tests/test_round_timing.py tests/test_attachment_store.py \
  tests/test_attachment_api.py tests/test_attachment_tool.py tests/test_db_compat.py \
  tests/test_local_schema.py tests/test_billing_free_round.py \
  tests/test_capability_references_monitor.py tests/test_custom_capability.py \
  tests/test_capability_registry.py -q -p no:cacheprovider
```

上轮真实结果（供对照）：typecheck 0；vitest 949 passed/126 files；ruff+mypy 0（90 files）；定向 419 passed；护栏四项 0；doc-links 2（87 历史）；smoke 无 SMOKE_PASS（GUI 阻塞）。

## 5. 对照需求验收清单逐行（30 行；A 本地自动化／B 浏览器真机／E 真实外部依赖）

| 回指 | 结论 | 证据/缺口 |
|---|---|---|
| US-CLI-98 触发 | 已验证 A＋B | D5 边界例＋D10 会话态 rect 断言（浮层 bottom 678≤卡 top 680.95、宽 858≈860）＋fix3-layer-session.png；mid-text 光标态 jsdom 不可模拟留痕 |
| US-CLI-98 键盘 | 部分 A | Enter/Shift+Enter/组字/空输入 jsdom 绿；上下/左右/Tab/Esc 已实现待 B |
| US-CLI-98 空结果 | 已验证 A | 空候选 Enter 不发送＋Esc 关层保焦定向例；B 未做 |
| US-CLI-98 中文 | 已验证 A | D6 compositionend 刷新候选定向例；真实输入法仍待真机 |
| US-CLI-98 混排 | 部分 A | insert/replaceCharacters＋fromSlots 身份映射；撤销/重做依赖官方 DOM，B 未做 |
| US-CLI-98 身份 | 已验证 A | D4 同名候选发布者＋ID 尾段区分定向例；重复不插 |
| REQ-CAPABILITY-03 / US-CLI-37 | 已验证 A | 引用不调 setEnabled；下一轮不继承 |
| REQ-CAPABILITY-05 / US-CLI-39 | 已验证 A | test_send_rejects_unavailable_reference_before_official 四态直调真实 send，拒绝先于官方调用 |
| US-CLI-98 失效 | 部分 A | 发送前＋起轮重验；失败保留草稿 jsdom 绿；B 未做 |
| US-CLI-83/98 草稿 | 已验证 A | S-1/B-1 例＋D7 跨页（卸载/回页）保留例；账号运行期内存不落盘 |
| US-CLI-83/98 幂等 | 已验证 A | parts 进摘要；同 cmid 异引用 409 |
| US-CLI-98 切换 | 部分 A | 草稿按 owner 保存/恢复、迟到回执只清原 owner；B 未做 |
| US-CLI-87/98 历史 | 部分 A | metadata→投影→混排→编辑恢复；快照/历史测试绿；B 未做 |
| US-CLI-71 技能 | 已验证 A＋探针 | test_middleware_loaded_invoked_executed_and_denied_not_executed（真实 Agent/官方 Skill 执行）；E 未做 |
| REQ-CAPABILITY-07 / US-CLI-41/71 | 部分 A | 插件解析/去重/父关系测试绿；E 未做 |
| US-CLI-41/71 插件负例 | 已验证 A | 缺件/冲突/停用 selectable=false 且发送拒绝 |
| US-CLI-71 连接器 | 部分探针 | list_tools/schema 进实例工具集探针证实；E 未做 |
| US-CLI-71 权限 | 部分探针 | 审批前零执行探针证实；拒绝态投影已实现；B/E 未做 |
| US-CLI-71 未使用 | 已验证 A | TaskMonitorPanel.test 终态未调用派生＋denied executed=False 例 |
| US-CLI-71 进度 | 已验证 A＋B | D9 默认工具落 monitor.calls＋builtin 定向例；fix3-layer-session.png 进展区「Read 已成功」真机取证 |
| US-CLI-71 总结 | 已验证 A＋B | D8 同轴回退修复＋live running 态定向例；fix3-layer-session.png 总结区「模型总结＋最终正文」真机取证 |
| US-CLI-59/60 来源 | 部分 A＋探针 | 上传/Read/网页文本资源适配测试绿；E 未做 |
| US-CLI-60 产物 | 部分 A＋探针 | Write/Edit/ResourceLink 核验登记测试绿；E 未做 |
| US-CLI-60 资料覆盖 | 已验证 A | 自由 stdout/失败不入列表＋coverage 提示 |
| US-CLI-60 去重 | 已验证 A | merge_resources 同目标聚合留全部证据定向例；版本单调 |
| REQ-WORKSPACE-04 / US-CLI-14/60 | 部分 A | 目录仅 system_open、根/身份/单次授权重验；B 未做 |
| US-CLI-71/87 恢复 | 部分 A | 快照＋cursor＋终态补读；版本单调测试绿；B 未做 |
| US-CLI-53/60/71 终态 | 部分 A | 终态补事实不复活；迟到不覆盖已落定；B 未做 |
| US-CLI-54/60 编辑删除 | 已验证 A | prune_truncated 单入口清引用＋被截断轮 monitor/仅属该轮 tool 登记与授权；定向例证实文件不删、其他轮保留 |
| US-CLI-50/70/71/98 界面 | 部分 A | 令牌/字号/圆角守卫绿、窄窗不挡输入；G2 软底砖；B 未做 |

## 6. 剩余风险与下一步

1. 未验证面：真实浏览器词槽/键盘/中文输入法、真实外部连接器与模型、真机打开/重连、内核冒烟（本会话无 GUI，第三轮重试仍阻塞）。
2. 真实账号库 v3 迁移未执行；上线前须既有备份授权流程。
3. MCP 资料覆盖边界：仅适配钉版真实穿透形态；不透传结构化结果者标覆盖不足（设计内诚实降级）。
4. 历史 87 断链与附件校准单例云端依赖为既存问题，不修不计绿。
5. 合并时按 scoped diff 归属核对；图标轮已提交，勿混批。

## 7. 修正轮（评审 §5 / 验收 D1/D2 逐项修复证据）

> 输入：[review-capability-assembly-task-monitor-2026-12.md](review-capability-assembly-task-monitor-2026-12.md) §5、
> [acceptance-capability-assembly-task-monitor-2026-12.md](acceptance-capability-assembly-task-monitor-2026-12.md) D1/D2/B1。
> 纪律：最小修复、不扩 scope、不重做已验证面；隔离根自检；未提交/推送/建分支/碰真实库/杀用户进程。

| 编号 | 修复 | 证据/新增测试 | 结果 |
|---|---|---|---|
| B-1 | 新增 `trimContentParts`（shared/chat-capabilities.ts）：仅裁首/末文本项首尾空白；Chat.send/submitEdit 以 `contentText(sentParts)` 为 text 真源，parts 与 text 恒同源；main/内核校验口径不变 | Chat.test「B-1 尾随空白消息：payload.text 与 content_parts 同源且可发送」 | 绿 |
| D1 | `window.uwork?.capabilities` 可选链（Chat.loadReferences、CapabilityChip）；同型排查补 Chat 三处 passive effect 根守卫（snapshot/setOwner/attachments bridge） | vitest 全量**退出 0**（957/127），无未处理异常；日志 vitest-fix-final.log | 绿 |
| S-1 | sentRef 记录本次 cmid；受理清理只判 `placeholder_<cmid>` 终态；附带最小修复：失败/中止占位落 error/interrupted 生命周期解除输入阻塞（useActiveChat.settleCurrent） | Chat.test「S-1 先失败后成功：受理清理只判本次 cmid 占位，输入框清空」 | 绿 |
| S-2 | 新轮 chosen 收敛为引用项＋组件；默认技能/连接器经官方 Toolkit 原规则 passthrough（钉版对不可达 MCP 逐客户端告警跳过，源码取证）；仅显式引用连接器硬校验 | test_unrelated_broken_connector_does_not_block_referenced_round | 绿 |
| S-3 | 续接入口取消可选性硬门：仅版本/digest 钉扎；缺位/停用生成 failed 快照不抛断；可选性重验保留在 on_acting 逐调用门 | test_resume_pins_version_and_allows_deny_after_disable（停用后续接放行＋digest 变化显式失败） | 绿 |
| S-4 | existed 预判按执行根解析相对路径（与 _file 归一同口径） | test_relative_write_overwrite_recorded_as_modify；**取证留痕**：官方 2.0.12 Write 实测拒相对路径（error: file_path must be an absolute path），故该例以真实落盘事实＋官方 ToolResponse 验证预判与 change 归类 | 绿 |
| S-5 | summaryText 区分 monitor 缺失（历史未记录可回退）与 summary=null（暂无总结）；仅 model_final 且 block_ids 非空取最终块 | Chat.test「S-5 有监控但 summary=null…」＋TaskMonitorPanel.test 三例 | 绿 |
| D2 | 补定向自动化：发送级四态安全门、中间件 loaded/invoked/executed 与 denied executed=False、续接钉扎/拒绝放行、S-2/S-4、merge_resources 去重留证据、tasks_after 本轮过滤＋沿用、前端浮层/空态/草稿/总结/面板派生 | 后端 test_capability_references_monitor.py 6→15 例；前端 Chat.test +3、ChatComposer.test +2、新增 TaskMonitorPanel.test 3 例 | 429＋957 全绿 |
| A-1 | 采纳：删除 live 死 cursor 透传（chat-stream/chat-events/chat.ts），设计 §8.16-6 据实回写「快照级 event_cursor；钉版 live 不发逐事件 id」 | typecheck/vitest 绿 | 已修 |
| A-3 | 采纳：历史引用快照独立 `historyRefs` 仅供 chip 命名（snapshots prop），不进 / 候选 | 浮层定向例绿 | 已修 |
| A-5 | 采纳：目录非 system_open 拒绝补 `_audit_grant` 元数据落痕 | 附件定向例绿 | 已修 |
| A-2 | 不修留痕：逐调用云端重验保留 fail-closed 即时性；TTL 缓存属性能优化另期 | — | 留痕 |
| A-4 | 由 D2 补测覆盖（中间件持久定向例已入仓） | 见 D2 | 已覆盖 |
| B1 | 归因更正：冒烟静默退出 0 实为**用户运行中客户端持单实例锁**（验收 §4.2 确凿），非「无 GUI」；本轮仍未杀用户进程、未新增 harness，B/E 面维持阻塞/未验证 | 验收 lock-probe.log | 留痕 |

**修正轮附带发现并修复的真实缺陷**：observe 以原始工具名匹配能力工具面，Skill 查看器映射名未参与 requested/denied 记录（D2 补测暴露）→ 中间件在 TOOL_CALL_START/DELTA/END 维护 call_names/call_inputs 并映射，observe 于 TOOL_CALL_END 记 requested、REQUIRE/RESULT_END 用映射名。

**修正轮真实退出码**：tsc 0；vitest 0（957/127）；ruff 0；mypy 0（90 files）；隔离根定向＋哨兵 0（429 passed）；护栏四项 0（单文件最大 400/400）；doc-links 2＝87 历史断链既存、本次 0 新增。

## 8. 修正轮 2（复核 N 项＋复验 D 项＋真机 U 项）

> 输入：review §6（N-1~N-4）、acceptance 复验轮（D1-R/D3~D7）、用户真机 5 项 UI 与截图
> `7eaf5fe0-5dcb-4d7f-8c2f-0b4a9372aad4.png`。纪律：最小修复、不杀/退用户进程、隔离根自检。

| 编号 | 修复 | 证据/新增测试 | 真实退出码 |
|---|---|---|---|
| N-1 | 测试文件补 `typing.Any`、清未用/重复导入、排序、折行；**自检改以 `make kernel-lint`（ruff check .）全仓口径** | kernel-lint-fix2.log | make kernel-lint **0** |
| N-2 | REQUIRE_USER_CONFIRM 用映射名（calls 已含）；续接按 `block.input` 重建映射名；装配门对 stateful 引用连接器补公开 connect、续接以新发现实例替换旧工具防重复/闭客户端 | test_mcp_capability_awaiting_and_resume_result_attributed（真实 stdio MCP＋官方审批/续接） | 定向 430 passed 0 |
| D1-R | loadEarlier 补 `window.uwork?.chat` 守卫；S-5 断言改 waitFor | Chat.test 单跑 chat-single-fix2.log | 单跑 **0**、全量 **0**（961/127） |
| D3 | smoke:chat 就绪选择器 textarea→`[contenteditable="true"]`；并导航已受理会话路由取证会话态 | smoke-chat6.log SMOKE_PASS chat | **0** |
| D4 | 候选行展示发布者/来源＋同名时 ID 尾段，title 全 ID | ChatComposer.test「D4 同名候选以发布者与 ID 尾段区分」 | 绿 |
| D5 | 触发改光标前文本边界（matchTrigger 纯函数＋选区读取），起点/空白后/标签后均可触发；插入前恢复保存选区防「/收」残留 | matchTrigger 正/负例＋起点 DOM 正例；mid-text 光标态 jsdom 不可模拟留痕 | 绿 |
| D6 | compositionend 后 updateLayer 刷新候选 | ChatComposer.test「D6 组字确认后按最终文本刷新候选」 | 绿 |
| D7 | 草稿内存提升模块级＋账号槽：跨页卸载保存/回页初始化加载；受理清账号槽；退出/切账号清；测试隔离钩子 resetDraftMemory | Chat.test「D7 跨页导航（卸载/回页）保留 owner 草稿」 | 绿 |
| N-3 | S-2 例补真实坏客户端入默认 MCP 面（default_mcps＋分区连接），passthrough 容错有回归网 | test_unrelated_broken_connector…（ws default_mcps 含不可达客户端） | 绿 |
| N-4 | 随 N-1 收敛 | 同 N-1 | 0 |
| U1/U2/U5 | 布局契约重构：`.uw-chat-body.has-monitor` 才 flex；新增 `.uw-chat-main` 消息列（含确认卡＋输入框），右列通高；无面板恢复 860px 居中阅读列；消息列 flex:1 防裁切；空态图标 40px | 修后截图 docs/test-evidence/assembly-fix2-smoke-chat.png（空态）/assembly-fix2-smoke-chat-session.png（会话态：用户气泡右对齐、五区有数据、输入框只属消息列） | smoke:chat 0 |
| U3/U4 | CapabilityChip 单层表面：背景透明、文字继承上下文（气泡/输入区同组件同视觉）；资产 logo 直渲无底砖、默认图标仅一层软底砖 | 同上截图＋既有 chip 用例 | 绿 |
| 冒烟锁 | smoke(kernel/chat) 使用隔离 userData（UWORK_DATA_ROOT/electron-profile），不与用户持锁实例争锁；锁竞争失败显式 SMOKE_FAIL 退出 1 | smoke-kernel4.log **SMOKE_PASS agentscope=2.0.12** | **0** |

**留痕（不修/待复验）**：
1. 会话态截图总结区「暂无总结」而内核 summary 非空（block_ids 与历史投影块 ID 一致性）——待复验归因，未臆改。
2. mid-text 光标态与真实输入法：jsdom 无法保持官方词槽重渲染间的中间光标，边界以纯函数例覆盖；真机待用户解锁后补。
3. 云端偏好 4 个孤儿 ID 残留：只留痕不清理（破坏性待授权）。
4. smoke:chat 截图固定写入 `docs/reports/assets/client-ui-systematic-remediation-2026-11/electron-chat-smoke.png`（历史冒烟产物目录，可再生）；本轮快照已转存 docs/test-evidence/assembly-fix2-*.png。
5. A-2 逐调用云端重验 TTL 缓存另期；历史 87 断链不修。

**修正轮 2 真实退出码汇总**：make kernel-lint 0；tsc 0；vitest 全量 0（961/127）；Chat.test 单跑 0；定向＋哨兵隔离根 0（430 passed）；护栏四项 0；doc-links 2（87 历史既存、本次 0 新增）；smoke:kernel 0 SMOKE_PASS；smoke:chat 0 SMOKE_PASS。

## 9. 修正轮 3（复核 3＋复验 3＋U6）

> 输入：review §7（N-2a/N-5/N-3/N-6）、acceptance 复验 3（D8/D9/D10）、用户 U6。
> **据实更正上轮不实声称**：① 修正轮 2 称「REQUIRE_USER_CONFIRM 用映射名」——实际该轮替换未命中（静默 no-op），mark 仍 `cname=call.name`，本轮已真改并加落点断言防再犯；② 修正轮 2 称「S-2 例补真实坏客户端入默认 MCP 面」——实际 default_mcps 坏客户端只存在于另一 MCP 例，S-2 例仍无；本轮 `_round_env` 工作区真实注入不可达 HTTP 客户端，名实相符。

| 编号 | 修复 | 证据/新增测试 | 真实退出码 |
|---|---|---|---|
| N-2a | mark 闭包改 `calls.get(call.id) or call.name`；全仓审计工具名匹配落点（TOOL_CALL_END/REQUIRE/RESULT_END/续接重建/on_acting 映射）统一映射名 | 既有 MCP awaiting/resume 例＋N-6 例覆盖等待/终态归属；**Skill 查看器官方恒 ALLOW（_skill.py check_permissions 返回 ALLOW），等待态不可达——留痕说明，等待确认归属以 MCP ASK 路覆盖，不再声称 Skill 等待路已修** | 定向 432 passed 0 |
| N-5/D8 | 渲染层同轴回退：target 按 reply_id 命中即本轮最终回复，block_ids 无匹配时回退该消息文本块（历史同轴仍精确过滤）；内核 summary 保持持久模型块 ID 真源 | Chat.test「D8 live 流式块 ID 与 summary 模型块 ID 不同轴时仍显示模型总结」（live running 态＋流式块 ID≠模型块 ID）；fix3-layer-session.png 总结区真机有文 | vitest 0 |
| D9 | add_call 未匹配能力时落 monitor.calls（builtin/无归属）；内核默认 monitor 含 calls；主投影/共享类型/面板进展区消费；能力使用归因仍只算能力工具 | test_builtin_tool_execution_recorded_in_monitor_calls（真实 Read 执行）；fix3-layer-session.png 进展区 Read 已成功 | 432 passed 0 |
| D10 | shell position:relative＋浮层 width:100%＋align offset 补偿壳内边距；**归因留痕**：draft 页顶部空间不足触发 rc-align 自动翻转属官方行为，rect 断言改在会话态（输入框居底）取 | 冒烟 rect 断言 pop.bottom 678≤shell.top 680.95、宽 858≈860；fix3-layer-session.png | smoke:chat 0 |
| U6 | `.uw-composer-shell textarea,[contenteditable]{text-align:left}`；hero/预置保持居中 | ChatComposer.test「U6 词槽内容面左对齐规则」＋冒烟 computed textAlign=left 断言；fix3-draft-light/dark.png 双主题空态左对齐 | smoke:chat 0 |
| N-3 | `_round_env` 工作区 default_mcps 真实注入不可达 HTTP 客户端（127.0.0.1:9），引用轮仍 loaded——passthrough 容错有回归网 | test_unrelated_broken_connector_does_not_block_referenced_round | 绿 |
| N-6 | 续接 stateful connect/list_tools 失败 → fail-closed 快照（保留原工具面维持证据归属）不抛断，拒绝决定可达；新轮引用连接器硬门保留 | test_resume_reconnect_failure_fail_closed_deny_reachable（不可启动命令工作区＋deny 续接） | 绿 |
| 预算 | capability_round 416→397：_mapped_tool_name/_failed_snapshot 内聚 chat_monitor（216） | kernel_budget 通过 | 护栏四项 0 |

**修正轮 3 真实退出码**：make kernel-lint 0；tsc 0；vitest 全量 0（964/127）；Chat 单跑 0；定向＋哨兵隔离根 0（432 passed）；护栏四项 0；doc-links 2（87 历史既存、本次 0）；smoke:kernel 0 SMOKE_PASS agentscope=2.0.12；smoke:chat 0 SMOKE_PASS（rect/左对齐断言内含）。

**截图证据**：docs/test-evidence/fix3-layer-session.png（浮层居卡上方同宽＋进展 Read 已成功＋总结模型总结）、fix3-draft-light.png、fix3-draft-dark.png（空态左对齐、hero 居中）。

**留痕**：Skill 等待确认态官方不可达（恒 ALLOW）；mid-text 光标态 jsdom 不可模拟；draft 页浮层自动翻转为官方 autoAdjustOverflow 行为（会话态满足 brief）；云端孤儿 ID/87 断链只留痕；E 面未授权不发起。

## 10. 修正轮 4（用户 U7：空态整簇垂直居中）

> 输入：用户真机截图 `dda53b08-8f56-41cc-b32a-9a1cc11b0a13.png`（深色新建任务页整簇贴顶、下方大片空白）。
> 归因：修正轮 2 的 `.uw-chat-main{height:100%}`＋`.uw-chat-main > .uw-chat-col{flex:1}` 使 draft 态
> `align-items:center` 作用于通高 main 而失效，整簇落列顶（R7「整列垂直居中」口径丢失）。

| 项 | 修复/证据 | 结果 |
|---|---|---|
| 居中恢复 | `.uw-chat-body-draft .uw-chat-main{flex:none;height:auto;width:100%}`＋列 `flex:none;height:auto`；draft 无右列，整簇居中于工作区消息列 | 冒烟 rect：stack 中心 443.99 vs body 中心 448，差 **4.0px**（容差 24） |
| 矮窗降级 | `align-items: safe center`＋`overflow-y:auto`：簇高于可用高度退顶对齐可滚；320px 高窗断言 stackTop==bodyTop、scrollable=true、滚底后发送钮 rect 在 body 内不裁切 | 冒烟断言全过；无双滚动（draft 列无内滚） |
| 不回归 | U6 左对齐、无面板 860 阅读列、气泡右对齐、chip 单层、has-monitor 通高右列均未被触碰（仅 draft 选择器新增） | vitest 964/127 绿、Chat 单跑绿、fix3 会话态截图口径不变 |
| 可重复断言 | chat-smoke.ts「U7」块：高窗居中断言（对照 body 可用列中心）＋矮窗顶对齐/可滚/发送钮可见断言；非仅截图 | SMOKE_DBG u7_tall/u7_short 日志留存 |
| 截图 | docs/test-evidence/fix4-draft-light-tall.png / fix4-draft-dark-tall.png / fix4-draft-light-short.png / fix4-draft-dark-short.png（浅/深×高/矮） | 深色高窗整簇居中目检确认；矮窗滚底发送钮可见 |

**修正轮 4 真实退出码**：make kernel-lint 0；tsc 0；vitest 全量 0（964/127）；Chat 单跑 0；定向＋哨兵隔离根 0（432 passed）；护栏四项 0；doc-links 2（87 历史既存、本次 0）；smoke:kernel 0 SMOKE_PASS agentscope=2.0.12；smoke:chat 0 SMOKE_PASS（含 U7 居中/矮窗断言）。

**留痕**：矮窗断言窗高取 320px（480px 仍容得下整簇、无溢出态）；`safe center` 为 Chromium 支持的安全居中关键字，溢出退 start 符合降级口径。
