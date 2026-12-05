# 权限·凭证·resume 契约系统化整改计划（2026-12）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. 本仓实施载体＝Qoder 新会话＋worktree 双隔离（见 §7），不用子代理实施。

**Goal:** 从凭证所有权链、resume 契约域分离、官方部分确认/规则机制、单一归并权威四个共同根因层面，消除「权限校验冲突」误报与幽灵卡，使同类事故不再重演。

**Architecture:** 主进程凭证轮换收敛为单一事务（刷新→持久化→全消费方同步）；内核 resume 结果按权限/计费/认证/生命周期四域拆分，不再折叠进 conflict；决定校验对齐官方子集语义（删自造整包等值约束），逐卡独立提交；「总是允许」走官方 suggested_rules＋ConfirmResult.rules 通道；渲染层权限块状态语义收敛单一权威，删并行内联映射。

**Tech Stack:** Python 3.12 · AgentScope 2.0.12（钉版）· FastAPI · TypeScript · Electron · React · vitest · pytest

**Spec:** docs/design/software-design/space-chat.md §10（resume/answer 契约与错误码唯一登记）、client-infra.md §7.1.1（运行时认证）、billing.md §5.6（云端轮执行态）

## Global Constraints

- 用户裁定（2026-12-06）：**拒绝一切止血和打补丁设计**。诊断完直接给结构性修法，判据＝「同类事故不再重演」；「加一行推送」「补一个分支」「改一句文案」不得作为方案主体；恢复/绕行手段只在用户主动问时单独陈述。
- 官方能力优先（ADR-018/019/020/021）：AgentScope 已有机制（部分确认、suggested_rules、PermissionEngine）直接装配，不自研平行实现。
- AgentScope 严格钉版 2.0.12，不升级；改动涉及官方能力调用必跑 `uwork-client/backend/tests/test_sentinel.py`。
- 产品未发布：废弃命名/旧字段/旧端点/双轨映射直接删，不留兼容别名、dual-read、回放兜底。
- 新增/变更表、字段、接口、错误码**先登记 software-design 再实现**；§号全局不变。
- 文档与代码注释一律中文；注释只写非显而易见的 WHY，不复述行为、不写编号叙事。
- fail-closed 只限执行边界；凭证刷新失败不得全局抛错，读路径降级。
- 内核预算门（GUARDRAIL-16）：本批以减法为主（删整包等值、删内联重复映射、删硬编码 CAS 常量），目标净零或负增量。
- 提交前跑 `make guardrails`＋所改子项目测试；gate 红先归因再修，禁 `--no-verify`。Conventional Commits，作用域小写，首行 ≤100 字符。
- 渲染层禁导入 electron；内核禁导入 `agentscope.*._*` 私有模块、禁 monkeypatch（GUARDRAIL-14）。

---

## 0. 触发与裁定

dev 真机：skill-creator 会话挂起在权限确认，用户点「允许一次」反复弹「权限校验冲突，请重新确认后重试」，面板出现一张「决定已派发」幽灵卡＋一张可操作卡。用户追问「权限是否有点混乱了？我之前让你参考过业界标准和竞品的」，并裁定**拒绝一切止血和打补丁设计**，先出计划审核。

本计划不做「止血→状态机→交互」阶梯提案；四个症状归到四个共同根因，一次结构性收口。

## 1. 根因与证据（已坐实）

### 1.1 凭证轮换断链（主根因）
- 主进程 `ensureAccessToken` 刷新成功后只更新内存 `access`，**从不回推内核**；`pushAuthState` 仅在登录/恢复建立运行时（auth.ts:332）与网关重签（gateway-token.ts:64）调用。内核 `runtime_auth.login_token` 永久停留登录时那份。
- 服务端 `Tokens.ACCESS_TTL = 15min`（Tokens.java:16）。日志：00:04:51 内核启动，00:07:22/00:08:28 两次 resume 成功（云端 200），**00:19:52 起**云端轮读与 execution-state 全部 401，距签发约 15 分钟。
- 内核 `billing_round.get_round` 把 401 归 None（不可达语义），`_acquire_running` 两次 None → `unknown` → `_conflict(CHAT_ADMISSION_UNKNOWN)`。**认证失效被伪装成准入未知，再被前端伪装成权限冲突。**

