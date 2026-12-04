# 客户端能力装配与当前任务监控独立代码评审

> 日期：2026-12-04；阶段：review（独立评审，只评不改）；评审人：代码评审负责人。
> 需求基线：[client.md](../design/client.md) US-CLI-37/60/71/98；契约基线：[software-design.md](../design/software-design.md) §3.19/§8.16/§2.7.2/§8.14。
> 验收清单：[research-capability-assembly-task-monitor-2026-12.md](research-capability-assembly-task-monitor-2026-12.md)；实施交接：[implementation-capability-assembly-task-monitor-2026-12.md](implementation-capability-assembly-task-monitor-2026-12.md)。
> 评审范围：`/var/folders/3w/hh4jv4nj1dg54l25zmzg396h0000gn/T/uwork-assembly-implementation-b8xoi87g/scoped.diff`（52 文件，283KB；新增文件含全文）。图标整改轮已由并行会话提交（854dede/30d7afe），不计入本轮。

## 0. 评审方法与边界

- 逐段通读 scoped.diff 全文；对关键疑点下钻工作区真实文件与钉版 AgentScope 2.0.12 源码（`uwork-client/backend/.venv/.../agentscope/`）取证，不凭记忆推断官方行为。
- 复核实施交接声称的探针结论（`public-api-probe.log`：实例隔离/同名技能/审批前零执行/续接同 reply_id/MCP 文本 JSON 穿透均退出 0）。
- 未执行：真实浏览器词槽/键盘/中文输入法、真实外部模型/连接器、真机打开/重连、内核冒烟（实施方已声明 GUI 环境阻塞）；真实账号库 v3 迁移（待备份授权，本轮不碰真实库）。这些面以代码静态取证＋既有定向测试/探针为据，结论标注「待 B/E 验收」。
- 不修改代码/测试/设计，不提交/推送，不重启服务。

## 1. 阻塞项（须修正后方可合入）

### B-1 正文首尾空白导致所有发送被 422 拒绝（含无能力引用的普通消息）

- **证据**：
  - `uwork-client/frontend/src/renderer/src/pages/Chat.tsx:499` `const trimmed = text.trim();`，`:519` `content_parts: sentParts`（`sentParts = parts` 为未 trim 的原始词槽 parts，且**无条件**随每次发送携带）；编辑路径同形 `:552` `content_parts: parts` 配 `text = value.trim()`。
  - `uwork-client/frontend/src/main/chat.ts:104`（send）/`:141`（edit）：`parts !== undefined && contentText(parts) !== payloadRecord.text → return null`；`chat:send` handler `:301-303` 对 null 返回 422。
  - 内核兜底同样拒绝：`capability_references.validate_parts`（`text != "".join(TextPart.text)` → `CAPABILITY_REFERENCE_INVALID`）。
- **触发**：用户输入任何带前导/尾随空白（空格、Shift+Enter 产生的尾随换行极常见）的消息并发送。`contentText(parts)` 保留空白，`payload.text` 已 trim，二者不等。
- **影响**：主进程白名单校验直接 422，消息根本未进内核；这是**全量发送回归**——不限于能力引用消息，普通文本消息也一律失败。既有定向测试用 `userEvent.type(input, "首条消息")` 无空白，未覆盖此路径，故绿测掩盖。
- **最小修复**：在 `Chat.send`/`submitEdit` 构造载荷时让 `content_parts` 与 `text` 同源——要么发送前对 parts 的首尾文本项做与 `text.trim()` 一致的归一（并同步 `resetKey`），要么 `text` 不 trim 而由内核统一裁剪；二者必须保证 `contentText(parts) === payload.text` 恒成立。补一条「尾随空白消息可发送」定向例。

## 2. 应修项

### S-1 受理清草稿扫描全会话失败占位，成功发送后输入框不清空

- **证据**：`Chat.tsx:284-296` 受理清理 effect：`failed = chat.messages.some(info => message_id.startsWith("placeholder_") && (status==="error"||"abort"))`，`if (failed) return;` 跳过 `draftsRef.delete` 与输入框清空。
- **机理**：失败占位（未收到 `chat_dispatch_started`）经 `useActiveChat.settleCurrent`（`useActiveChat.ts:289-295`）置 error/abort 后**长期留存**于消息列表，`message_id` 保持 `placeholder_<cmid>`；成功占位则被回填为 `replyId`（`UWorkChatProvider.ts:413-418`）。该 effect 扫描**全部**消息而非本次发送对应的占位。
- **触发**：会话内先有一次失败发送（网络/校验 409/422，含 B-1），随后一次成功发送。
- **影响**：成功发送已获官方受理，但 `failed` 命中历史失败占位 → 不清草稿、不清输入框；已发送正文残留输入框，切走再切回还会恢复该「已发送草稿」，诱发重复发送。违反 US-CLI-98「仅在官方受理得到确认后清理对应草稿」。
- **最小修复**：`sentRef` 记录本次 `client_message_id`，`failed` 只判定该 cmid 对应占位（`message_id === "placeholder_"+cmid`）的终态，而非全会话扫描。

### S-2 显式引用轮被「全部可选连接器」的在线发现硬门控，无关能力故障阻断本轮

- **证据**：`capability_round.py:130` `chosen = [cid for cid,item in entries.items() if item.view["selectable"]]`（新轮取**全部**可选能力，非仅引用项）；`:168-171` 对每个 connector `clients.get(cid) is None → raise CAPABILITY_ASSEMBLY_FAILED`，`:171` `discovered = await client.list_tools()` 失败亦抛。
- **机理**：`selectable` 只校验安装/启用/策略/凭证（`capability_references.resolve`），不校验在线可达（读面不触发 MCP，符合 §3.19.1）。`ConnectorRuntime.ensure_session`（`connector_runtime.py:307-340`）对 stdio 连接失败按能力收集告警、不阻断（原规则）；但本中间件把每个可选连接器的 `list_mcps` 在位与 `list_tools` 成功都变成本轮硬前置。
- **触发**：账号有一个已启用已授权但进程启动失败/服务不可达的连接器（未被本条消息引用），用户仅引用一个技能发送。
- **影响**：无关连接器故障使整轮装配失败，违反 US-CLI-71「未引用的既有合格默认能力仍按原规则可用」与 §3.19.1「不影响无关会话」；原规则下此类故障是逐能力告警而非拒轮。
- **最小修复**：新轮 `chosen` 收敛为「引用项＋其组件＋既有默认装配面」，对非引用连接器沿用 `ensure_session` 的逐能力容错（缺位/发现失败记告警与 coverage，不抛断本轮）；仅对**显式引用**的连接器保留硬校验。

