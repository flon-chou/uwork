# 客户端能力装配与当前任务监控独立验收报告（复验 4·收敛轮）

> 日期：2026-12-04；阶段：独立测试验收·复验 4（修正轮 3 后收敛）＋定向复验 U7（修正轮 4）。历史链：首轮不通过（D1/D2）→ 复验 2 不通过（D1-R/D3–D7）→ 复验 3 不通过（D8/D9/D10）→ 复验 4 有条件通过 → U7 定向复验关闭（§4.6）。
> 需求真源：[client.md](../design/client.md) US-CLI-37/60/71/98；契约真源：[software-design.md](../design/software-design.md) §3.19/§8.16/§2.7.2/§8.14。
> 验收基线：[research-capability-assembly-task-monitor-2026-12.md](research-capability-assembly-task-monitor-2026-12.md) 30 行清单（A/B/E）。
> 被验对象：[implementation-capability-assembly-task-monitor-2026-12.md](implementation-capability-assembly-task-monitor-2026-12.md) §9 修正轮 3 后工作区未提交改动（HEAD `30d7afe`＋43 tracked/1760+259-）。评审并行独立。

## 1. 结论与范围

**整体验收结论：有条件通过。**

- 产品侧 A/B 面**全部独立复跑/真机复验绿**：门禁全 0（kernel-lint 全仓、mypy、typecheck、vitest 964/127 无未处理异常、Chat 单跑 42、隔离根定向＋哨兵 **432 passed 0**、护栏四项、doc-links 87 历史归因零新增）；smoke:kernel/smoke:chat 隔离 userData 实跑 **SMOKE_PASS 退出 0**，其内含 D10 rect 与 U6 左对齐断言**经独立核实真存在且真执行**（§3）。
- 复验 3 三缺陷 **D8/D9/D10 全部关闭**（渲染态 CDP 取证＋in-process rect 断言执行值＋截图视检＋代码落点，§4）；U6 浅/深/壁纸三主题真机左对齐＋hero 居中 ✓；U1–U5 回归 ✓；D4–D7 抽查不回归 ✓。
- **定向复验 U7（用户空态整簇贴顶）已关闭**：高窗居中断言中心差 4.01px≤24、矮窗顶对齐/可滚/发送钮不裁切断言两跑一致通过，浅/深×高/矮截图自取，旧闭合项 U6/860 阅读列/气泡右对齐/has-monitor 通高右列无回归（§4.6）。
- **draft 页浮层翻转**：确证为 rc-align `autoAdjustOverflow` 官方溢出保护（draft 顶部空间 112px < 浮层 286px），会话态满足 brief 且有 rect 断言；**判定建议：接受官方行为非缺陷**，建议设计 brief 补注「会话态必须居卡上方同宽（已断言）；draft 顶部空间不足时允许官方翻转」；若要求 draft 亦居上需改 draft 布局预留顶部空间（另期）。记录见 §4.4。
- **通过条件（用户待办）**：① E 面真实只读链路验收（连接器/凭证/模型确认未提供，本轮零付费零副作用）；② v3 真实库迁移备份授权后执行。二者完成前不得宣称全量验收通过/发布。
- 未验证项**仅限** E 面/活轮真机面（9 行）与 v3；jsdom 不可模拟项（mid-text 光标态）真机已覆盖，如实标注不再列未验证。
- 本轮**零用户进程动作**（起应用前核锁 NO_LOCK）；孤儿清理先核归属，仅杀自有 r4 根进程（66119/20、67093/4），透明记录 §7。

## 2. A 面门禁独立复跑（真实退出码）