### 1.2 resume 契约折叠正交域
- `HitlResumeResult` 六态中 `conflict` 承载三种互不相干原因：权限集合/digest 不符（CHAT_PERMISSION_CONFLICT）、云端不可达含 401（CHAT_ADMISSION_UNKNOWN）、云端轮终态（CHAT_ADMISSION_WAIT）。
- 前端 `resumeOutcomeOf` 把三种 conflict 统一翻成「权限校验冲突，请重新确认后重试」（Chat.tsx:812/833），指引动作（重新确认）修不了凭证/终态问题。
- 登记漂移：space-chat.md 把 CHAT_ADMISSION_WAIT 登记为「容量不足」，实现却用于「云端轮终态/不可获取」；容量不足实际走 waiting_admission（429）。

### 1.3 自造整包等值约束（严于官方）
- 内核 `_validate_asking_snapshot` 要求 `{decisions} == set(asking)` 完全相等，否则整包 conflict（chat_hitl_rules.py:118）。
- **官方 2.0.12 只拒「多余 id」**：`_check_incoming_event` 计算 `extra_ids = confirm_ids - awaiting_confirmations`，非空才 raise；子集合法，未确认的 ASKING 留待下次（agent/_agent.py:1917-1933）。部分确认后剩余 ASKING 经 `_next_action` 返回 Exit(parked) 再挂起，不重发 RequireUserConfirmEvent（agent/_agent.py:3657+）。
- 前端 PermissionCard「全部卡决定完才整包提交」是为这条自造约束做的交互补偿，与官方/业界逐调用审批相悖，且任何一张卡状态漂移即整包失败。

### 1.4 双归并实现漂移（幽灵卡）
- 生产归并 `UWorkChatProvider` 内联结算只映射 success→allowed、denied→rejected，**error/interrupted 不结算**（UWorkChatProvider.ts:545-547），权限块永停 submitting。
- 另一份 `reduce.ts:permissionStateFromToolResult` 映射完整正确（error→allowed、interrupted→interrupted）。两套语义已漂移；生产走 Provider，reduce.ts 仅快照/测试面。
- 平时幽灵块被 `submittedRequestIds` 隐藏；新一轮 resume 冲突触发 `clearSubmitted(replyId)` 清空整轮已提交集合 → 幽灵块以「决定已派发」复活（截图第一张卡）。

### 1.5 次要：恢复扫描 CAS 空转
- `round_recovery.py:235` 每 30s 用硬编码 `expected_state_version=1` 转 awaiting_permission；轮版本已推进后永远 409（被吞），401 后照打。纯噪音，随 §3 D2 收口。

## 2. 官方与业界依据（源码级，钉版 site-packages 原文）

| 事实 | 出处 | 对本计划的约束 |
|---|---|---|
| 部分确认合法：只拒 extra_ids，子集接受 | agentscope/agent/_agent.py:1917-1933 | 删整包等值，改子集校验（D3） |
| 剩余 ASKING 再挂起不重发事件 | agent/_agent.py:3657+ `_next_action` Exit(parked) | 逐卡提交后 UI 保留其余 pending 卡即可，无需等新事件 |
| ConfirmResult.rules → engine.add_rule | agent/_agent.py:2008-2010；event/_event.py:468-480 | 「总是允许」走官方规则通道（D4） |
| suggested_rules 随 RequireUserConfirmEvent 的 tool_call 下发 | agent/_agent.py:2611-2618 | 投影须透传 suggested_rules 安全子集 |
| PermissionRule{tool_name, rule_content, behavior, source}；Bash 子串/前缀、Write/Read glob | permission/_rule.py:1-40 | 规则匹配语义由官方 tool.match_rule 决定，不自研 |
| PermissionEngine 建于 state.permission_context（会话级持久） | agent/_agent.py:208；permission/_engine.py | 规则生命周期＝会话，无需自建规则库 |
| 并发批 kept_rules 去重、安全 ASK（bypass_immune）不去重 | agent/_agent.py:2560-2590 | 逐卡提交不得绕过安全 ASK |

业界对照（2026-12-04/05 源码级调研口径）：Codex 沙箱×审批矩阵、审批只面向模型发起动作、拒绝不重试；QwenPaw 沙箱与审批解耦；Claude Code 会话级 mode＋单次 once/always/deny、always 沉淀为规则、审批失败与权限判定两条消息。本计划 D3/D4 即对齐「逐调用独立审批＋规则沉淀」，D2 对齐「失败按域分流」。

## 3. 目标态设计（决策已锁，待用户审核）