### S-3 能力中途失效时续接「拒绝」决定被装配失败阻断，无法干净拒绝在途调用

- **证据**：`capability_round.py` `on_reply` 续接分支（diff 3546-3564）对 `USER_CONFIRM_RESULT`/`EXTERNAL_EXECUTION_RESULT` 调 `_assemble(agent, resume=True)`；`_assemble:133` `require(entries, ref["capability_id"], ref["kind"])` 在能力停用/撤凭证时抛 `ReferenceError`，先于 `next_handler`。
- **触发**：轮内某能力工具进入 `awaiting_permission` 后，该能力被停用/撤销授权；用户在权限卡点「拒绝」，resume 下发 `USER_CONFIRM_RESULT`（deny）。
- **影响**：续接在装配阶段即抛错，拒绝决定到不了官方引擎，本轮转 error 而非干净「已拒绝，未执行」。设计 §3.19.3 要求「当前凭证撤销…即时阻止新执行」——阻止执行正确，但不应连「拒绝」这一不执行的决定也阻断。
- **最小修复**：续接装配对「全拒绝」决定放行（不重装配），或把可选性重验下沉到 `on_acting` 逐调用门（已有），续接仅做版本/digest 钉扎与身份校验，不在续接入口对 selected 逐项 `require` 可选性。

### S-4 相对路径 Write 把「覆盖」误报为「新建」

- **证据**：`capability_round.py:267-269` `existed = Path(path).exists() if isinstance(path,str) and Path(path).is_absolute() else None`（相对路径恒 None）；`monitor_resources.py:121-127` `action = "modify" if name=="Edit" or existed else "write"`，`existed=None` 为假 → 相对路径 Write 一律记 `write`（新建）。
- **机理**：`_file`（`monitor_resources.py:193`）对相对路径按 `root / path` 解析，但存在性预判未做同样解析。
- **触发**：模型以相对路径 Write 一个已存在文件（模型常用相对路径）。
- **影响**：产物 `change` 标「新建」而非「覆盖」，违反 §8.16.3「本轮首次存在前后的事实区分新建/覆盖，不以 Write 名字等同新建」。
- **最小修复**：`existed` 预判复用 `_file` 的根解析（经 `self.resources.spaces.policy_inputs(self.session)` 取 root 后 `root/path`），再判存在性。

### S-5 终态无最终正文时把中间正文当「模型总结」展示

- **证据**：`Chat.tsx:795-799` `const ids = monitor?.summary?.block_ids; blocks = ...filter(ids === undefined || ids.includes(block.id))`。当 monitor 存在但 `summary===null`（失败/中断轮未落 REPLY_END 总结）时 `ids===undefined` → 取该轮**全部**文本块（含中间叙述）join 后作为 `summaryText`；`TaskMonitorPanel.tsx`（diff 4974-4976）对非空 `summaryText` 标「模型总结」。
- **触发**：失败/中断轮产生了部分正文但无最终正文（`summary=null`）。
- **影响**：把部分/中间正文冒充「本轮最终正文·模型总结」，违反 US-CLI-71「无最终正文则显示真实终态与『暂无总结』」。
- **最小修复**：区分 `monitor===null`（历史未记录，可回退展示消息正文）与 `monitor.summary===null`（有监控但无最终正文 → 返回 null 走「暂无总结」）；仅当 `summary.kind==="model_final"` 且 `block_ids` 非空时取对应块。

## 3. 建议项

### A-1 live 信封 `event_cursor` 透传为死字段，官方 SSE 不发 id

- **证据**：`chat-stream.ts`（diff 1396-1401）以 `event.id` 作 cursor；但钉版官方流 `agentscope/app/_router/_session.py:937/971/992` 仅 `yield f"data: {...}\n\n"`，且 live 帧剥除 `_entry_id`，**从不发 SSE `id:` 行** → `event.id` 恒 undefined，`StreamEnvelope.event_cursor`（`chat-events.ts`）永不落值。
- **影响**：实施交接 §2.2 声称「官方 SSE cursor 可追溯」未在 live 面实现。实际重连恢复经「快照 event_cursor＋attach after」（`useActiveChat.attachRelay`）工作，§8.16-6「不靠本地 seq 推算丢失事件」的意图已满足，无功能损害。
- **建议**：要么删除死透传并据实回写设计/交接（官方钉版不提供逐事件 cursor，追溯粒度为快照级），要么在 main 侧以官方回放 entry_id 真正构造 cursor；避免「声明合规但未命中」。

### A-2 `on_acting` 每次能力工具调用发起云端偏好/组织双读

- **证据**：`capability_round.py` `on_acting`（diff 3737-3745）对能力工具 `await self.directory.read()`（= `pref_get`＋`org_fetch` 两次云端 HTTP）做撤销重验。
- **影响**：逐调用云端往返带来时延；云端不可达时能力工具一律 fail-closed（执行边界 fail-closed 本身合规）。
- **建议**：短 TTL 缓存或复用本轮快照＋轻量撤销探测，降低逐调用开销；保留硬拒即时性。

### A-3 编辑载入的历史引用混入 `/` 候选列表

- **证据**：`Chat.tsx` `startEdit`（diff 2290-2296）把 `sourceRefs`（历史 metadata 快照，`selectable=false`）并入 `references`；`ChatComposer` 候选仅按 kind/名称过滤，历史引用会以置灰候选出现。
- **影响**：与 §3.19.1「未安装不作为候选」轻微出入（不可选、仅置灰展示，无执行风险）。
- **建议**：历史引用仅供 chip 展示（`refsById`），与可选候选目录分离，不进 `/` 候选。

### A-4 核心中间件缺持久回归测试（仅探针）

- **证据**：`tests/test_capability_references_monitor.py` 6 例覆盖 parts 校验/目录/资源适配/版本单调/迁移/截断；但 `CapabilityRoundMiddleware` 的装配、`on_acting` 证据语义（invoked/denied/executed）、续接钉扎与拒绝路径无持久定向例，仅 `public_api_probe.py` 一次性取证。
- **影响**：S-2/S-3/S-4 这类证据/装配不变量无回归网，后续改动易复发。
- **建议**：补「已拒绝 executed=False」「续接版本变化拒装配」「相对路径覆盖记 modify」等定向例（直调真实中间件＋官方公开类型，非假执行器）。

