# 能力生命周期整改（提示词单源＋环境契约纪律＋导入面接线＋Agent 创建旅程取消）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **本仓例外（用户裁定优先）：** 实施不用子代理；按 §4 泳道编排经 Qoder 新会话＋worktree 执行，只读审核可用子代理。

**Goal:** 系统化修复能力生命周期三根因（提示词工作区描述脱节、外来制品环境依赖无治理、导入产品面未接线），取消内置 Agent 创建旅程功能（删登记＋连带清理），并把 AskUser 问答卡改为一次一题＋逐题导航＋答完自动前进（R9，整包原子提交契约不变）。

**Architecture:** 工作区描述单源＝子类经官方 instructions 缝自述真实布局＋防复发断言锁；外来制品治理＝L0 一条通用环境契约纪律（零逐制品适配）；导入解析单源归内核（zip/目录同治＋预览端点），主进程仅传输暂存，前端单入口 Modal 逐项授权确认；agent_created 来源与红线分支整体删除，confirmed 升为通用确认门禁。

**Tech Stack:** Python 3.12 · AgentScope 2.0.12（钉版）· FastAPI · pytest · ruff/mypy strict；TypeScript · Electron · React · AntD · vitest。

**Spec:** 本文 §1 裁定设计＋T0 回写后的 docs/specs/ 与 docs/design/software-design/；上游战役＝会话 37c11e05（安装链路整改）；竞品取证＝Codex gpt_5_2_prompt.md／codex-rs/skills 样例、QwenPaw md_files/zh/AGENTS.md、AgentScope 官方默认模板。

## Global Constraints

- **不与官方并行两套逻辑**：只用官方公开面（instructions/get_instructions、skill_paths、extra_agent_tools）；平台自有机制（导入解析、确认门禁）单源单实现，禁主进程/渲染层平行解析或转换 shim。
- **不打补丁不止血**：根因层修复（子类契约、解析单源、事实单源）；禁字符串手术式提示词改写、禁给内核缺口加外层转换、禁 hack 断言。
- **不因兼容旧代码降质量**：发布前废弃直接删除（origin/错误码/徽标/旅程登记）；不留双轨、别名、回放兜底；dev 库旧 CHECK 超集属开发数据，不写迁移兜底。
- AgentScope 钉版 2.0.12；禁私有模块导入/monkeypatch（GUARDRAIL-14）。
- 继承 37c11e05 语义：zip＝分发容器、目录＝运行形态；安装＝下载 zip＋内核端点＋原子 rename；staging 提交即清。
- 新增端点仅一个（import/preview，T0 登记 §3.18）；错误码仅一改名（CAPABILITY_AGENT_CONFIRM_REQUIRED→CAPABILITY_CONFIRM_REQUIRED）；origin 枚举删 agent_created。
- 零逐制品适配：skill-creator 及所有存量制品内容零改动；无导入门禁、无兼容元数据新机制。
- 执行链路零安装/确认机制：Agent 执行产物落工作空间；安装＝用户事后独立产品动作。
- 先登记再实现（T0 先行）；§号全局不变；文档/注释中文；注释只写 WHY。
- 内核 ruff 行宽 100＋mypy strict；前端 TypeScript strict＋tsc --noEmit；前端默认不新增页面测试，定向测试只加纯函数面。
- Conventional Commits 首行 ≤100；gate 红先归因；禁 --no-verify。

---

## 1 裁定设计（八问裁定＋三条硬约束修正）