### D1 凭证轮换单一事务
- 轮换＝刷新成功→持久化会话→**同步全消费方**（内核 pushAuthState）的单一事务，由 `ensureAccessToken` 的刷新路径拥有；内核从「登录时快照」变为「轮换订阅方」。删除「仅建立时推送」造成的断链可能。
- 内核云端客户端边界区分 401（凭证失效）与网络/5xx（不可达）：`get_round` 401 抛 `CloudCredentialInvalid`（新 typed 异常），不再归 None；`_acquire_running` 映射为独立域。
- 不新增「内核向主进程拉令牌」通道（避免第二机制）；主进程仍是唯一刷新权威。刷新失败按 unavailable 降级，不全局抛错。

### D2 resume 结果按域拆分（契约变更，先登记）
`HitlResumeResult.status` 终态集（替换现六态）：

| status | 域 | 触发 | UI 动作 |
|---|---|---|---|
| dispatched / dispatched_pending_validation / already_applied | 成功 | 官方受理 | 标记该请求已提交 |
| waiting_admission | 计费容量 | 云端 429 | 保持 submitting＋重试入口（复用同组决定） |
| admission_unknown | 传输 | 云端网络/5xx 不可达 | 弱化通知「云端暂不可达，正在重试」，非权限文案 |
| credential_invalid | 认证 | 云端 401 | 「登录态已失效，请重新登录」＋重登入口 |
| permission_conflict | 权限 | decisions ⊄ asking 或 digest 不符 | 「权限请求已变化」＋从快照刷新卡 |
| round_terminal | 生命周期 | 云端轮已终态 | 收口该轮（隐藏卡、终态提示），非冲突 toast |
| interrupted | 生命周期 | 官方 interrupted | 「本轮已打断」 |

- 错误码登记同步：CHAT_PERMISSION_CONFLICT 收窄为「子集/digest 不符」；CHAT_ADMISSION_WAIT 废弃（语义并入 round_terminal，新增 CHAT_ROUND_TERMINAL）；CHAT_ADMISSION_UNKNOWN 收窄为「网络/5xx」；新增 CHAT_CREDENTIAL_INVALID。
- `answer` 路径共享同一准入域拆分；其 question 集合校验不动（非本缺陷）。
- 恢复扫描 CAS 用读到的 `state_version`，删硬编码 1；已处目标态则跳过（幂等前置）。

### D3 部分确认对齐官方＋逐卡独立提交
- 内核校验改：`decisions ⊆ asking`＋逐条 digest 匹配；`_confirm_event` 只构造已决定 call 的 ConfirmResult（不再遍历全部 asking）。删整包等值分支。
- 前端 PermissionCard：每卡 decide 即独立 onSubmit（单元素 decisions），删「全部决定完才批量」逻辑与 fired 锁的整包语义。
- `clearSubmitted`/`revertSubmittedToPending` 改按请求 id 精确作用，不再清空整轮（消除幽灵复活路径）。
- 哨兵增补：锁官方「子集接受、extra 拒绝、剩余再挂起」语义。

### D4 「总是允许」走官方 rules 通道（产品决策点，建议采纳）
- 投影透传 `suggested_rules` 安全子集（tool_name/rule_content/behavior）。
- 权限卡在有 suggested_rules 时增「总是允许」动作；kernel `_confirm_event` 透传所选 rules（删硬编码 `rules=[]`）。
- 规则匹配/持久全由官方 PermissionEngine 承担，不自建规则表。
- **待用户拍板**：本期采纳 or 显式延后（延后须写清缺口与后续形态，不得悬空）。

### D5 单一归并权威
- 权限块状态结算语义收敛到 `reduce.ts:permissionStateFromToolResult`（导出复用），Provider 内联重复映射整删。
- USER_CONFIRM_RESULT 语义统一到权威实现（按 tool_call_ids 精确翻转，保留 Provider 现正确口径，reduce.ts 对齐）。
- 防复发断言：error/interrupted 结果必结算权限块；Provider 与 reduce 对同一事件序列产出一致块态。

## 4. 文件结构与泳道所有权（零重叠）