### A-5 目录授权拒绝未落审计（一致性）

- **证据**：`attachment_service.py`（diff 229-230）`entry_kind=="directory" and operation!="system_open"` 直接返回 `ATTACHMENT_DENIED`，相邻 denied 分支均 `_audit_grant`。
- **建议**：补审计落痕，与既有拒绝路径一致（元数据级）。

## 4. 无问题面核查方式（逐条给证据）

1. **官方能力复用（重点 1）**：新增内核文件仅公开导入（`capability_round.py:11-15`、`monitor_resources.py:13-14`、`chat_monitor.py:9-10`，grep 无 `agentscope.*._*`/monkeypatch）；`dataclasses.replace(Skill, name="cap_"+cid)` 唯一运行名（`capability_round.py:159`），`agent.toolkit = Toolkit(...)` 实例级替换不改共享 base（探针 `instance_isolation:true`）；引用读面 `ReferenceDirectory` 只读不调 `setEnabled`；续接按 `reply_id` 回读 `monitor_json` 快照并钉扎 version/digest（`capability_round.py:128-156`）。✔
2. **证据语义（重点 2）**：官方 `_agent.py:2560-2670` 权限检查（含产品 `PermissionRule`，`space_policy.py`/`attachment_policy.py` 经 `on_reply` 注入）先于 `_acting`（on_acting 钩子），故 on_acting 进入＝已过审批；`TOOL_CALL_START` 记 `requested`、`REQUIRE_USER_CONFIRM` 记 `awaiting_permission`（`_observe`），不算执行；`ToolResultState` 为 StrEnum 四态全覆盖（`_response.py:57-62`，无 KeyError）；`add_call` executed 取 OR、终态不被迟到事件覆盖（`chat_monitor.py:44-56`）；终态未调用派生「本轮未调用」（`TaskMonitorPanel` diff 5018）。✔（S-4/S-5 为其中两处偏差，已列）
3. **安全与归属（重点 3）**：装配在计费预检之后（REPLY_START 先 yield，`capability_round.py:66-70`＋`billing_gate.py`）；monitor 白名单 `projectMonitorRound` 剥未知字段、`state_updated` 丢弃不透传 permission_context（`chat-event-projection.ts` diff 1246-1247）；资源仅 attachment_id/title/去敏 URL，无绝对路径；`display_url`/`safeSourceUrl` 拒 userinfo/query/fragment/秘密路径；目录仅 system_open（`attachment_service.py` diff 229/238）；tool 登记不占 upload 额度（`attachment_store.py` diff 316/340/350）、不进 owner 清单（`attachment_service.list_owner` diff 220）。✔
4. **一致性（重点 4）**：send/edit 同走 `validate_references`＋`validate_parts`；`content_parts` 进 `canonical_payload_json`→`dispatch_digest`（`chat_store.py:67-114`），同键异引用 409；unknown 只 reconcile 不重发；草稿按 `account:owner_type:owner_id` 隔离（`Chat.tsx` ownerKey）；live/snapshot/history/round 四面同用 `monitor_view`（`chat_monitor.py:16-23`）；`mergeMonitors` 按 `local_version` 单调归并、event_id 不跨代际去重（`useActiveChat.ts` diff 2927-2936）；截断清被截断轮 monitor＋仅属该轮 tool 登记/授权、不删文件、其他轮保留（`chat_edit_recover.prune_truncated_evidence`＋定向例 `test_truncation_clears_round_evidence_not_files`）。✔（S-1 为草稿清理偏差，已列）
5. **数据与迁移（重点 5）**：`db.py:_upgrade_monitor_v3` 仅加三列、`PRAGMA table_info` 幂等；v2 库不重放旧迁移（`version<2` 分支门控）；`local_schema.sql` 三列登记与 §2.7.2 一致；定向例 `test_v2_to_v3_migration_is_additive` 证旧行保留、不重建；真实库升级仍待授权（交接 §6-2）。✔
6. **工程纪律（重点 6）**：新增/改动内核文件均 ≤400 行（`capability_round.py` 388、`attachment_store.py`/`chat_edit.py` 400，wc 实证）；无第二套 store/总线/编辑器/鉴权/配置面（monitors 在 useActiveChat、唯一官方总线、Sender slotConfig、引用只读）；渲染层新文件无 electron 导入（grep 实证）；注释中文；§3.19/§8.16/§2.7.2 回写与实现一致，§8.16.3 Toolkit 相邻文本块拼接约束对应 `json_documents` 连续 JSON 解析。✔
7. **测试质量（重点 7）**：新增后端例断言真实业务不变量（parts 一致性/插件组件去重/资源适配/版本单调/迁移增量/截断证据），非胶水假执行器；前端适配（textarea→contenteditable、fireEvent.change→userEvent.type）未削弱原断言。✔（A-4 为中间件覆盖缺口，B-1/S-1 为未覆盖路径，已列）

## 5. 供宿主转编码负责人的修正清单

| 编号 | 严重级 | 落点 | 修正要点 |
|---|---|---|---|
| B-1 | 阻塞 | Chat.tsx:499/519/552 · main/chat.ts:104/141 | parts 与 text 同源归一，保证 contentText(parts)===payload.text；补尾随空白发送例 |
| S-1 | 应修 | Chat.tsx:284-296 | 受理清草稿只判本次 cmid 占位，非全会话扫描 |
| S-2 | 应修 | capability_round.py:130/168-171 | 新轮 chosen 收敛引用项＋组件＋默认面；非引用连接器逐能力容错 |
| S-3 | 应修 | capability_round.py on_reply 续接/_assemble:133 | 续接拒绝决定放行，可选性重验下沉逐调用门 |
| S-4 | 应修 | capability_round.py:267-269 · monitor_resources.py:121-127 | existed 预判按执行根解析相对路径 |
| S-5 | 应修 | Chat.tsx:795-799 | summary=null 走「暂无总结」，仅 model_final 取最终块 |
| A-1~A-5 | 建议 | 见各条 | 死 cursor 据实回写/逐调用缓存/历史引用分离/中间件回归例/目录拒绝审计 |