| # | 裁定 | 内容 |
|---|---|---|
| R1 | 范围 | 执行链路修复（提示词单源＋通用环境契约纪律）＋§3.12 第二行导入面接线；内置 Agent 创建旅程取消（R8） |
| R2 | 单源实现位 | 子类契约＋防复发锁：SpaceExecutionWorkspace 经官方 instructions 公开参数自述真实布局；断言锁（官方模板标记缺席／边界与引导在场／workdir 格式化／状态根重定向不变量／合成提示单 workspace 块／sentinel 锁官方缝） |
| R3 | 描述内容 | 事实＋边界＋正向引导：执行根＝产物与用户文件；内部目录平台管理不得自建；能力安装/创建是用户产品动作；用户想装时引导至能力页导入入口 |
| R4 | 结构约定 | 仅事实＋边界·零结构约定：不写布局树；project-dir/README/git/scratch 全删；保留行为边界（执行根内工作、根外/破坏性先问、不删非本会话文件） |
| R5 | 外来制品治理 | L0 通用环境契约纪律一条（不枚举机制）：指令引用本会话不存在的工具/路径/机制→映射平台等价或如实报告，不臆造不盲执行；制品零改动 |
| R6 | 导入入口 | 仅能力页「导入」按钮＋Modal（单入口；产物卡快捷不做） |
| R7 | 确认披露 | 逐项授权要素：连接器命令/args/URL/凭证键逐项；技能名称/描述/入口与资源清单；插件组件绑定清单；不披露正文 |
| R8 | 第三行登记 | 取消功能·删登记：设计§3.12.1 第三行、specs 旅程 E、glossary 词条、origin 枚举 agent_created、红线分支、错误码、测试、前端徽标连带删除 |
| R9 | AskUser 一次一题 | 问答卡仅渲染当前索引问题（跨 asks 扁平有序）；右上角左/右细箭头＋「i/N」位置指示切换（边界禁用）；答完自动下一题：单选点选项＝选定＋自动前进（末题停留），多选/Other 由本题 footer 主按钮「下一题」确认前进（Other 回车同效），末题 footer＝「提交回答」整包原子提交；导航保留草稿；移除全局底部提交行。**整包原子提交契约不变**（官方协议禁逐问发送）。**追加（用户补充终裁）**：卡面禁直接终止 Agent 的按钮（删 StopOutlined 打断与 onInterrupt）；增「无偏好」次按钮＝整包提交全问 selected=[]/other=null 中止作答，Agent 不终止、按未作答自行判断继续（官方空答合法、内核校验只核 question 集合、output 渲染「未作选择」，零内核改动） |
| C1 | 解析单源 | 导入解析（zip/目录）单源归内核 custom_staging.parse_import_manifest；_stage_import 与预览端点共消费；主进程仅传输暂存（复制入 cache/），零解析零转换 |
| C2 | 事实单源 | 执行根冻结＝稳定事实归 instructions；L3 快照删「产物工作目录」行（连带 runtime_snapshot/工厂 execution_root 传参清理），只留权限档/可写根/计费/时间 |
| C3 | 无补丁断言 | 红验断言干净直接（标记缺席/在场/格式化/不变量），禁字符串手术式断言 |

### 1.1 根因→裁定映射与竞品依据

- 根因①（提示词双口径）→R2/R3/R4/C2。竞品共识：Codex/QwenPaw 平台提示词只给 cwd 事实＋行为边界，无布局树无结构约定；技能落点指引归技能自身/产品面；AgentScope 官方默认模板是唯一写布局树者（假设 workdir＝状态根，UWork 重定向后破产）。
- 根因②（草案无安装路）→R1/R6/R7/C1：导入产品面接线；执行产物落工作空间是正常态，安装是用户独立动作。
- 根因③（外来制品环境依赖）→R5：通用纪律运行时消化，几百制品不可逐个适配。
- 概念纠正（用户裁定）：技能执行≠Agent 创建功能；原 D2/D3/D4（create_capability 工具/内置技能/确认旅程）撤出并取消（R8）。

### 1.2 连带清理面（R8，逐文件）