| 泳道 | 目录/文件 | 职责 |
|---|---|---|
| L0 设计登记 | docs/design/software-design/space-chat.md、client-infra.md、billing.md | 契约/错误码/凭证链先登记（实施前置） |
| L1 内核 | uwork-client/backend/uwork_kernel/{billing_round,chat_hitl,chat_hitl_rules,round_recovery}.py；tests/{test_chat_hitl,test_sentinel}.py | D1 边界 401、D2 域拆分、D3 子集校验、D4 rules 透传、CAS 收口 |
| L2 主进程 | uwork-client/frontend/src/main/{auth,kernel}.ts；__tests__/auth-session.test.ts | D1 轮换单一事务 |
| L3 渲染层 | uwork-client/frontend/src/renderer/src/pages/Chat.tsx、chat/{PermissionCard,UWorkChatProvider,reduce}.ts(x)；src/main/chat-event-projection.ts；对应 __tests__ | D2 域分流文案、D3 逐卡提交、D4 rules UI、D5 单一权威 |

L1/L2/L3 目录互斥，可 worktree 并行；L0 先行。chat-event-projection.ts 属 main 但只服务渲染投影，归 L3 所有权（L2 不碰）。

## 5. 任务分解

### Task 1: L0 契约与错误码登记（实施前置）

**Files:**
- Modify: docs/design/software-design/space-chat.md:265-293
- Modify: docs/design/software-design/client-infra.md（§7.1.1 运行时认证）
- Modify: docs/design/software-design/billing.md（§5.6 轮读 401 语义）

- [ ] **Step 1:** 把 §3 D2 表写入 space-chat.md §10 resume 结果登记，替换六态描述；错误码段收窄 CHAT_PERMISSION_CONFLICT/CHAT_ADMISSION_UNKNOWN、废弃 CHAT_ADMISSION_WAIT、新增 CHAT_CREDENTIAL_INVALID；resume 接口行改「子集校验（decisions ⊆ asking＋逐条 digest）」。
- [ ] **Step 2:** client-infra.md §7.1.1 登记「凭证轮换单一事务：刷新→持久化→全消费方同步；内核为订阅方」；billing.md 登记 get_round 401→CloudCredentialInvalid（区别于网络 None）。
- [ ] **Step 3:** D4 已采纳：登记 suggested_rules 投影白名单（tool_name/rule_content/behavior）与 ConfirmResult.rules 透传、会话级规则生命周期。
- [ ] **Step 4:** `make guardrails`（文档链接/边界/禁用词）绿。
- [ ] **Step 5:** Commit `docs(design): 登记 resume 域拆分契约与凭证轮换单一事务`

### Task 2: L1 云端边界区分 401（D1）

**Files:**
- Modify: uwork-client/backend/uwork_kernel/billing_round.py:254-306
- Test: uwork-client/backend/tests/test_chat_hitl.py

**Interfaces:**
- Produces: `CloudCredentialInvalid(RuntimeError)`；`get_round` 401 抛该异常，网络/5xx 仍 None，404 仍 CloudRoundUnavailable。

- [ ] **Step 1: 写失败测试**（用真实 `RoundBilling`＋`httpx.MockTransport`，auth_state 持令牌）

```python
async def test_get_round_401_raises_credential_invalid() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"code": "UNAUTHORIZED"})
    billing = RoundBilling(
        "http://cloud.test",
        transport=httpx.MockTransport(handler),
        auth_state=RuntimeAuthState(login_token="t"),
    )
    with pytest.raises(CloudCredentialInvalid):
        await billing.get_round("r1")
```

- [ ] **Step 2:** `cd uwork-client/backend && uv run pytest tests/test_chat_hitl.py::test_get_round_401_raises_credential_invalid -v` → FAIL（异常未定义）。
- [ ] **Step 3:** 实现——新增异常类；get_round 在 `response.status_code == 401` 分支 raise CloudCredentialInvalid；其余非 2xx 保持 None。

```python
class CloudCredentialInvalid(RuntimeError):
    """云端轮读 401：凭证失效，区别于网络不可达的 None。"""
```

- [ ] **Step 4:** 同命令 → PASS。
- [ ] **Step 5:** Commit `feat(kernel): 云端轮读区分凭证失效与不可达`

### Task 3: L1 resume 域拆分＋子集校验（D2/D3）

**Files:**
- Modify: uwork-client/backend/uwork_kernel/chat_hitl_rules.py:87-142,334-354
- Modify: uwork-client/backend/uwork_kernel/chat_hitl.py:184-261
- Test: uwork-client/backend/tests/test_chat_hitl.py

**Interfaces:**
- Consumes: Task 2 `CloudCredentialInvalid`。
- Produces: `HitlResumeResult.status` 终态集＝dispatched/dispatched_pending_validation/already_applied/waiting_admission/admission_unknown/credential_invalid/permission_conflict/round_terminal/interrupted；`_acquire_running` 返回 kind ∈ ok/waiting_admission/unknown/credential_invalid/round_terminal。