修正后由评审负责人复核（复核轮另行委派）。B/E 面（真实浏览器/外部依赖/真机/冒烟）仍待有 GUI 与受控外部依赖的环境按交接 §4 命令补验收，不在本轮静态评审范围内宣称通过。

---

## 6. 复核轮（2026-12-04，修正轮交付复核）

> 输入：实施交接 §7（修正逐项证据）、刷新 scoped.diff（317KB，52 文件）、验收报告 D1/D2/B1。
> 方法：逐项下钻工作区真实文件＋钉版源码取证；门禁取**真实退出码**（非管道）；D1 验收复现例独立单跑。只评不改。

### 6.1 原清单逐项复核结论

| 编号 | 结论 | 证据 |
|---|---|---|
| B-1 | **通过** | `shared/chat-capabilities.ts:83 trimContentParts` 仅裁首/末文本项首尾空白；`Chat.tsx:502-503` send 以 `contentText(trimContentParts(parts))` 为 text 真源、`:536-537` submitEdit 同口径，parts 与 text 恒同源；非空守卫 `trimmed===""` 保留（纯标签仍拒发）；main/内核校验口径未改、幂等摘要仍含 parts。Chat.test「B-1 尾随空白」断言 `payload.text==="尾随空白"` 且 `contentText(parts)===text`，绿。 |
| D1 | **通过** | `Chat.tsx:254/304` `window.uwork?.attachments/capabilities`、`CapabilityChip.tsx:16` 三重可选链；passive effect 根守卫覆盖同型落点。**独立单跑验收复现例** `pnpm vitest run Chat.test.tsx` 真实退出 **0**（40 passed，无未处理异常；验收轮为 37+1 error 退出 1）。 |
| S-1 | **通过** | `Chat.tsx:287-290` 受理清理只判 `placeholder_${sent.cmid}` 终态（sentRef 记 cmid，`:530`）；`useActiveChat.settleCurrent` 失败/中止占位落 error/interrupted 生命周期解除输入阻塞。Chat.test「S-1 先失败后成功」断言第二次受理后输入框清空，绿。 |
| S-2 | **通过（附建议 N-3）** | `capability_round.py:177` 新轮 `chosen=sorted(required)`（仅引用＋组件）；`:186/267` 默认 MCP 经 `mcps=default_mcps` passthrough。**钉版源码取证**：`agentscope/tool/_toolkit.py:523-537` `get_tool_schemas` 对 group.mcps 逐客户端 `try/except→logger.warning+skip`（注释「One unreachable MCP must not take the reply down」），确恢复官方原规则容错；引用连接器硬门保留（`:228-238` 缺位/发现失败抛断）。 |
| S-3 | **通过** | `capability_round.py:168-177` 续接入口取消可选性硬门，仅版本/digest 钉扎（`:211-216` 变化抛断）；缺位/停用生成 `_failed_snapshot` 不抛（`:201-207/230-237`），拒绝决定可达 next_handler；`on_acting:311-319` 逐调用可选性/撤销重验门仍在。test_resume_pins_version_and_allows_deny_after_disable 绿。 |
| S-4 | **通过** | `capability_round.py:328-335` 相对路径按 `policy_inputs[0]/path` 解析后预判 existed，与 `_file` 同口径；`monitor_resources.py:121-127` 覆盖记 modify。**留痕诚实**：官方 2.0.12 Write 实测拒相对路径，测试以真实落盘事实＋官方 ToolResponse 验证预判归类，未假称官方接受相对路径。 |
| S-5 | **通过** | `Chat.tsx` summaryText：monitor 存在且 `summary===null`/`block_ids` 空 → return null（暂无总结）；monitor 缺失 → 历史回退；仅 model_final 非空块取最终块。Chat.test「S-5」＋TaskMonitorPanel.test 三例断言「暂无总结」无「模型总结」标签，绿。 |
| D2 | **通过（附建议 N-3）** | 后端 6→15 例：发送级四态安全门直调真实 `ChatSendService.send`（official=object()，拒绝先于官方）、中间件 loaded/invoked/executed=True 与 denied/executed=False 走**真实 Agent＋官方 Toolkit/PermissionEngine**（模型拦截零外部请求，非假执行器）、续接钉扎、merge_resources 去重留证据、tasks_after 本轮过滤＋沿用。前端 +8：B-1/S-1/S-5、浮层触发/URL 斜杠不触发/空候选 Enter 不发送、面板「本轮未调用」派生/总结/覆盖不足，均真实断言，未削弱原断言。 |
| A-1 | **通过** | chat-stream.ts/chat-events.ts 死 cursor 透传已删（grep 无 event_cursor，且退出 diff 文件清单）；设计 §8.16-6 据实回写「重连追溯粒度为快照级 event_cursor（钉版 live 不发逐事件 SSE id，主进程不做死透传）」，与代码一致。 |
| A-3 | **通过** | `Chat.tsx:111/828` 历史引用独立 `historyRefs` 经 `snapshots` prop 仅供 chip 命名（`ChatComposer.tsx:118 refsById`）；候选 `candidates` 仅用 `references`，历史引用不进 / 候选。 |
| A-5 | **通过** | `attachment_service.py` 目录非 system_open 拒绝前补 `_audit_grant("",nonce,operation,"denied",None)` 元数据落痕。 |
| A-2 | **留痕确认** | 逐调用云端重验保留 fail-closed；TTL 缓存另期，未修，留痕一致。 |
| 纪律 | **通过** | 修正轮未触碰图标轮已提交面（diff 中 CapabilityDefaultIcon 仅为 import/复用，git status 该些文件干净）；内核单文件最大 400（capability_round 392）；新增内核代码仅公开导入、无 monkeypatch；渲染层无 electron 导入。 |

### 6.2 复核轮新发现问题

#### N-1（阻塞）必需门禁 kernel-lint 稳定红，全部归因本轮新增测试文件