- 内核：installer_core.py:42 ORIGINS 删 agent_created；schema/local_schema.sql:55 CHECK 删；custom_staging.py:30 错误码改名 CAPABILITY_CONFIRM_REQUIRED；custom_capability.py:81 origin 校验收为 custom、:88-91 红线改通用 confirmed 门禁；installer_api.py:30/:363 改名映射。**预算拆出（2026-12-06 审核修正）**：installer_api.py 已满 400/400（GUARDRAIL-16 单文件上限），T-b06 custom 段（_default_org_policy_fetch/CustomPayload/_CUSTOM_STATUS_BY_CODE/build_custom_router，约 79 行）按 P-1 拆出先例移入新 `custom_api.py`，预览路由落 therein；capability_wiring.py:24-25 import 改指 custom_api（build_installer_router 仍指 installer_api）；改名映射随段迁移，installer_api 不再引用确认码。
- 测试：tests/test_custom_capability.py:157-194 agent_created 用例改通用未确认拒／删来源用例。
- 前端：renderer/src/copy/labels.ts:21 删 agent_created 徽标。
- 登记：design capability.md:220 第三行删、:224 枚举删、:234 错误码改名＋通用门禁口径、:393 端点 origin 收 custom＋新增 import/preview 行；data-model.md:47/:1083 枚举删；specs client/README.md:70 旅程 E 删、client/capability.md:17 徽标四类、:116 三方式改两方式；glossary.md:68 词条删。
- 历史计划 phase-5 不回改（历史证据）；本计划取代其 T-b06 来源面口径。

### 1.3 后果设计（随 R8/C1 一并审）

- confirmed 升通用门禁：create_custom 任何 origin 须 confirmed=true（内核层强制§3.12「生效前必须用户确认」，绕界面直调同样拒）；错误码改名 CAPABILITY_CONFIRM_REQUIRED（409 映射沿用）。
- 内核 import 收 zip 与目录（设计第二行本义）：_validated_import 白名单 cache/ 内文件或目录；parse_import_manifest 双形态同治（zip namelist／目录 walk），同级扫描两形态一致。
- 预览端点 POST /v1/capabilities/import/preview {archive_path} → {kind, display_name, entries, authorization[]}（消费 parse_import_manifest，不落盘）；T0 登记 §3.18。
- 主进程导入编排＝传输暂存（选件复制入 cache/，与下载同白名单语义）→调预览端点→Modal 确认→调 custom 端点（origin=custom、confirmed=true、method=import）；无解析无转换。
- 导入落盘＝installed 不自动启用；启用走既有启停面（用户独立动作）。

## 2 文件结构

| 文件 | 动作 | 职责 |
|---|---|---|
| docs/specs/client/README.md · capability.md · glossary.md；design capability.md · data-model.md · space-chat.md · client-ui.md | 改 | T0 登记 |
| uwork_kernel/installer_core.py · schema/local_schema.sql · custom_staging.py · custom_capability.py · installer_api.py · custom_api.py（建）· capability_wiring.py（import 改指） | 改/建 | K1 清理＋通用门禁＋解析单源＋预览端点＋预算拆出 |
| tests/test_custom_capability.py | 改 | K1 红验 |
| uwork_kernel/space_workspace.py · prompt_architecture.py · app.py（L3 传参清理）· tests/test_space_workspace.py · tests/test_sentinel.py · tests/test_prompt_architecture.py | 改 | K2 单源＋L0 纪律＋C2＋锁 |
| frontend/src/main/capabilities.ts（传输暂存＋预览/导入编排）· preload/index.ts · renderer CapabilitiesPage.tsx · ImportCapabilityModal.tsx（建）· copy/labels.ts · queries/capabilities.ts · api.ts（UworkBridge 扩型）· App.test.tsx（桥桩补成员）· pages/settings.css（导入面样式） | 改/建 | F 导入面＋徽标清理 |
| renderer pages/chat/AskUserCard.tsx · pages/chat/__tests__/askuser.test.tsx · components/chat-composer.css（uw-askuser 区域） | 改 | Q 一次一题＋逐题导航＋自动前进 |

## 3 任务

### Task 0: 登记回写（串行先行）

**Files:** §1.2 登记面全部＋space-chat.md §8.3（单源条款＋C2）＋client-ui.md（导入入口/Modal/逐项披露＋AskUser 段 R9 一次一题/逐题导航/自动前进/原子提交不变）＋expert.md §4.12（L0 环境契约纪律条款）＋capability.md §3.18（import/preview 端点）＋specs client/capability.md REQ-CAPABILITY-06 验收 bullets 同步（三方式改两方式、徽标五类改四类、Agent 连接器授权条改导入逐项授权）