- [ ] **Step 1: 写失败测试（子集合法＋域分流）**——复用既有 `OfficialHistoryStub`/`RecordingCloud`/`_prepare`/`_service`/`_decisions`/`_digest`/`RAW_INPUTS`/`ensure_chat_schema`；给 `RecordingCloud.read_mode` 增 `"credential_invalid"`（get_round 抛 CloudCredentialInvalid）。

```python
async def test_resume_subset_of_asking_is_accepted(tmp_path: Path) -> None:
    db_path = tmp_path / "platform.db"
    ensure_chat_schema(db_path)
    official = OfficialHistoryStub(
        "awaiting_permission",
        {"call-1": RAW_INPUTS["call-1"], "call-2": RAW_INPUTS["call-2"]},
    )
    service = _service(official, RecordingCloud(), RecordingClose(), _prepare(db_path))
    result = await service.resume("s-1", "a-1", "r-1", _decisions(["call-1"]))
    assert result.status == "dispatched"
    assert len(service.official.chat_calls) == 1

async def test_resume_credential_invalid_is_own_domain(tmp_path: Path) -> None:
    db_path = tmp_path / "platform.db"
    ensure_chat_schema(db_path)
    official = OfficialHistoryStub("awaiting_permission", {"call-1": RAW_INPUTS["call-1"]})
    cloud = RecordingCloud(read_mode="credential_invalid")
    service = _service(official, cloud, RecordingClose(), _prepare(db_path))
    result = await service.resume("s-1", "a-1", "r-1", _decisions(["call-1"]))
    assert result.status == "credential_invalid"
    assert service.official.chat_calls == []

async def test_resume_cloud_terminal_is_round_terminal(tmp_path: Path) -> None:
    db_path = tmp_path / "platform.db"
    ensure_chat_schema(db_path)
    official = OfficialHistoryStub("awaiting_permission", {"call-1": RAW_INPUTS["call-1"]})
    cloud = RecordingCloud(round_body={
        "status": "closed", "execution_state": "terminal", "state_version": 4,
    })
    service = _service(official, cloud, RecordingClose(), _prepare(db_path))
    result = await service.resume("s-1", "a-1", "r-1", _decisions(["call-1"]))
    assert result.status == "round_terminal"
```

- [ ] **Step 2:** `uv run pytest tests/test_chat_hitl.py -k "subset or credential_invalid or round_terminal" -v` → FAIL。既有 `test_resume_rejects_partial_tool_set_before_cloud_or_chat` 断言旧整包语义，本步一并迁移为子集接受（删过时断言，不留双轨）。
- [ ] **Step 3:** 实现——
  - `_validate_asking_snapshot`：`if not {d.tool_call_id for d in decisions} <= set(asking): return _conflict(...)`；逐条 digest 校验保留；删等值分支。
  - `_confirm_event`：遍历 decisions（非 asking）构造 ConfirmResult；rules 透传见 Task 5。
  - `_acquire_running`：捕获 CloudCredentialInvalid → ("credential_invalid", None)；云端终态 → ("round_terminal", None)；网络 None×2 → ("unknown", None)。
  - `_resume`：kind 映射到对应 status；permission 域仍用 conflict→改名 permission_conflict。
  - `HitlResumeResult.status` Literal 扩为终态集；`_conflict` 仅权限域使用。
- [ ] **Step 4:** 同命令 → PASS；`uv run pytest tests/test_chat_hitl.py -v` 全绿（迁移旧整包 conflict 断言到新语义，删过时用例不留双轨）。
- [ ] **Step 5:** Commit `feat(kernel): resume 按域拆分并对齐官方子集确认`

### Task 4: L1 恢复扫描 CAS 收口（D2 次要）

**Files:**
- Modify: uwork-client/backend/uwork_kernel/round_recovery.py:229-240
- Test: uwork-client/backend/tests/test_round_recovery.py（既有，增定向用例）

- [ ] **Step 1:** 写失败测试：轮已 awaiting_permission 且 version=2 时，recover_once 不再用 version=1 盲转（断言无 409 调用或跳过）。
- [ ] **Step 2:** 运行 → FAIL。
- [ ] **Step 3:** 实现——用 `cloud_round.get("state_version")` 作 expected；当前 execution_state 已 awaiting_permission 则跳过 transition。删硬编码 1。
- [ ] **Step 4:** 运行 → PASS。
- [ ] **Step 5:** Commit `fix(kernel): 恢复扫描按当前版本 CAS，删盲转常量`