- **证据（真实退出码，非管道）**：`make kernel-lint` 的 ruff 命令为 `cd uwork-client/backend && uv run ruff check .`（Makefile:114）。实跑 `.venv/bin/ruff check .` → **TRUE_EXIT=1，Found 55 errors**，全部落在本轮新增 `tests/test_capability_references_monitor.py`：
  - **20× F821 Undefined name `Any`**（文件缺 `from typing import Any`；`from __future__ import annotations` 使注解惰性求值，故 pytest 运行期不报、429 绿，但 ruff 静态判未定义）；
  - 28× E501 行超 100；3× F401 未用导入（`AgentState`/`init_install_db`/`Toolkit`）；2× F811 重复导入（函数内再 import `AgentState`）；2× I001 导入未排序。
  - mypy 真实退出 0（90 files，范围=uwork_kernel 包，**不含 tests**，故掩盖）。
- **归因**：55 处全在本轮新增文件，既存后端 ruff 为 0；实施交接 §7「ruff 0」与真实门禁不符（疑按 `ruff check uwork_kernel` 包级跑，排除 tests，而门禁是 `ruff check .`）。
- **影响**：必需门禁红 → 不具备合入条件（与验收 D1 同性质的门禁阻断，只是从 vitest 转移到 kernel-lint）。
- **最小修复**：补 `from typing import Any`；清未用/重复导入；排序导入；折行≤100。修后 `ruff check .` 须真实退出 0。

#### N-2（应修）observe 映射名修复残留两处同型漏面（Skill 能力调用证据丢失）

- **证据**：
  - (a) `chat_monitor.py:130-133` REQUIRE_USER_CONFIRM 仍用原始 `call.name` 记 awaiting_permission；钉版 `RequireUserConfirmEvent.tool_calls: List[ToolCallBlock]`（`_event.py:451`）其 `.name` 为原始工具名 `"Skill"`，不匹配能力工具面 `"Skill:cap_<cid>"` → Skill 能力调用的「等待确认」态不记入能力（停留 requested）。
  - (b) `capability_round.py:97` 续接恢复 `self.calls[block.id]=block.name`（原始名），`call_inputs` 未恢复；续接轮 TOOL_RESULT_END（`chat_monitor.py:137`）用原始名 → 已执行 Skill 能力调用的 succeeded/denied 终态不归属，停留 invoked，面板 `used=executed&&succeeded` 误派生「本轮未调用」。钉版续接不重发 TOOL_CALL_END（探针 resume_events 仅 TOOL_RESULT_*），故映射名无从重建。
- **取证**：`ToolCallBlock.name`/`.input`（`_block.py:158`）——续接可用 `_mapped_tool_name(block.name, block.input)` 重建映射名；REQUIRE_USER_CONFIRM 可用中间件已映射的 `calls.get(call.id, call.name)`。
- **影响**：与本轮所修「observe 原始名漏映射」同类的残留漏面；(b) 直接违反 US-CLI-71「实际执行成功不得显示本轮未调用」。D2 测试覆盖原轮 requested/result 映射，未覆盖 REQUIRE_USER_CONFIRM 与续接 result 两路径。
- **最小修复**：REQUIRE_USER_CONFIRM 用映射名（calls 已含）；续接恢复 calls 时按 block.input 重建映射名。补两条定向例（Skill 等待确认归属、续接 Skill succeeded 归属）。

#### N-3（建议）S-2 定向例弱于其名，passthrough 容错仅靠源码取证

- **证据**：`test_unrelated_broken_connector_does_not_block_referenced_round` 的 `LocalWorkspace` 未 `add_mcp`/`ensure_session`（grep 无），故障连接器根本不在默认 MCP 面；断言 `capabilities==["aaaaaaaaaaaa"]` 仅证 chosen 收敛，未真正 exercise「默认面含不可达客户端经 get_tool_schemas 跳过仍不阻断」。
- **影响**：S-2 修复本身源码正确（已取证 _toolkit.py:523-537），但该例对 passthrough 容错无回归网。
- **建议**：补「默认 MCP 面含不可达客户端，引用轮仍 loaded 成功」用例（真实 add_mcp 一个坏客户端入 ws）。

#### N-4（建议）测试文件 lint 卫生（与 N-1 同根）

- 缺 `Any` 导入、未用/重复导入、超长行；修 N-1 即消除。另：tests 不在 mypy 范围，`Any` 未定义被运行期惰性注解掩盖，建议测试纳入 lint 时一并收敛。

### 6.3 整体复核结论

**仍有阻塞，不具备合入条件。**

- 原 §5 清单 B-1/D1/S-1~S-5/D2/A-1/A-3/A-5 修复**本身正确**，逐项取证通过；D1 验收复现例独立单跑退出 0；scope/预算/公开 API 纪律合规。
- 但复核发现 **N-1（阻塞）**：必需门禁 `make kernel-lint`（`ruff check .`）真实退出 1，55 处错误全在本轮新增测试文件，实施交接「ruff 0」与真实门禁不符；**N-2（应修）**：observe 映射名修复残留 REQUIRE_USER_CONFIRM 与续接 result 两处同型漏面，致 Skill 能力调用证据丢失/误派生「本轮未调用」。
- 放行条件：修 N-1 使 `ruff check .` 真实退出 0（阻塞）＋修 N-2 补两条定向例（应修）；N-3/N-4 建议同批。修后由评审负责人再复核。B/E 面（真机/外部依赖/冒烟，B1 单实例锁阻塞）与真实库 v3 迁移（M1 待授权）维持未验证，不在本轮宣称通过。

---

## 7. 复核 3（2026-12-04，修正轮 2 交付复核）

> 输入：实施交接 §8、刷新 scoped.diff（344KB）、acceptance 复验轮（D1-R/D3~D7）、用户真机 U1~U5。
> 方法：门禁取真实退出码；Chat.test 独立单跑 ×5 验竞态；钉版源码取证块 ID 轴；逐项下钻工作区真实文件。只评不改。

### 7.1 逐项复核结论