- [x] **Step 1: 回写** 按 §1.2 删改＋R2-R8/C1-C3 条款入正典（无日期、中文）。
- [x] **Step 2: 门禁** Run: `make guardrails` Expected: 绿。
- [x] **Step 3: 提交** `git commit -m "docs: 取消 Agent 创建旅程登记并回写生命周期整改口径"`

### Task 1: 泳道 K1——清理、通用门禁与导入解析单源

**Files:** §1.2 内核面＋custom_staging.py（parse_import_manifest/目录支持）＋custom_api.py（建：T-b06 custom 段迁入＋预览路由）＋capability_wiring.py（import 改指）＋tests/test_custom_capability.py
**Interfaces:** Produces: `CAPABILITY_CONFIRM_REQUIRED`；`parse_import_manifest(archive: Path) -> ImportManifest`（kind/display_name/entries/authorization，zip 与目录同治）；`POST /v1/capabilities/import/preview`；`create_custom(payload, origin="custom", *, confirmed, method, cloud_token)` 通用门禁

- [x] **Step 1: 红验** ① 未确认拒：`create_custom(_skill_payload(), "custom", confirmed=False, method="form")` 抛 CAPABILITY_CONFIRM_REQUIRED；② origin="agent_created" 拒非法；③ 目录形态：cache/ 内目录含 SKILL.md → parse_import_manifest 返回 kind=skill 与文件清单；④ 连接器 zip → authorization 含命令/URL/凭证键逐项、无正文；⑤ 预览端点不落盘（调用后安装表零行）。
- [x] **Step 2: 跑红** Run: `cd uwork-client/backend && uv run pytest tests/test_custom_capability.py -q` Expected: FAIL。
- [x] **Step 3: 实现** §1.2 内核面删改；红线改 `if not confirmed: raise CustomCapabilityError(CAPABILITY_CONFIRM_REQUIRED, "创建未经用户确认不落盘")`；T-b06 custom 段整体迁出 installer_api 入 custom_api.py（沿 P-1 先例，installer_api 回到 ≤400），capability_wiring/test_custom_capability import 改指；_stage_import 重构消费 parse_import_manifest（消除平行解析）；_validated_import 收 cache/ 内文件或目录；预览路由消费同一纯函数。**安全单源（审核指引）**：预览端点必须先过 _validated_import cache/ 白名单（防任意路径读）；目录形态与 zip 走同一 InstallerGuard 校验路径（目录可先归一为 staging zip 再过 guard，禁双套安全实现）；kind 单源＝parse_import_manifest 按入口文件判定，载荷 kind 与制品不符拒（防预览与落盘不一致）。
- [x] **Step 4: 跑绿＋lint** Run: Step 2 命令＋`make kernel-lint` Expected: 绿。
- [x] **Step 5: 提交** `git commit -m "refactor(kernel): 取消 agent_created 并单源化导入解析与确认门禁"`

### Task 2: 泳道 K2——工作区描述单源、L0 环境契约与事实单源

**Files:** uwork_kernel/space_workspace.py · prompt_architecture.py · app.py · tests/test_space_workspace.py · tests/test_sentinel.py · tests/test_prompt_architecture.py（execution_root 形参/「产物工作目录」断言重锚＋单 workspace 块断言）
**Interfaces:** Produces: `SPACE_WORKSPACE_INSTRUCTIONS: Final[str]`（{workdir} 占位）；L0_DISCIPLINE 环境契约条；runtime_snapshot 删 execution_root 形参

- [x] **Step 1: 红验**

```python
async def test_session_instructions_true_layout_and_boundary(tmp_path: Path) -> None:
    workspace = SpaceExecutionWorkspace(
        workdir=str(tmp_path / "exec"), state_root=str(tmp_path / "state"))
    text = await workspace.get_instructions()
    assert "reusable skills" not in text
    assert str(tmp_path / "exec") in text
    assert "导入" in text
    assert workspace._skills_dir.startswith(str(tmp_path / "state"))


def test_runtime_snapshot_no_cwd_duplication() -> None:
    text = runtime_snapshot(permission_mode="default", working_directories=["/x"],
                            billable=True)
    assert "产物工作目录" not in text
```