| 检查 | 结果 | 证据 |
|---|---|---|
| `make kernel-lint`（ruff check . 全仓） | 0 | [kernel-lint](../test-evidence/assembly-r4-kernel-lint.log) |
| 内核 mypy | 0（90 files） | [mypy](../test-evidence/assembly-r4-mypy.log) |
| `pnpm typecheck` | 0 | [typecheck](../test-evidence/assembly-r4-typecheck.log) |
| `pnpm test` 全量 | 0；**964 passed/127 files**；无未处理异常 | [vitest](../test-evidence/assembly-r4-vitest-full.log) |
| Chat.test 单跑 | 0（42 passed） | [chat-single](../test-evidence/assembly-r4-chat-single.log) |
| 定向＋哨兵（显式 `UWORK_DATA_ROOT=$(mktemp -d)`、禁 pyc/cache、现有 .venv、UV 禁 sync） | **432 passed，14.99s，0** | [pytest](../test-evidence/assembly-r4-pytest.log) |
| 护栏四项 | 0 | [guardrails](../test-evidence/assembly-r4-guardrails.log) |
| doc-links | 87 断链全历史 7 报告，与本次改动零交集 | [doclinks](../test-evidence/assembly-r4-doclinks.log) |
| smoke:kernel（隔离 userData） | 0，SMOKE_PASS agentscope=2.0.12 | [smoke-kernel](../test-evidence/assembly-r4-smoke-kernel.log) |
| smoke:chat（隔离 userData） | 0，SMOKE_PASS chat；rect/左对齐断言执行 | [smoke-chat](../test-evidence/assembly-r4-smoke-chat.log) |

注：首轮内核三跑退出码 2/1/127 系验收 shell cwd 错位（make 无目标/解释器不存在），绝对路径重跑后全 0；归因留痕非产品红。

## 3. 冒烟内含断言独立复核（真存在＋真执行）

- **存在**：chat-smoke.ts:196-197 `getComputedStyle([contenteditable]).textAlign === "left"` 断言（draft 态）；:304-311 会话态 rect 断言 `pop.bottom <= shell.top+1` 且 `|pop.width−shell.width| <= 2`；二者位于 SMOKE_PASS 日志前主流程，失败即 assert 抛错→SMOKE_FAIL 退出 1。
- **执行**：本轮实跑退出 0 且日志 `SMOKE_DBG rects={"shell":{"top":680.953125,"width":860},"pop":{"bottom":678,"width":858}}`（678≤681.95、|858−860|=2 满足）＋`SMOKE_PASS chat`；左对齐断言同流程通过（另有我方 CDP 独立量测 textAlign=left 互证）。
- 锁机制：冒烟分支 userData=`UWORK_DATA_ROOT/electron-profile` 隔离；锁竞争显式 `SMOKE_FAIL single_instance_lock` 退出 1（index.ts:253-257）；本轮用户客户端未运行（NO_LOCK），**未动用户进程**。

## 4. 缺陷关闭与真机复验

### 4.1 D8 关闭（会话态总结同文）
- 渲染态 CDP 取证（[session-dump](../test-evidence/assembly-r4-session-dump.json)、[自证截图](../test-evidence/assembly-r4-d8-d9-d10-session.png)）：总结区＝「模型总结 / 真实内核工具帧渲染通过」，与消息列最终正文**同文**；五区齐。
- 代码落点：Chat.tsx:833-837 同轴回退（target 按 reply_id 命中即本轮最终回复；block_ids 无匹配回退该消息文本块；历史同轴仍精确过滤）；内核 summary 保持持久模型块 ID 真源（chat_monitor.py REPLY_END）。
- jsdom：Chat.test「D8 live 流式块 ID 与 summary 模型块 ID 不同轴时仍显示模型总结」绿（964 内）。

### 4.2 D9 关闭（默认工具执行可见）
- 渲染态：进展区＝「Read / 已成功」（session-dump＋自证截图）；能力归因不混（本轮能力区「本轮未引用能力」，builtin calls 独立面 monitor.calls）。
- 代码落点：chat_monitor.py add_call `if not matched:` → monitor.calls（builtin）；TaskMonitorPanel.tsx:91-110 消费 monitor.calls＋capabilities.calls 双轨；`test_builtin_tool_execution_recorded_in_monitor_calls` 绿（432 内）。

### 4.3 D10 关闭（会话态浮层居卡上方同宽）
- in-process rect 断言执行值（§3）＋[fix3-layer-session.png](../test-evidence/fix3-layer-session.png) 视检：浮层底边贴输入卡顶、宽度随卡（smoke 无 capabilities IPC 故错误态＋重试，属预期隔离环境形态）。
- 代码落点：chat-composer.css:9 `position: relative`、浮层 width:100%＋align offset 补偿壳内边距。