| 编号 | 结论 | 证据 |
|---|---|---|
| N-1 | **通过** | 实跑 `make kernel-lint`（`ruff check .`＋mypy）真实退出 **0**（All checks passed!／90 files 0）；测试文件补 `typing.Any`、清未用/重复导入、排序、折行，55 处错误清零。 |
| N-2(b) 续接映射 | **通过** | `capability_round.py:98` 续接 `self.calls[block.id]=_mapped_tool_name(block.name, block.input)` 重建映射名；新例 `test_mcp_capability_awaiting_and_resume_result_attributed` 走**真实 stdio MCP＋官方审批/续接**，断言 awaiting executed=False、续接 succeeded executed=True，隔离根实跑 16 passed 退出 0。 |
| N-2 connect 重连 | **通过（附建议 N-6）** | `capability_round.py:241-242` 仅对**引用的** stateful 断连客户端补公开 `client.connect()`；`:249-251` 以新发现实例替换旧工具防重复/闭客户端。公开 API、不绕 PermissionEngine（执行仍走官方引擎＋on_acting 逐调用门）；凭证门仍在（require/selectable 前置＋on_acting 重验）；重连失败→装配显式失败 fail-closed。最小、安全。 |
| N-2(a) 等待确认映射 | **未通过（应修，声称不实）** | `chat_monitor.py:131` REQUIRE_USER_CONFIRM 仍 `cname=call.name`（原始名），**未用映射名**；Skill 能力调用（name="Skill"≠"Skill:cap_<cid>"）awaiting_permission 仍不归属。实施 §8「REQUIRE_USER_CONFIRM 用映射名（calls 已含）」与代码不符；新例仅覆盖 MCP（名直接匹配），无 Skill awaiting 例。详见 §7.2 N-2a。 |
| D1-R | **通过** | `Chat.tsx:631-632` loadEarlier `window.uwork?.chat` 守卫＋try/finally；S-5 断言改 `await waitFor(...暂无总结...)` 消竞态**而非掩断言**（仍断言暂无总结存在＋模型总结 absent）。**Chat.test 独立单跑 ×5 全退出 0**（41 passed，无未处理 rejection），复验轮 1/7 红已消除。 |
| D3 | **通过** | `chat-smoke.ts:191` 就绪选择器 `textarea`→`[contenteditable="true"]`；smoke:chat SMOKE_PASS（实施日志）。 |
| D4 | **通过** | 候选行 `ref.publisher||ref.origin`＋同名 `capability_id.slice(-4)` 尾段＋`title=display_name（full id）`；身份键仍 capability_id（`cap:<id>`，不按名称解析），与图标轮 canonicalName 身份口径一致。ChatComposer.test「D4 同名候选区分」绿。 |
| D5 | **通过** | `matchTrigger(before)` 纯函数基于**光标前文本** `(?:^|\s)(\/[^\s/]*)$`（起点/空白后/标签后均可触发，后有内容不影响）；`updateLayer` 读选区、`insertRef` 插入前恢复 savedRange 防「/收」残留。负例保留：`前置文字/后续`/URL/`路径a/b` 均 null（测试断言）。mid-text 光标态 jsdom 不可模拟留痕、真机待补。 |
| D6 | **通过** | `ChatComposer.tsx:251` onCompositionEnd→composing=false＋updateLayer() 刷新候选；「D6 组字确认刷新」例绿。 |
| D7 | **通过** | 模块级 `draftMemory` Map（`Chat.tsx:104`）按 `accountId:owner_type:owner_id`＋`account:<id>` 槽；初始化只读当前账号槽；切账号/退出 `clear()`（288-289）→无跨账号泄漏；受理 `delete(sent.key)`（316）；卸载保存（325-330）；纯内存无磁盘持久化；`resetDraftMemory` 仅测试隔离。「D7 跨页卸载/回页保留」例绿（真 unmount/remount 断言）。 |
| N-3 | **未通过（建议，声称不实）** | `test_unrelated_broken_connector…`（工作区与 diff 一致）**仍用 `_round_env`（ws 无 default_mcps 坏客户端）**，仅断言 chosen 收敛；实施 §8「补真实坏客户端入默认 MCP 面（default_mcps＋分区连接）」与代码不符（default_mcps 坏客户端只在另一 MCP 例）。passthrough 容错仍无回归网，靠官方源码取证。详见 §7.2 N-3。 |
| U1/U2/U5 | **通过** | `chat.css:898` `.uw-chat-body.has-monitor` 才 flex（`Chat.tsx:940` 仅 monitorOpen&&!emptyDraft 挂类）；无面板 `.uw-chat-col` 恢复 max-width:860px 居中；`.uw-chat-main{flex:1;min-width:0;min-height:0;height:100%}` 消息列防裁切、右列通高（align-items:stretch）；渲染结构 uw-chat-main 含消息列＋确认卡（hitl-slot）＋输入框，TaskMonitorPanel 为右列兄弟；监控空态 `Empty styles image height:40`（TaskMonitorPanel.tsx:83）。 |
| U3/U4 | **通过** | `.uw-cap-chip{background:transparent;color:inherit}` 单层表面、文字继承上下文（气泡/输入区同组件同视觉）；资产 logo `<img>` 直渲无底砖、默认图标仅一层 `uw-cap-chip-brick` 软底砖。 |
| 冒烟隔离 | **通过** | `index.ts:249-252` 仅 smokeKernel/smokeChat 设隔离 userData（smokeRoot/electron-profile），生产保持 configureAppIdentity canonical userData；隔离 profile 不与用户持锁实例争锁；锁失败 smoke 显式 `SMOKE_FAIL single_instance_lock` exit 1、生产 app.quit() 不变；smoke 免 registerInviteProtocol 系统副作用。**生产单实例语义未改**。 |

### 7.2 复核 3 新发现/残留问题

#### N-2a（应修，残留＋声称不实）REQUIRE_USER_CONFIRM 仍用原始名，Skill 等待确认不归属

- **证据**：`chat_monitor.py:130-133` mark 闭包 `cname: str = call.name`（原始工具名）；全文件无 `calls.get(call.id)`。钉版 `RequireUserConfirmEvent.tool_calls: List[ToolCallBlock]`，`.name="Skill"`≠能力工具面 `"Skill:cap_<cid>"` → add_call 不匹配 → Skill 能力调用 awaiting_permission 丢失（停留 requested）。
- **声称不符**：实施 §8 称「REQUIRE_USER_CONFIRM 用映射名（calls 已含）」，代码未改；新 MCP 例名直接匹配，不覆盖 Skill 映射路径。
- **影响**：Skill 能力调用进入审批时面板不显「等待确认」（终态经 N-2b 续接修复已正确）。违 US-CLI-71 证据粒度。
- **最小修复**：mark 用 `calls.get(call.id, call.name)`（calls 已含映射名）；补 Skill awaiting 归属定向例。

#### N-5（应修，新发现·根因确认）总结区「暂无总结」而内核 summary 非空——块 ID 不同轴