### Task 5: L1 rules 透传（D4，已采纳）

**Files:**
- Modify: uwork-client/backend/uwork_kernel/chat_hitl_rules.py:334-350（_confirm_event）
- Modify: uwork-client/backend/uwork_kernel/chat_hitl_rules.py:47-55（PermissionDecisionInput 增 rules 可选字段）
- Test: uwork-client/backend/tests/test_chat_hitl.py

- [ ] **Step 1:** 写失败测试：decisions 携 rules 时，构造的 UserConfirmResultEvent.confirm_results[i].rules 等于所选规则；无 rules 时为空列表（非 None 兜底）。
- [ ] **Step 2:** 运行 → FAIL。
- [ ] **Step 3:** 实现——PermissionDecisionInput 增 `rules: list[dict] | None`（extra=forbid 保持）；_confirm_event 把 rules 装入 ConfirmResult.rules；删硬编码 `rules=[]` 改为透传。规则合法性由官方引擎消费，内核不做第二份校验。
- [ ] **Step 4:** 运行 → PASS。
- [ ] **Step 5:** Commit `feat(kernel): 确认结果透传官方权限规则`

### Task 6: L1 哨兵增补（官方语义防复发）

**Files:**
- Modify: uwork-client/backend/tests/test_sentinel.py

- [ ] **Step 1:** 增断言锁官方符号面：`ConfirmResult.rules` 字段存在；`_check_incoming_event` 对子集接受/extra 拒绝（用官方 app 真实调用或源码符号断言，按既有哨兵形制）。
- [ ] **Step 2:** `uv run pytest tests/test_sentinel.py -v` → PASS（首次即应抓出现存违规若官方语义被误改）。
- [ ] **Step 3:** Commit `test(kernel): 哨兵锁官方部分确认与规则字段`

### Task 7: L2 凭证轮换单一事务（D1）

**Files:**
- Modify: uwork-client/frontend/src/main/auth.ts:90-129
- Test: uwork-client/frontend/src/main/__tests__/auth-session.test.ts

**Interfaces:**
- Consumes: `supervisor.pushAuthState({loginToken})`（kernel.ts:159，既有）。
- Produces: 刷新成功路径内在地同步内核令牌；轮换＝持久化＋全消费方同步单一事务。

- [ ] **Step 1: 写失败测试**——经真实导出 `currentBearerToken()` 驱动刷新（先 `establishSession` 建立活跃账号并令 access 过期），`refreshPersistedSession` 走既有 vi.mock 替身。

```typescript
it("刷新成功后同步内核令牌（轮换单一事务）", async () => {
  await establishSession({ account_id: "acct-1", refresh_token: "r1", access_token: "old", expires_in: 900 }, "a@b.c");
  vi.mocked(refreshPersistedSession).mockResolvedValue({
    kind: "refreshed", access_token: "new-token", refresh_token: "r2",
    expires_at: Date.now() + 900_000, session_persistence: "encrypted",
  });
  // 令内存 access 过期后取 Bearer，触发刷新路径
  await currentBearerToken();
  expect(mocks.pushAuthState).toHaveBeenCalledWith({ loginToken: "new-token" });
});
```

- [ ] **Step 2:** `cd uwork-client/frontend && pnpm test -- auth-session` → FAIL。
- [ ] **Step 3:** 实现——在 `ensureAccessToken` 刷新 `outcome.kind === "refreshed"` 分支，更新 `access` 后调用 `await supervisor.pushAuthState({ loginToken: outcome.access_token })`；推送失败按降级处理（保留新 access，记录待补推），不抛断主流程。注释只写 WHY（轮换须同步全消费方，否则内核 15min 后 401）。
- [ ] **Step 4:** `pnpm test -- auth-session` → PASS；`pnpm typecheck` 绿。
- [ ] **Step 5:** Commit `fix(client): 凭证轮换同步内核，闭合断链`

### Task 8: L3 单一归并权威（D5）

**Files:**
- Modify: uwork-client/frontend/src/renderer/src/pages/chat/reduce.ts:162-167（导出 permissionStateFromToolResult）
- Modify: uwork-client/frontend/src/renderer/src/pages/chat/UWorkChatProvider.ts:543-556,585-607
- Test: uwork-client/frontend/src/renderer/src/pages/chat/__tests__/reduce.test.ts、provider.test.ts