- [x] **Step 2: 跑红** Run: `cd uwork-client/backend && uv run pytest tests/test_space_workspace.py -q` Expected: FAIL。
- [x] **Step 3: 实现** 常量（事实＋边界＋正向引导、零结构约定）：

```python
SPACE_WORKSPACE_INSTRUCTIONS: Final[str] = """<workspace>你的产物工作目录为 {workdir}（本地文件系统）。
任务产物与用户文件存放于此；在此目录内工作。
平台内部数据（技能、连接器、会话状态等）由平台管理，不在本目录内，不得在本目录自建对应目录。
能力的安装与创建是用户的产品动作（能力页）；你只产出产物，用户想安装时引导至能力页导入入口。
根外写入与破坏性操作先说明并取得确认；不删除非本会话创建的文件。</workspace>"""
```

`__init__` 内 `kwargs.setdefault("instructions", SPACE_WORKSPACE_INSTRUCTIONS)`；L0「工具使用」节增：「技能或连接器指令引用本会话不存在的工具、路径或环境机制时，映射到平台等价动作或如实报告不可用；不得臆造路径、不得盲执行。」；runtime_snapshot 删 execution_root 行与形参、PromptLayeringMiddleware/app.py 传参连带清理；sentinel 增 instructions/get_instructions 缝锁；合成提示单 workspace 块断言加 prompt 面既有测试。
- [x] **Step 4: 跑绿** Run: Step 2 命令＋`uv run pytest tests/test_sentinel.py -q` Expected: PASS。
- [x] **Step 5: 提交** `git commit -m "fix(kernel): 工作区描述与 cwd 事实单源并增环境契约纪律"`

### Task 3: 泳道 F——导入面接线与徽标清理

**Files:** frontend/src/main/capabilities.ts · preload/index.ts · renderer CapabilitiesPage.tsx · ImportCapabilityModal.tsx（建）· copy/labels.ts · queries/capabilities.ts（IPC 消费封装）· api.ts（UworkBridge 接口＋declare global 扩型）· App.test.tsx（全量签名桥桩补新成员；其余测试 partial cast 无需动）
**Interfaces:** Consumes: K1 预览端点投影字段／custom 端点 confirmed 语义；Produces: IPC `capabilities:importPreview`／`capabilities:import`（主进程仅传输暂存＋转发，零解析）

- [x] **Step 1: 红验**（主进程传输暂存纯函数定向测试：选目录/选 zip 均落 cache/ 白名单内、越界源拒；形制沿 main 既有测试，建 capabilities-import.test.ts）
- [x] **Step 2: 跑红** Run: `cd uwork-client/frontend && pnpm test src/main/__tests__/capabilities-import.test.ts` Expected: FAIL。
- [x] **Step 3: 实现** 主进程 stageIntoCache 传输暂存＋两 IPC 转发内核；Modal 两步（选择→消费内核预览逐项授权要素→确认导入）；CapabilitiesPage「导入」按钮；labels.ts 删 agent_created。
- [x] **Step 4: 跑绿＋类型** Run: Step 2 命令＋`make client-check` Expected: 绿。
- [x] **Step 5: 提交** `git commit -m "feat(client): 能力导入面接线与逐项授权确认"`

### Task 3Q: 泳道 Q——AskUser 问答卡一次一题与逐题导航

**Files:** renderer/src/pages/chat/AskUserCard.tsx · pages/chat/__tests__/askuser.test.tsx · components/chat-composer.css（仅 uw-askuser 区域，276-376 行段）· components/ui/ChevronIcon.tsx（仅新增 IconChevronLeft 导出，既有导出逐字不动）· pages/Chat.tsx（仅删 AskUserCard 的 onInterrupt 传参行，composer/权限面板打断不动）
**Interfaces:** Consumes: AskBlock/AskQuestion 载荷不变；Produces: onSubmit 整包载荷同形（tool_call_id＋answers[]，原子一次）；卡内导航/自动前进为纯本地状态