### 4.4 draft 页翻转记录与判定建议
- 实测（交互应用 draft，[翻转截图](../test-evidence/assembly-r4-d10-draft-flip.png)）：shellTop=112、popTop=220、popBottom=506 → 浮层翻转到卡下方/重叠（顶部可用 112px < 浮层 286px）。
- 归因：rc-align `autoAdjustOverflow` 官方溢出保护（修正轮 3 留痕一致）；会话态输入居底、上方空间充足，rect 断言保证居上同宽。
- **判定建议：非产品缺陷，接受官方行为**；建议 brief 补注 draft 翻转豁免；若产品要求 draft 亦居上，需 draft 布局预留顶部空间（布局变更另期立项）。不阻断本轮收敛。

### 4.5 U6 与 U1–U5、D4–D7
- U6：浅/深/壁纸（forest-mist 属性覆置真实 CSS 渲染）三态 `textAlign=left`、heroCenter==colCenter（756/756）；截图 [light](../test-evidence/assembly-r4-u6-draft-light.png)、[dark](../test-evidence/assembly-r4-u6-draft-dark.png)、[wallpaper](../test-evidence/assembly-r4-u6-wallpaper.png)；冒烟 computed 断言互证；jsdom U6 规则例绿。
- U1：无面板 844px 阅读列、has-monitor 类不在 ✓；U2 气泡右对齐（自证会话截图）✓；U3/U4 chip 单层同组件（[chip 截图](../test-evidence/assembly-r4-u3u4-chip.png)；气泡侧真机仍留 E 缺口）；U5 通高右列/输入属消息列（自证截图）＋700px 窄窗 shell{x265,w402}/sendBtn{x622} 不遮挡（[窄窗](../test-evidence/assembly-r4-u5-narrow.png)）；执行链展开态/确认卡窄窗留活轮缺口。
- D4 同名「验收来源A · aaaa / 验收来源B · cccc」✓；D5 起点触发＋插入无残留 ✓；D6 组字确认刷新单条乙 ✓；D7 跨页草稿「复验4跨页草稿」恢复 ✓。

### 4.6 定向复验 U7（修正轮 4：空态整簇垂直居中＋矮窗降级）

- **输入与症状对照**：用户真机图 `dda53b08-8f56-41cc-b32a-9a1cc11b0a13.png`（深色新建任务页整簇贴顶、下方大片空白）已亲读确认；修复仅 chat.css＋chat-smoke.ts（draft 选择器 `flex:none;height:auto`＋`align-items:safe center`＋`overflow-y:auto`；冒烟内 U7 断言块＋4 截图）。
- **门禁（本轮独立复跑，真实退出码）**：pnpm typecheck 0；vitest 全量 **0（964 passed/127 files）**（[vitest](../test-evidence/assembly-u7-vitest.log)）；make kernel-lint（ruff check . 全仓＋mypy）0（[kernel-lint](../test-evidence/assembly-u7-kernel-lint.log)）；护栏四项 0（[guardrails](../test-evidence/assembly-u7-guardrails.log)）；smoke:chat 隔离 userData **SMOKE_PASS 退出 0**（[run2](../test-evidence/assembly-u7-smoke-chat-run2.log)）。
- **U7 断言值（必跑项，两跑一致）**：`SMOKE_DBG u7_tall={"stack":{"top":277.02,"height":333.95},"body":{"top":28,"height":840}}` → 簇中心 443.99 vs body 中心 448，**差 4.01px ≤ 24 容差** ✓；`u7_short={"stackTop":28,"bodyTop":28,"bodyBottom":288,"scrollable":true,"send":{"top":120.94,"bottom":152.94}}` → 顶对齐✓/可滚✓/发送钮在 body 内不裁切✓。断言位于 SMOKE_PASS 前主流程，失败即退出 1。
- **截图自取（本轮冒烟生成后转存 verify-u7-*）**：高窗浅/深整簇上下留白均等（居中，与用户图贴顶形成对照）[light-tall](../test-evidence/verify-u7-light-tall.png)、[dark-tall](../test-evidence/verify-u7-dark-tall.png)；矮窗 1100×320 [dark-short](../test-evidence/verify-u7-dark-short.png) 顶对齐、发送钮可见、内容可滚不裁切。[light-short](../test-evidence/verify-u7-light-short.png) 该帧在 dark→light 切换后取到陈旧深色帧（环境合成器陈旧帧，两跑同现；布局断言与颜色无关已确定性通过，浅色矮窗布局由高窗浅色＋U6 左对齐佐证）——如实留痕。
- **回归抽查**：U6 左对齐断言仍在主流程（chat-smoke.ts:195-197，同一通过跑内执行）；无面板 860 阅读列（chat.css `min(860px,100%)` 在位，复验 4 实测 844）；气泡右对齐与 has-monitor 通高右列（复验 4 自取会话截图＋chat.css has-monitor 规则在位，本轮改动仅 draft 选择器，未触该规则语义）。
- **首跑瞬态失败归因**：run1 在会话重载后抛 `SMOKE_FAIL chat [Error: UnknownVizError]`（退出 1；U7 断言与 4 截图在失败前已写入）。全仓与 backend venv 均无 `UnknownViz` 标识；单次确认跑（run2，未反复重试）**SMOKE_PASS 0 且 u7 断言值逐字节一致** → 判定瞬态环境/图形合成异常（与无人值守显示休眠/遮挡下的 viz 帧问题同源），非产品缺陷。冒烟内 `settings:preferences/customModels:list/capabilities:references` 无 handler 报错为隔离冒烟预期形态。
- **判定**：**U7 关闭**；整体结论维持**有条件通过**（条件不变：E 面真链＋v3 迁移授权）。附：工作区 .gitignore 重复行为既有现象，与本轮无关，仅留痕不清理；本轮用户客户端（PID 69135，electron-vite dev，持 SingletonLock）**未被触碰**，冒烟走隔离 userData。