- [ ] **Step 1: 写失败测试（防复发：error 必结算）**

```typescript
it("error 工具结果把 submitting 权限块结算为 allowed", () => {
  const state = applyStreamEnvelope(withSubmittingPermission, envelope({
    type: "CUSTOM:chat_tool_result_summary", tool_call_id: "t1", state: "error",
  }));
  expect(permissionBlockOf(state, "t1").state).toBe("allowed");
});
```

- [ ] **Step 2:** `pnpm test -- reduce provider` → FAIL（Provider 内联映射漏 error）。
- [ ] **Step 3:** 实现——reduce.ts 导出 `permissionStateFromToolResult`；Provider 的 `CUSTOM:chat_tool_result_summary` 结算改调该函数，删内联三元映射；USER_CONFIRM_RESULT 两处统一到按 tool_call_ids 精确翻转（reduce.ts 对齐 Provider 口径）。
- [ ] **Step 4:** `pnpm test -- reduce provider chatEventBoundary` → PASS；负向验证：临时把映射改回漏 error，断言变红，再改回。
- [ ] **Step 5:** Commit `refactor(client): 权限块结算收敛单一权威，删漂移映射`

### Task 9: L3 逐卡独立提交＋精确回退（D3）

**Files:**
- Modify: uwork-client/frontend/src/renderer/src/pages/chat/PermissionCard.tsx:26-72
- Modify: uwork-client/frontend/src/renderer/src/pages/Chat.tsx:762-837
- Test: uwork-client/frontend/src/renderer/src/pages/chat/__tests__/permission.test.tsx、pages/__tests__/Chat.test.tsx

- [ ] **Step 1: 写失败测试**

```typescript
it("单卡决定即独立提交，不等其余卡", async () => {
  render(<PermissionCard blocks={[block("t1"), block("t2")]} onSubmit={onSubmit} />);
  fireEvent.click(screen.getByLabelText("允许一次 执行命令"));
  expect(onSubmit).toHaveBeenCalledWith([expect.objectContaining({ tool_call_id: "t1" })]);
});
```

- [ ] **Step 2:** `pnpm test -- permission Chat` → FAIL。
- [ ] **Step 3:** 实现——
  - PermissionCard.decide：记录该卡决定后立即 `onSubmit([{tool_call_id, request_digest, confirmed}])`；删「awaiting.every 才提交」与整包 fired 语义（保留单卡 submitting 防重）。
  - Chat.tsx：`clearSubmitted`/`revertSubmittedToPending` 按本次 decisions 的 request id 精确作用，不清空整轮；`requestIdsOfDecisions` 保留。
- [ ] **Step 4:** `pnpm test -- permission Chat` → PASS；迁移旧「整包提交」用例到逐卡语义，删过时断言。
- [ ] **Step 5:** Commit `feat(client): 权限逐卡独立提交，回退按请求精确作用`

### Task 10: L3 resume 域分流文案（D2）

**Files:**
- Modify: uwork-client/frontend/src/renderer/src/pages/Chat.tsx:80-108,794-837
- Test: uwork-client/frontend/src/renderer/src/pages/__tests__/Chat.test.tsx

- [ ] **Step 1: 写失败测试（各域独立文案/动作）**

```typescript
it.each([
  ["credential_invalid", "登录态已失效，请重新登录"],
  ["admission_unknown", "云端暂不可达"],
  ["round_terminal", "本轮已结束"],
  ["permission_conflict", "权限请求已变化"],
])("resume %s 分流到独立提示", async (status, text) => {
  mocks.resumeResolved({ status: 200, body: { status } });
  ...
  expect(await screen.findByText(new RegExp(text))).toBeInTheDocument();
});
```

- [ ] **Step 2:** `pnpm test -- Chat` → FAIL。
- [ ] **Step 3:** 实现——`ResumeOutcome` 扩为域 union；`resumeOutcomeOf` 按新 status 集映射；submitDecisions/retryAdmission 按域给文案与动作（credential_invalid 给重登入口、permission_conflict 触发快照刷新、round_terminal 收口、admission_unknown 弱化通知）。删单一 conflict toast 分支。
- [ ] **Step 4:** `pnpm test -- Chat` → PASS；`pnpm typecheck` 绿。
- [ ] **Step 5:** Commit `feat(client): resume 失败按域分流提示与动作`