- [x] **Step 1: 红验**（askuser.test.tsx 定向）① 两问卡初始仅第一问题干在场、第二问缺席；② 右箭头切到第二问、左箭头回第一问且草稿保留；③ 单选点选项自动前进到下一问；④ 多选勾两选项不前进、footer「下一题」前进；⑤ 末题 footer＝「提交回答」且整包 onSubmit 恰一次含两问答案；⑥ 边界箭头禁用（首左/末右）；⑦ 卡面无打断按钮（queryByLabelText 打断当前轮 为 null）；⑧ 「无偏好」点击＝onSubmit 恰一次、全问 selected=[]/other=null。
- [x] **Step 2: 跑红** Run: `cd uwork-client/frontend && pnpm test src/renderer/src/pages/chat/__tests__/askuser.test.tsx` Expected: FAIL。
- [x] **Step 3: 实现** 扁平问题序＝asks×questions 既有渲染序；currentIndex 状态；head 右侧＝左/右细箭头（IconChevronLeft 新增导出＋IconChevronRight，共享细箭头形制，禁 CSS 旋转与 AntD 实心箭头）＋「i/N」指示；**删 StopOutlined 打断按钮与 onInterrupt prop**（Chat.tsx 仅删对应传参行）；**增「无偏好」次按钮**＝整包提交全问 selected=[]/other=null（Agent 不终止）；单选 toggleOption 改为选定＋setCurrentIndex(min(i+1, N-1))（末题停留）；多选/Other 不自动前进，本题 footer 主按钮非末题「下一题」/末题「提交回答」（submit 整包同形）；Other input onKeyDown Enter 同 footer；导航切换不清草稿；移除全局 uw-askuser-actions 底部行（末题 footer 承载提交）；样式仅改 uw-askuser 区域（head 导航组/footer 按钮），禁碰 uw-cap-* 区域（F 无关但同文件他区）。既有「多问整包」用例按新交互重锚（经下一题/箭头前进），禁放宽断言。
- [x] **Step 4: 跑绿＋类型** Run: Step 2 命令＋`make client-check` Expected: 绿。
- [x] **Step 5: 提交** `git commit -m "feat(client): AskUser 问答卡一次一题与逐题导航自动前进"`

### Task 4: 集成门禁与真机走查收口

**Files:** 无新增；清理 worktree/分支/tmp
- [x] **Step 1: 集成** K1/K2/F/Q 合集成支（文件零重叠）；解冲突后逐文件重读＋精确 add。
- [x] **Step 2: 全量门** Run: `make guardrails && make kernel-test && make kernel-lint && make client-check` Expected: 绿；红先归因。（终版 877 过 3 败＝声明既有红：e2e_l1/l1b provisioning、official_stream_frames 夹具漂移；护栏/lint/client-check 全绿）
- [x] **Step 3: 冒烟** Run: `cd uwork-client/frontend && pnpm smoke:kernel` Expected: 绿。
- [ ] **Step 4: 真机走查（人工）** ① 导入 zip 与目录各一：预览逐项、确认落盘、未验证发布者徽标、installed 未启用；② 绕界面直调 custom confirmed=false 拒（409）；③ skill-creator 会话：执行根无自建 skills/、产物正常落工作空间、Claude 机制被映射或如实报告；④ 系统提示快照仅一套工作区描述、L3 无 cwd 重复、含环境契约条；⑤ 连接器导入预览命令/URL/凭证键逐项（多值凭证键全披露）；⑥ 启用走既有启停面下一轮生效；⑦ R9：多问卡一次一题、箭头/i-N 切换、单选自动前进、多选「下一题」、末题整包提交、「无偏好」空答后 Agent 不终止继续、卡面无打断按钮。
- [ ] **Step 5: 合 main 与清理** 门绿＋走查通过后合 main；push 另询；worktree/分支/tmp 清理。

## 4 泳道编排（实施期）