- **根因（钉版源码取证）**：
  - 内核 `summary.block_ids` 取 `agent.state.get_reply_message` 的 TextBlock.id（`chat_monitor.py` REPLY_END）；官方 reply 消息 content＝`list(completed_response.content)`（`_agent.py:1864`），即**模型侧 TextBlock.id**（`_block.py:18` default_factory=_generate_id）。
  - 渲染层 **live** 助手块 id 来自 `TextBlockStartEvent.block_id`（`UWorkChatProvider.ts:435`），而官方流式该 id＝`block_ids["text"]=_generate_id()`（`_agent.py:3980`）——**另行生成，与模型侧 id 不同**。
  - `Chat.tsx` summaryText 以 `ids.includes(block.id)` 过滤：live 构建的消息块 id（流式 id）∉ summary.block_ids（模型 id）→ 过滤空 → return null → 「暂无总结」，尽管内核 summary 非空。
- **触发面**：会话态消息由 live 流构建且未经历史替换（终态补读只取 getRound 监控、不重拉历史）→ 失配；历史/快照视图块 id＝模型 id＝summary.block_ids → 匹配正常。故缺陷专属于 live 会话视图，与 smoke:chat 会话态截图一致。
- **影响**：违 US-CLI-71「终态可引用本轮最终正文标模型总结」——有最终正文却显示暂无总结。
- **最小修复（任选其一，须同轴）**：① 内核 summary 改记流式 TextBlockStartEvent.block_id（中间件 observe 捕获文本块 id）；或 ② 渲染层 summaryText 在 target 按 reply_id 命中后，block_ids 无匹配时回退该消息文本块（该消息即本轮最终回复）；或 ③ main 投影统一块 ID 轴。补「live 会话态有最终正文显示模型总结」定向例。

#### N-3（建议，残留＋声称不实）S-2 例未真正构造坏客户端入默认面

- **证据**：`test_unrelated_broken_connector…` 仍 `_round_env`（`LocalWorkspace(workdir)` 无 default_mcps），坏连接器 bbbbbbbbbbbb 仅安装未入 ws.mcps；断言只证 chosen 收敛。实施 §8「default_mcps 含不可达客户端」不实。
- **建议**：真实 `default_mcps=[不可达 MCPClient]` 入 ws，断言引用轮仍 loaded 成功（passthrough 容错回归网）。S-2 修复本身源码正确（`_toolkit.py:523-537` 已取证），不阻断。

#### N-6（建议）stateful 续接重连/list_tools 失败仍抛断，拒绝决定该路径不可达

- **证据**：`capability_round.py:241-244` 续接时 `connect()`/`list_tools()` 失败未被 `_failed_snapshot` 包裹（仅 client is None 与 entry 不可选有 resume 容错），抛 CAPABILITY_ASSEMBLY_FAILED → 阻断该轮拒绝决定（S-3 同型残留，窄于原 S-3：仅 stateful 重连失败路径）。
- **建议**：续接装配对 connect/list_tools 失败亦生成 failed 快照不抛断，保拒绝可达；补定向例。

### 7.3 整体复核结论

**门禁阻塞已解除，但仍有应修缺陷未关闭——不宣称完全通过。**

- **N-1 阻塞关闭**：`make kernel-lint` 真实退出 0；Chat.test ×5 全绿（D1-R 竞态消除）；后端定向 16 passed；smoke:kernel/chat SMOKE_PASS；生产单实例语义未改。门禁面通过。
- **D1-R/D3/D4/D5/D6/D7/U1~U5/冒烟隔离/N-2(b)/connect** 逐项取证通过。
- **仍开放**：**N-2a（应修）** REQUIRE_USER_CONFIRM 原始名残留（声称已修不实）；**N-5（应修·新发现根因确认）** 总结块 ID 不同轴致 live 会话态「暂无总结」；**N-3（建议）** S-2 例未真构造坏客户端（声称不实）；**N-6（建议）** stateful 续接重连失败阻断拒绝。
- **合入判定**：门禁绿但 N-2a/N-5 两项应修违反 US-CLI-71 证据/总结 GWT，且实施 §8 对 N-2a/N-3 的声称与代码不符——**建议列为合入前必修**，修 N-2a/N-5（＋N-3/N-6 建议同批）并据实更正实施声称后，由评审负责人再复核。B/E 面（真机输入法/mid-text 光标、真实外部模型连接器、已受理轮流式/重连/真机打开）与真实库 v3 迁移（M1）维持未验证/待授权，不在本轮宣称通过。

---

## 8. 复核 4（2026-12-04，修正轮 3 收敛复核）

> 输入：实施交接 §9（含据实更正）、刷新 scoped.diff（364KB）、acceptance 复验 3（D8/D9/D10）、用户 U6。
> 方法：门禁真实退出码；Chat.test 独立单跑 ×3；后端定向隔离根实跑；钉版源码取证 Skill 恒 ALLOW；全仓 add_call 落点审计。只评不改。

### 8.1 逐项复核结论