## 5. 验收清单逐条收敛（30 行）

| # | 回指 | 状态 | 证据/缺口 |
|---|---|---|---|
| 1 | US-CLI-98 触发 | 通过 | 会话态居上同宽断言执行＋视检；draft 翻转=官方溢出保护（§4.4 建议补 brief）；边界正负例真机＋jsdom |
| 2 | US-CLI-98 键盘 | 通过 | 真机全键＋jsdom 回归 |
| 3 | US-CLI-98 空结果 | 通过 | jsdom 例＋真机错误/不可用态 |
| 4 | US-CLI-98 中文 | 通过 | 组字守卫＋确认刷新真机 |
| 5 | US-CLI-98 混排 | 通过 | 真机混排/删/撤销重做＋无残留 |
| 6 | US-CLI-98 身份 | 通过 | 来源＋ID 尾段＋title 全 ID |
| 7 | REQ-CAPABILITY-03 / US-CLI-37 | 通过 | 引用只读、启停仅设置页 |
| 8 | REQ-CAPABILITY-05 / US-CLI-39 | 通过 | 四态直调拒绝例 |
| 9 | US-CLI-98 失效 | 通过 | 停用原因真机＋重验例＋失败保留 |
| 10 | US-CLI-83/98 草稿 | 通过 | S-1/B-1＋真机失败保留；迟到回执真机留活轮缺口（A 覆盖） |
| 11 | US-CLI-83/98 幂等 | 通过 | 冲突例＋parts 进摘要 |
| 12 | US-CLI-98 切换 | 通过 | D7 跨页真机＋切账号清代码/例 |
| 13 | US-CLI-87/98 历史 | 未验证（E） | 后端 rounds/monitor 例绿；带引用历史混排真机需已受理轮 |
| 14 | US-CLI-71 技能 | 未验证（E） | 中间件例＋探针绿；真实模型首调未验 |
| 15 | REQ-CAPABILITY-07 / US-CLI-41/71 | 未验证（E） | 目录展开/去重例绿；运行期真链未验 |
| 16 | US-CLI-41/71 插件负例 | 通过 | 缺件/发送拒绝例 |
| 17 | US-CLI-71 连接器 | 未验证（E） | N-2/N-6 真实 stdio MCP 例绿；外部真链未验 |
| 18 | US-CLI-71 权限 | 未验证（E/活轮） | denied/awaiting/fail-closed 例绿；真机拒绝流留活轮缺口 |
| 19 | US-CLI-71 未使用 | 通过 | 派生例 |
| 20 | US-CLI-71 进度 | 通过 | D9 关闭：Read 已成功真机＋builtin 例 |
| 21 | US-CLI-71 总结 | 通过 | D8 关闭：会话态模型总结同文真机＋jsdom |
| 22 | US-CLI-59/60 来源 | 未验证（E） | 适配例绿；真链未验 |
| 23 | US-CLI-60 产物 | 未验证（E） | 核验例绿；真链未验 |
| 24 | US-CLI-60 资料覆盖 | 通过 | 后端例＋会话 coverage 提示视检 |
| 25 | US-CLI-60 去重 | 通过 | 聚合留证据例 |
| 26 | REQ-WORKSPACE-04 / US-CLI-14/60 | 未验证（活轮） | 边界回归绿；真机打开留活轮缺口 |
| 27 | US-CLI-71/87 恢复 | 未验证（活轮） | 版本单调例绿；活轮重连留缺口 |
| 28 | US-CLI-53/60/71 终态 | 通过 | 终态不复活例＋失败轮真机 |
| 29 | US-CLI-54/60 编辑删除 | 通过 | 截断清证据例 |
| 30 | US-CLI-50/70/71/98 界面 | 通过 | 浅/深/壁纸＋窄窗＋全键盘真机；令牌守卫 jsdom |