| 泳道 | 载体 | 所有权（越界即停） | 依赖 |
|---|---|---|---|
| T0 | 主会话串行 | docs/specs＋docs/design | 无 |
| K1 | Qoder 新会话＋worktree | installer_core/local_schema/custom_staging/custom_capability/installer_api/custom_api（建）/capability_wiring（import 改指）/test_custom_capability | T0 |
| K2 | Qoder 新会话＋worktree | space_workspace/prompt_architecture/app.py/test_space_workspace/test_sentinel/test_prompt_architecture | T0 |
| F | Qoder 新会话＋worktree | frontend main 导入编排/preload/CapabilitiesPage/Modal/labels/queries/capabilities/api.ts（UworkBridge）/App.test.tsx（桥桩）/settings.css/导入测试 | T0 |
| Q | Qoder 新会话＋worktree | renderer AskUserCard/askuser.test/chat-composer.css（uw-askuser 区域）/ChevronIcon（仅增 IconChevronLeft 导出）/Chat.tsx（仅删 AskUserCard onInterrupt 传参行） | T0 |

K1/K2/F/Q 零文件重叠可并行（app.py 仅 K2 触碰；capability_wiring.py 仅 K1 触碰；renderer api.ts/queries/App.test.tsx/settings.css 仅 F 触碰；chat-composer.css 仅 Q 触碰）；每泳道分阶段 commit；T4 收口。

## 5 自审记录

- 裁定覆盖：R1→T1-T3；R2/R3/R4/C2/C3→T2；R5→T2 L0；R6/R7/C1→T1/T3；R8→T0/T1；R9→T3Q。无缺口。
- 硬约束核：无官方平行逻辑（instructions 官方缝/解析单源内核/主进程零解析）；无补丁（根因层修复、干净断言）；无兼容降质（直删无双轨）。
- 类型一致：CAPABILITY_CONFIRM_REQUIRED／parse_import_manifest／ImportManifest／SPACE_WORKSPACE_INSTRUCTIONS／stageIntoCache 产消对齐。
- 2026-12-06 系统化审核修正（用户确认）：①installer_api.py 满 400/400，T-b06 custom 段按 P-1 先例拆入 custom_api.py，K1 所有权 += capability_wiring.py；②K2 所有权 += tests/test_prompt_architecture.py（execution_root 消费方）；③④⑤F 所有权 += queries/capabilities.ts、api.ts（UworkBridge）、App.test.tsx（唯一全量签名桥桩）。裁定设计 R1-R8/C1-C3 逐项核证通过（官方 2.0.12 instructions 缝/_get_system_prompt 注入链/默认模板标记/migration 不受通用门禁影响均实证）；全仓 agent_created 扫描＝§1.2 清单无漏。基线 e2e 红归因＝遗留进程占端口（已清理），非代码问题。
- 基线既有红声明（2026-12-06，端口清理后重跑 862 过 7 败，均与本战役文件零关联，不捆包修）：test_runtime_auth×2/test_round_recovery/test_official_skeleton 等＝测试只传 data_root 未设 UWORK_DATA_ROOT，账号就绪钩子（app.py:375 runtime_paths）落开发者 dev 旧库（business_space 缺 icon/color）抛 LOCAL_SCHEMA_INCOMPATIBLE；test_e2e_l1/l1b＝注册后账号双库未就位断言（provisioning 触发点/时序既有问题）；test_official_stream_frames:161 既有断言红。T4 全量门对此 7 红先归因声明，战役 scoped 门（custom_capability/space_workspace/prompt_architecture/sentinel/前端定向＋client-check）须全绿。
- 收口记录（2026-12-06）：集成支 feat/cap-life-int＝K1 e15fcd8＋K2 b9ede1d＋F 47b4c6f/4bdb30e＋Q 5553743＋合并/卫生提交（头 9f82331）。跨泳道 authorization 形状分歧（K1 values[] vs F value）由编排者裁定 K1 胜出、F 跟进对齐并增多值披露定向测试。集成门：护栏六项绿（单文件最大 400/400）、kernel-lint 绿（100 文件）、四域定向 95 过、client-check 全量绿、smoke:kernel SMOKE_PASS（隔离根与默认根双证）。dev 旧库经用户授权备份重建（~/.uwork-dev.backup-2026-12-06＋224 文件 SHA-256 清单），重建后 5 个 dev 根红转 4 绿；终版全量预期仅余 3 既有红（e2e_l1/l1b provisioning、official_stream_frames 夹具漂移——后者 K2 已基线副本实证基线同红）。真机走查七项移交人工（Step 4）；合 main 待门绿＋走查裁定（Step 5）。