| 编号 | 结论 | 证据 |
|---|---|---|
| N-2a mark 真改 | **通过** | `chat_monitor.py:172-175` mark 闭包 `cname=calls.get(call.id) or call.name`（真改，非 no-op）；**全仓 add_call 落点审计无残留**：on_acting `mapped_name`（capability_round:329/358）、TOOL_CALL_END/RESULT_END `calls.get`（chat_monitor:166/191）、REQUIRE `calls.get or name`（175）、续接重建映射（capability_round:98）——全部映射名。 |
| N-2a Skill 恒 ALLOW 留痕 | **通过（诚实）** | 钉版 `tool/_builtin/_skill.py:79-86` SkillViewer.check_permissions 返回 `PermissionBehavior.ALLOW` → Skill 等待态官方不可达；§9 据实留痕「不再声称 Skill 等待路已修」，等待归属以 MCP ASK 路覆盖（MCP awaiting/resume 例）。不再有不实声称。 |
| N-5/D8 同轴回退 | **通过（附建议 N-7）** | `Chat.tsx` summaryText：target 按 `reply_id===monitorReplyId` 命中＝本轮最终回复（**无跨轮/跨消息泄漏**）；S-5 守卫保留（monitor 存在且 summary null/空块→暂无总结）；`block_ids` 失配（blocks.length===0）回退该消息文本块；历史同轴仍精确过滤（回退不触发，**不回归**）。D8 例「live 流式块 ID≠模型块 ID 仍显示模型总结」真断言（stream-block-id vs model-block-id＋REPLY_END→模型总结＋流式最终结论），Chat.test ×3 全 0（42 passed）。 |
| D9 内置工具全链 | **通过** | `add_call` 未匹配能力→落 `monitor.calls`（builtin），`matched` 标志保能力归因只算能力工具；全链同源：pending 默认含 calls（pending_reply_store:201）→共享 `TaskMonitor.calls`（chat-capabilities:48）→主投影 `input.calls`（chat-monitor-projection:76）→面板进展区 `monitor.calls`＋能力 calls 分列（TaskMonitorPanel:104/110），能力使用派生仍只算 `assembled.calls`（155）。`test_builtin_tool_execution_recorded_in_monitor_calls` 真实 Read 执行断言 `capabilities==[]`＋`calls[0] Read/succeeded/executed=True`。 |
| D10 shell/宽/align | **通过（draft 翻转接受留痕）** | `chat-composer.css:9` shell `position:relative`；`.uw-cap-popover{width:100%}`；`ChatComposer:269 align offset[0,-16]` 补偿壳边距＋`getPopupContainer=shellRef`。会话态 rect 真断言（chat-smoke:310-311 `pop.bottom≤shell.top+1`、`|pop.width-shell.width|≤2`）。**draft 翻转判定：接受留痕**——rc-align autoAdjustOverflow 为官方防裁切行为，draft 顶部空间不足翻下方仍贴近输入卡、宽度随卡；会话态（主用态）满足 brief「上方＋宽度随卡」；强制上方会裁切违「不遮挡」原则，故属可接受降级，非应修。 |
| U6 双主题左对齐 | **通过** | `chat-composer.css:396-399` `.uw-composer-shell textarea,[contenteditable]{text-align:left}` 两面覆盖；hero/预置居中保留（chat.css empty center）；冒烟 computed textAlign=left 断言（chat-smoke:196）＋双主题截图。 |
| N-3 坏客户端名实相符 | **通过** | `_round_env` 工作区 `default_mcps=[MCPClient(name=bbbbbbbbbbbb, HttpMCPConfig url=http://127.0.0.1:9/mcp)]` 真实注入不可达客户端入默认面；S-2 例引用轮仍 loaded——passthrough 容错有回归网，名实相符（更正上轮不实）。 |
| N-6 fail-closed 续接 | **通过** | `capability_round.py:228-243` connect/list_tools try/except，resume 失败→`_failed_snapshot(...previous.tools)` 保留原工具面维持证据归属、continue 不抛断→拒绝可达；新轮失败仍 raise（硬门保留）。`_failed_snapshot`（chat_monitor:57）tools 参数保留原面。`test_resume_reconnect_failure_fail_closed_deny_reachable` 不可启动命令工作区＋deny 续接，断言 assembly=failed／calls[0] denied／executed=False。不绕权限（执行仍官方引擎＋on_acting 门）。 |
| 预算内聚 | **通过** | capability_round **397**、chat_monitor **216**（均≤400）；`_mapped_tool_name`/`_failed_snapshot` 内聚 chat_monitor，逻辑不变（映射/失败快照行为一致）；kernel_budget 护栏 0。 |
| §9 据实更正 | **通过** | §9 抬头明确更正两处上轮不实声称（① REQUIRE 映射替换静默 no-op 本轮真改＋落点断言；② S-2 坏客户端本轮真实注入）；N-2a 行诚实留痕 Skill 恒 ALLOW 不再声称已修。更正完整据实。 |
| 门禁/纪律 | **通过** | `make kernel-lint` 真实退出 **0**（ruff All checks passed＋mypy 90 files 0）；后端定向隔离根 **18 passed 0**；Chat.test ×3 **42 passed 0**；图标轮已提交面 git status 干净（未触碰）；公开 API 纪律保持。 |

### 8.2 复核 4 新发现（仅建议级）

#### N-7（建议）D8 live 回退取整条消息文本块，多文本段轮可能含中间叙述

- **证据**：`Chat.tsx` summaryText 回退分支 `blocks = target.message.blocks.filter(type==="text")` 取该消息**全部**文本块。live 视图下一条 reply 消息可累积多段文本（ReAct 中间叙述＋最终答）；`summary.block_ids`（模型 id）本可精确标识最终块，但 live 流式 id 不同轴无法匹配，回退遂含中间叙述。
- **边界**：仍限本轮自身消息（无跨轮/跨消息泄漏）；历史权威视图精确过滤不受影响；最终答必含其中；较上轮「暂无总结」为严格改善。D8 例单文本块未覆盖多段情形。
- **影响**：live 多文本段轮「模型总结」可能略宽于「最终正文」（US-CLI-71 精度轻微出入），非证据伪造/泄漏。
- **建议**：回退时取末段文本块或按 `summary.block_ids` 数量/顺序对齐取尾部 N 块；补多文本段 live 例。不阻断合入。

### 8.3 整体合入判定

**通过（可合入）。**

- 上轮全部应修项已真修并取证关闭：**N-2a**（mark 真改＋全仓映射名审计无残留＋Skill 恒 ALLOW 诚实留痕）、**N-5/D8**（同轴回退，无泄漏、历史不回归）；建议项 **N-3**（坏客户端名实相符）、**N-6**（fail-closed 续接拒绝可达不绕权限）亦关闭。
- 新增 **D9**（内置工具全链＋能力归因分离）、**D10**（shell/宽/align，会话态 rect 达标；draft 翻转接受留痕）、**U6**（双主题左对齐＋hero 居中）逐项通过；预算内聚行为不变；§9 据实更正完整。
- 门禁全绿（kernel-lint 0／后端 18／Chat.test ×3 42／smoke:kernel/chat SMOKE_PASS）；scope 未触图标轮；公开 API 纪律保持。
- **唯一开放项为建议级 N-7**（live 回退精度），不阻断合入，可另期收敛。
- **维持未验证（不宣称通过）**：B/E 面（真机中文输入法/mid-text 光标、真实外部模型连接器、已受理轮流式/重连/真机打开资源）与真实账号库 v3 迁移（M1 待备份授权）；云端孤儿 ID/87 历史断链只留痕。合入后按既有授权流程补 B/E 验收与真实库迁移。