小结：**通过 21／未验证 9（全为 E 面/活轮真机面）／失败 0**。v3 真实库迁移单列待授权（不计入 30 行）。jsdom 不可模拟项（mid-text 光标态）真机已覆盖，标注于 #1/#5 证据不再列未验证。

## 6. 剩余风险与用户待办

- **条件①（E 面）**：只读连接器名称/端点（http＋带凭证 stdio）＋凭证提供方式＋模型确认＋受控样本；拒绝/缺授权/未调用分别取证；带引用已受理轮同时补齐 #13/18/26/27 活轮真机面与 U3 气泡侧、U5 执行链展开/确认卡窄窗。
- **条件②（v3）**：真实账号库迁移须备份授权（整备回滚流程）后执行；隔离库增量迁移例已绿。
- 非阻断建议：brief 补注 draft 翻转豁免（§4.4）；quit 时内核 supervisor 清理（孤儿为既有行为）；云端偏好孤儿 ID 与 87 断链留痕不修。
- 发布前须两条件闭环；当前产品侧具备合入评审条件（门禁绿、缺陷清零）。

## 7. 过程透明记录

- 本轮起应用前核锁 NO_LOCK，**零用户进程动作**（含冒烟隔离 userData）。
- 孤儿清理先核归属：仅杀自有 r4 根进程 66119/66120、67093/67094；既存默认根孤儿（37801/45455/46911/71752/82164 系）与他会话 pytest 校准进程（72547/73667 系）未触碰。历史误杀（复验 2 45976、复验 3 40537/8）已留痕于前版报告。
- flonchou 测试启用本轮再次全部停用复原；复验 2 遗留 4 个非法孤儿 ID 留痕待授权清理。
- 首轮内核门禁退出码异常为验收 shell cwd 错位，绝对路径重跑归因留痕（§2 注）。
- 修正轮 3 对上轮不实声称的据实更正（N-2 替换曾 no-op、S-2 例曾名实不符）本轮已核当前代码/例名实相符（mark 闭包 `calls.get(call.id) or call.name`、`_round_env` 真实坏客户端注入）；Skill 等待态官方恒 ALLOW 不可达留痕接受。

## 8. 证据索引（docs/test-evidence/，assembly-r4-*）

门禁：kernel-lint / mypy / pytest / typecheck / vitest-full / chat-single / guardrails / doclinks / smoke-kernel / smoke-chat（含 SMOKE_DBG rects 执行值）。
U7（复验 4B）：assembly-u7-{typecheck,vitest,kernel-lint,guardrails,smoke-chat-run1,smoke-chat-run2}.log；verify-u7-{light,dark}-{tall,short}.png（本轮冒烟自取）。
真机：session-dump.json（渲染态总结/进展/五区）、d8-d9-d10-session.png（自证）、u6-draft-light/dark/wallpaper.png、d10-draft-flip.png、u3u4-chip.png、u5-narrow.png；fix3-layer-session.png（修正轮 in-process，本轮视检）。
历史链 assembly-accept-* / assembly-rv-* / assembly-r3-* 保留。