### Task 11: L3 suggested_rules 投影＋「总是允许」UI（D4，已采纳）

**Files:**
- Modify: uwork-client/frontend/src/main/chat-event-projection.ts:318-346
- Modify: uwork-client/frontend/src/renderer/src/pages/chat/PermissionCard.tsx
- Modify: uwork-client/frontend/src/renderer/src/pages/chat/UWorkChatProvider.ts（PermissionBlock 增 suggested_rules）
- Test: chat-event-projection.test.ts、permission.test.tsx

- [ ] **Step 1:** 写失败测试：REQUIRE_USER_CONFIRM 投影透传 suggested_rules 安全子集；有规则时卡渲染「总是允许」，点击提交携 rules。
- [ ] **Step 2:** `pnpm test -- chat-event-projection permission` → FAIL。
- [ ] **Step 3:** 实现——投影白名单增 suggested_rules（tool_name/rule_content/behavior）；PermissionBlock 增字段；PermissionCard 有规则时增「总是允许」按钮，decide 携所选 rule；无规则维持两键。
- [ ] **Step 4:** 运行 → PASS；`pnpm typecheck` 绿。
- [ ] **Step 5:** Commit `feat(client): 权限卡接入官方总是允许规则`

## 6. 验证与门禁

- 内核：`make kernel-test`、`make kernel-lint`；`uv run pytest tests/test_sentinel.py -v` 必跑。
- 客户端：`pnpm test`（vitest run）、`make client-check`。
- 全量：`make guardrails`＋`make check`；涉及内核联调 `pnpm smoke:kernel`。
- 集成验证（直调真实官方 app，不手搓平行 mock）：部分确认执行一条＋剩余再挂起；401 → credential_invalid 域；error 结果结算权限块。
- gate 红先归因（本次改动 vs 既有环境红，按 HEAD 基线差集），禁 `--no-verify`。
- 真机判据（断言不可替代）：长会话（>15min）挂起后确认不再误报权限冲突；失败工具不留幽灵卡；逐卡提交其余卡保持可操作；「总是允许」后同类调用不再弹卡。

## 7. 执行方式

- 载体＝Qoder 新会话＋worktree 双隔离；L1/L2/L3 目录互斥可并行，L0 先行。每泳道所有权边界明确，越界即停。
- 分阶段 commit（每 Task 一提交）；**merge/push 须用户确认**，不自动合 main。
- 实施禁用子代理；只读 reviewer 子代理可用于审核轮。
- 决策已拍板（§8）；D4 纳入本期。merge/push 须用户确认。

## 8. 决策裁定（用户已拍板 2026-12-06）

1. **D4「总是允许」本期采纳**：走官方 suggested_rules＋ConfirmResult.rules＋会话级 PermissionEngine，Task 5/11 纳入本期，不自建规则库。
2. **status 命名取最优**：permission_conflict / round_terminal / credential_invalid / admission_unknown（round_terminal 对齐 RunState.TERMINAL 与云端 execution_state=terminal 词汇）；错误码 CHAT_ROUND_TERMINAL / CHAT_CREDENTIAL_INVALID 新增，CHAT_ADMISSION_WAIT 废弃。登记后全局唯一。
3. **credential_invalid 仅提示重登**：不加主进程静默刷新重试链（避免第二机制）；正常路径由 D1 轮换单一事务保证不失效。

实施载体：Qoder 新任务会话＋worktree 双隔离；自定义模型 DeepSeek-V4.1-Flash-1017（modelKey `byok:186ea26b-2325-4c35-b212-9f33675f27c6`，bailian，ready）。merge/push 须用户确认。

## 9. Self-Review

- 根因覆盖：1.1→D1/Task2/7；1.2→D2/Task3/10；1.3→D3/Task3/9；1.4→D5/Task8；1.5→Task4。无悬空症状。
- 减法核验：删整包等值分支、删 Provider 内联重复映射、删硬编码 CAS 常量、删单一 conflict toast、删整包 fired 语义——本批以删为主，符合预算门。
- 官方依据均出自钉版 site-packages 原文（§2 表），非 README/版本推断。
- 无 placeholder：各 Task 含真实测试代码与实现要点；测试命令已核实（pnpm test＝vitest run、make kernel-test＝pytest）。
- 类型一致：HitlResumeResult.status 终态集在 Task3 定义，Task10 前端 union 与之对齐；CloudCredentialInvalid 在 Task2 定义，Task3 消费。