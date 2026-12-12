# LLM 消息气泡过程区系统化修复与授权卡去定时 实施计划

> **给执行代理：** 必用子技能：superpowers:subagent-driven-development（推荐）或 superpowers:executing-plans 逐任务执行；步骤用复选框（`- [ ]`）跟踪。

**目标：** 把「深度思考」并入与工具执行同款的步骤行（无输入参数、正文流式输出），统一过程组状态与计数口径，补齐流式内滚跟随与失败可见性，让已决回执可回看，并移除授权卡上的到期时间。

**架构：** 渲染层过程区只保留一种步骤行：工具行与思考行共用行模型、展开生命周期与代码块正文，思考行仅缺输入参数摘要。工具结果正文由主进程在官方 `TOOL_RESULT_TEXT_DELTA` 上逐帧投影、渲染层增量拼接，终态全文仍以结束事件的全量摘要为准。授权卡不再展示到期时间，权限到期回填链路整体删除。

**技术栈：** TypeScript、React、Ant Design X、Vitest；Electron 主进程投影与渲染层归并；样式全部走既有 token。

**规格：** [client-ui.md](../design/client-ui.md) §5（执行链、九项交互基线、回合头计时）；[space-chat.md](../design/software-design/space-chat.md) §8.14（HITL 与工具结果事件）；[chat.md](../specs/client/chat.md) W7c/W8（执行链保真与自动展开）。

## 全局约束

- 文档与代码注释一律中文；禁用词零命中（GUARDRAIL-06）。
- 颜色、间距、圆角只用既有 token（`chat.css` 口径），不写色值与像素字面量。
- 产品未发布：废弃字段直接删除，不留兼容、别名或双轨。
- 新增事件先登记 `software-design` 再实现；界面口径先回写 `client-ui.md` 再执行。
- 不改内核与云端，不改 AgentScope 钉版 2.0.12 的调用面。
- 提交前跑 `make guardrails`、`make client-check` 与 `uwork-client/frontend` 的 `pnpm test`。
- 提交信息用 Conventional Commits，作用域 `chat`，首行不超过 100 字符；禁止跳过钩子。
- 过程截图与日志放 `tmp/`，任务结束清理，不入库。

## 文件结构

| 文件 | 职责 | 本计划改动 |
|---|---|---|
| `uwork-client/frontend/src/renderer/src/pages/chat/blocks/stepRows.tsx` | 步骤行模型：终态判定、图标色调、详情文本 | 失败判定收窄；新增思考行分支 |
| `uwork-client/frontend/src/renderer/src/pages/chat/blocks/ProcessBlocks.tsx` | 过程组与步骤行渲染、回执、流式跟随 | 删除思考专用行；统一行渲染；新增贴底跟随 |
| `uwork-client/frontend/src/renderer/src/pages/chat/UWorkChatProvider.ts` | 消息与事件归并、过程组计数 | 失败计数纳入被拒；工具结果增量归并 |
| `uwork-client/frontend/src/main/chat-event-projection.ts` | 官方事件到渲染层的安全投影 | 结果文本增量逐帧投影 |
| `uwork-client/frontend/src/renderer/src/pages/chat/PermissionCard.tsx` | 授权卡 | 删除到期时间 |
| `uwork-client/frontend/src/renderer/src/pages/chat/Chat.tsx` | 会话页与轮读回填 | 删除权限到期回填 |
| `uwork-client/frontend/src/renderer/src/pages/chat/useRoundPolling.ts` | 当前轮轮询 | 删除到期字段 |
| `uwork-client/frontend/src/renderer/src/pages/chat.css` | 对话区样式 | 删除思考专用样式；新增行头常驻与失败色 |
| `docs/design/client-ui.md` | 界面规格真源 | 回写过程区与授权卡口径 |
| `docs/design/software-design/space-chat.md` | 事件与 HITL 登记 | 登记结果增量事件 |
| `docs/specs/client/chat.md` | 客户端需求故事 | W8 补思考与结果流式呈现 |

---

## 任务 0：设计与需求口径回写

**Files:**
- Modify: `docs/design/client-ui.md:75`、`:77`、`:83`、`:88`
- Modify: `docs/design/software-design/space-chat.md:518`
- Modify: `docs/specs/client/chat.md:139`

**Interfaces:**
- Produces: 后续任务引用的界面口径（思考行同款、流式、失败/中断词表、回执可展开、授权卡无到期）。

- [ ] **Step 1: 回写 client-ui.md 的授权卡与过程区口径**

在 `docs/design/client-ui.md` 做四处精确替换：

1. 将 `面板头部保留到期与「打断」入口` 替换为 `面板头部保留「打断」入口`。
2. 将 `思考为组内「深度思考」行` 替换为 `思考为组内「深度思考」行（与工具行同款：无输入参数摘要，正文走同一代码块并流式输出）`。
3. 将 `已决 HITL 回执链内原位一等行不折叠，挂起卡仍在发送框槽` 替换为 `已决 HITL 回执链内原位一等行不折叠、可点击展开详情（问题标题/权限摘要），挂起卡仍在发送框槽`。
4. 将 `执行链工具组**组头常驻**、组内行区限高 **320px**（\`.uw-step-rows\`，超出纵向滚动，与围栏代码同档）；` 替换为 `执行链工具组**组头常驻**；单行组不整体限高，详情块限高 **320px** 内滚并流式贴底跟随；多行组行区限高 **320px**，展开行头 sticky 常驻；`。
5. 将 `「已失败」只给含真实失败步骤的组；终态末组按轮终态＝「已中断」；其余历史组＝「已处理」。` 替换为 `「已失败」只给含真实失败步骤（error/denied）的组，interrupted 不计失败；终态末组按轮终态＝「已中断」；其余历史组＝「已处理」。`
6. 将回合头计时段中的 `状态行追加净执行时长段——运行中「 · 已工作 N 分钟」（<60s 显示「已工作不足 1 分钟」，≥60s 向下取整分钟；本地 1s tick＝内核基线 worked_ms＋当前段已耗），终态「 · 耗时 M分S秒」（<60s 按秒；定格为快照/轮读权威值）` 替换为 `状态行追加「 · 耗时 M分S秒」（<60s 按秒；定格为快照/轮读权威值；忙态无链级头，不显示运行中计时）`。

- [ ] **Step 2: 登记工具结果增量事件**

在 `docs/design/software-design/space-chat.md` 的 AskUser 问答行之后新增一行：

```markdown
| 工具结果流式增量 | `CUSTOM:chat_tool_result_delta`（新增） | 官方 `TOOL_RESULT_TEXT_DELTA` → main 投影 → `chat:event` | `{reply_id,tool_call_id,delta}`，仅文本增量；二进制 `TOOL_RESULT_DATA_DELTA` 不投影 | 显示层增量拼接 `result_text`；终态全文以 `chat_tool_result_summary`（END 全量）幂等覆盖 |
```

- [ ] **Step 3: 补 W8 故事的流式呈现判据**

在 `docs/specs/client/chat.md` 的 W8 故事末尾追加：

```markdown
思考行与工具行同款（无输入参数摘要），正文随思考增量流式呈现；工具结果正文随官方结果增量流式呈现，终态全文以结果收口为准。
```

- [ ] **Step 4: 跑文档护栏**

Run: `make guardrails`
Expected: 七项护栏通过（含文档链接与禁用词）。

- [ ] **Step 5: 提交**

```bash
git add docs/design/client-ui.md docs/design/software-design/space-chat.md docs/specs/client/chat.md
git commit -m "docs(chat): 回写过程区同款思考行与授权卡去定时口径"
```

---

## 任务 1：过程组状态与计数同源

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/pages/chat/blocks/stepRows.tsx:55-66`
- Modify: `uwork-client/frontend/src/renderer/src/pages/chat/UWorkChatProvider.ts:210-228`
- Test: `uwork-client/frontend/src/renderer/src/pages/chat/__tests__/rounds.test.ts`
- Test: `uwork-client/frontend/src/renderer/src/pages/chat/__tests__/processTerminal.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/pages/chat/__tests__/ChatView.test.tsx`

**Interfaces:**
- Produces: `stepFailed(step)` 仅把 error/denied（权限 rejected 同口径）判为真实失败；`ChatRound.failed` 统计 error 与 denied；`groupStatusOf` 的 `failedStep` 语义随之收窄。
- Consumes: 既有 `groupStatusOf`、`hasFailingStep` 调用点。

- [ ] **Step 1: 写失败测试（计数口径）**

在 `rounds.test.ts` 的 `describe("deriveRounds")` 内新增：

```ts
it("被拒工具计失败不计执行；中断计执行不计失败", () => {
  const segments = deriveRounds([tool("success"), tool("denied"), tool("interrupted")]);
  const group = segments[0];
  if (group.kind !== "group") return;
  expect(group.round.executed).toBe(2);
  expect(group.round.failed).toBe(1);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd uwork-client/frontend && pnpm test -- rounds.test.ts`
Expected: FAIL，`failed` 为 0（denied 未计入）。

- [ ] **Step 3: 实现计数与失败判定**

`UWorkChatProvider.ts` 的 `settledCountsOf`：

```ts
if (!SETTLED_TOOL_STATES.has(state)) continue;
executed += 1;
if (state === "error" || state === "denied") failed += 1;
```

同步把函数注释改为「success/error/interrupted 计执行；error/denied 另计失败；interrupted 不计失败」。

`stepRows.tsx` 的 `stepFailed`：

```ts
/** 行是否为真实失败证据（error/denied；权限 rejected 同口径）；interrupted 不计失败。 */
export function stepFailed(step: StepLike): boolean {
  const state = stateOf(step);
  if (step.kind === "permission") return state === "rejected";
  if (step.kind === "ask") return state === "error" || state === "denied" || state === "interrupted";
  return state === "error" || state === "denied";
}
```

`hasFailingStep` 的注释改为「组内是否存在真实失败步骤（error/denied；组头「已失败」只据此判定）」。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd uwork-client/frontend && pnpm test -- rounds.test.ts`
Expected: PASS。

- [ ] **Step 5: 写组头状态词测试**

在 `processTerminal.test.tsx` 顶部从 `../blocks/ProcessBlocks` 追加导入 `groupStatusOf`，并新增：

```ts
describe("组头状态词闭集", () => {
  it("含真实失败步骤＝已失败；中断轮末组＝已中断；仅中断的历史组＝已处理", () => {
    expect(groupStatusOf({
      busy: false, isTail: false, lifecycle: "completed", lastKind: "tool", failedStep: true,
    })).toBe("已失败");
    expect(groupStatusOf({
      busy: false, isTail: true, lifecycle: "interrupted", lastKind: "tool", failedStep: false,
    })).toBe("已中断");
    expect(groupStatusOf({
      busy: false, isTail: false, lifecycle: "interrupted", lastKind: "tool", failedStep: false,
    })).toBe("已处理");
  });
});
```

- [ ] **Step 6: 运行测试确认通过**

Run: `cd uwork-client/frontend && pnpm test -- processTerminal.test.tsx`
Expected: PASS。

- [ ] **Step 7: 写集成测试（被拒工具的组头）**

在 `ChatView.test.tsx` 的 `describe("执行链分段与折叠（七轮反馈）")` 内新增：

```ts
it("被拒工具计入失败：组头「已失败 · 已执行 1 · 失败 1」", () => {
  render(<MemoryRouter><ChatView messages={[{
    id: "a-1", status: "success", message: assistant([
      toolBlock("t1", "读取", "success"),
      toolBlock("t2", "写入", "denied"),
    ]),
  }]} /></MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name: /已完成/ }));
  expect(screen.getByRole("button", { name: /已失败/ })).toBeInTheDocument();
  expect(screen.getByText(/已执行 1 · 失败 1/)).toBeInTheDocument();
});
```

- [ ] **Step 8: 运行集成测试确认通过**

Run: `cd uwork-client/frontend && pnpm test -- ChatView.test.tsx`
Expected: PASS。

- [ ] **Step 9: 提交**

```bash
git add uwork-client/frontend/src/renderer/src/pages/chat/blocks/stepRows.tsx uwork-client/frontend/src/renderer/src/pages/chat/UWorkChatProvider.ts uwork-client/frontend/src/renderer/src/pages/chat/__tests__/rounds.test.ts uwork-client/frontend/src/renderer/src/pages/chat/__tests__/processTerminal.test.tsx uwork-client/frontend/src/renderer/src/pages/chat/__tests__/ChatView.test.tsx
git commit -m "fix(chat): 过程组失败计数纳入被拒工具，中断不再计失败"
```

---

## 任务 2：深度思考并入工具步骤行

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/pages/chat/blocks/stepRows.tsx:20-35`、`:47-53`、`:95-153`
- Modify: `uwork-client/frontend/src/renderer/src/pages/chat/blocks/ProcessBlocks.tsx:14-22`、`:122-162`、`:186-202`、`:234-296`
- Modify: `uwork-client/frontend/src/renderer/src/pages/chat.css:1310-1345`
- Test: `uwork-client/frontend/src/renderer/src/pages/chat/__tests__/processTerminal.test.tsx`

**Interfaces:**
- Produces: `RowBlock` 新增可选 `text?: string; stream_state?: string;`；`rowOf` 支持 `kind === "thinking"`；`stepOfRow(row): RoundStep<RowBlock> | null` 供过程组统一取步骤。
- Removes: `ThinkingRow` 组件与 `.uw-thinking-row`、`.uw-step-think-head`、`.uw-step-think-title`、`.uw-thinking-body` 样式。
- 行为口径：思考行沿用工具行的展开生命周期——流式中作为当前行自动展开并持续输出，结算后收起，用户点击展开优先；不再出现「流结束瞬间自动回弹」的专用行为。

- [ ] **Step 1: 写失败测试（思考行同款）**

在 `processTerminal.test.tsx` 的思考行 describe 内新增：

```ts
it("思考行与工具行同款：流式自动展开正文到代码块，无参数摘要", () => {
  const { rerender } = render(<ProcessGroup
    round={roundOf([thinking("streaming")])}
    status="正在思考" open onToggle={() => {}} active />);
  expect(document.querySelector(".uw-step-code")?.textContent).toContain("想");
  expect(document.querySelector(".uw-thinking-body")).toBeNull();
  expect(document.querySelector(".uw-step-summary")).toBeNull();
  rerender(<ProcessGroup
    round={roundOf([thinking("done")])}
    status="已处理" open onToggle={() => {}} settled />);
  expect(document.querySelector(".uw-step-code")).toBeNull();
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd uwork-client/frontend && pnpm test -- processTerminal.test.tsx`
Expected: FAIL，找不到 `.uw-step-code`（现状思考走独立组件与 markdown 正文）。

- [ ] **Step 3: 扩展行模型**

`stepRows.tsx` 的 `RowBlock` 增加两个可选字段：

```ts
text?: string;
stream_state?: string;
```

`stepSettled` 增加思考分支（放在函数开头）：

```ts
if (step.kind === "thinking") {
  const streamState = (step.block as { stream_state?: string }).stream_state;
  return streamState !== "streaming";
}
```

`rowOf` 在 `if (step.kind === "ask")` 之前增加思考分支：

```ts
if (step.kind === "thinking") {
  const text = typeof block.text === "string" ? block.text : "";
  const streamState = typeof block.stream_state === "string" ? block.stream_state : "";
  return {
    label: "深度思考",
    summary: "",
    ...(streamState === "streaming" && !settled && !waiting
      ? { tone: "running", icon: <LoadingOutlined spin /> }
      : { tone: "muted", icon: <BulbOutlined /> }),
    detail: text !== "" ? [text] : [],
  };
}
```

在 `stepRows.tsx` 的图标导入中补 `BulbOutlined`。

- [ ] **Step 4: 统一过程组行渲染**

`ProcessBlocks.tsx`：

1. 删除 `ThinkingRow` 组件及其 `XMarkdown`、`markdownConfig`、`markdownStreaming`、`BulbOutlined`、`LoadingOutlined` 导入；`useEffect` 若不再使用一并删除。
2. 在 `groupRowsOf` 之后新增：

```ts
/** 组内行统一取步骤：思考行把连续思考块合并为一条无参数步骤。 */
function stepOfRow(row: GroupRow): RoundStep<RowBlock> | null {
  if (row.kind === "row") return row.step;
  const first = row.blocks[0];
  if (first === undefined) return null;
  const last = row.blocks[row.blocks.length - 1];
  return {
    kind: "thinking",
    block: {
      id: first.id,
      type: "thinking",
      text: row.blocks.map((block) => block.text).join("\n\n"),
      stream_state: last?.stream_state ?? "done",
    },
  };
}
```

3. `currentKey` 改为：

```ts
const currentKey = (() => {
  if (!active) return null;
  const last = rows[rows.length - 1];
  if (last === undefined) return null;
  const step = stepOfRow(last);
  return step !== null && !stepSettled(step) ? last.key : null;
})();
```

4. `focusKey` 的两处查找改为先取 `stepOfRow` 再判定：

```ts
const failedRow = [...rows].reverse().find((row) => {
  const step = stepOfRow(row);
  return step !== null && stepFailed(step);
});
if (failedRow !== undefined) return failedRow.key;
const unclosed = [...rows].reverse().find((row) => {
  const step = stepOfRow(row);
  return step !== null && !stepSettled(step);
});
return unclosed?.key ?? null;
```

5. `renderRows` 删除思考分支，统一渲染：

```tsx
const renderRows = (): ReactNode[] => rows.map((row) => {
  const step = stepOfRow(row);
  if (step === null) return null;
  const expanded = isExpanded(row.key);
  const detail = rowOf(step, settled, waiting);
  return (
    <div key={row.key} className="uw-step-item" data-kind={step.kind}>
      <button type="button" className="uw-step-row" aria-expanded={expanded}
        onClick={() => toggleRow(row.key)}>
        <span className={`uw-step-icon is-${detail.tone}`}>{detail.icon}</span>
        <span className="uw-step-label">{detail.label}</span>
        {detail.summary !== "" && (
          <>
            <span className="uw-step-sep" aria-hidden="true">·</span>
            <span className="uw-step-summary">{detail.summary}</span>
          </>
        )}
      </button>
      {expanded && detail.detail.length > 0 && (
        <div className="uw-step-detail">
          {detail.detail.map((text, detailIndex) => (
            <pre key={`${row.key}_${detailIndex}`} className="uw-step-code uw-tool-result-scroll">{text}</pre>
          ))}
        </div>
      )}
    </div>
  );
});
```

- [ ] **Step 5: 删除思考专用样式**

删除 `chat.css` 中 `.uw-thinking-row`、`.uw-step-think-head`、`.uw-step-think-head:hover`、`.uw-step-think-title`、`.uw-thinking-body` 五条规则（含「思考游程折叠行」注释行）。

- [ ] **Step 6: 运行相关测试确认通过**

Run: `cd uwork-client/frontend && pnpm test -- processTerminal.test.tsx ChatView.test.tsx`
Expected: PASS（既有「深度思考」点击展开用例仍成立）。

- [ ] **Step 7: 提交**

```bash
git add uwork-client/frontend/src/renderer/src/pages/chat/blocks/stepRows.tsx uwork-client/frontend/src/renderer/src/pages/chat/blocks/ProcessBlocks.tsx uwork-client/frontend/src/renderer/src/pages/chat.css uwork-client/frontend/src/renderer/src/pages/chat/__tests__/processTerminal.test.tsx
git commit -m "refactor(chat): 深度思考并入工具步骤行，正文走同款代码块"
```

---

## 任务 3：工具结果正文流式投影

**Files:**
- Modify: `uwork-client/frontend/src/main/chat-event-projection.ts:311-319`
- Modify: `uwork-client/frontend/src/renderer/src/pages/chat/UWorkChatProvider.ts:641-650`
- Test: `uwork-client/frontend/src/main/__tests__/chat-event-projection.test.ts:120-141`
- Test: `uwork-client/frontend/src/renderer/src/pages/chat/__tests__/provider.test.ts`

**Interfaces:**
- Produces: `CUSTOM:chat_tool_result_delta`，载荷 `{reply_id, tool_call_id, delta}`；渲染层把 `delta` 追加到同 `tool_call_id` 工具块的 `result_text`。
- Consumes: 官方 `TOOL_RESULT_TEXT_DELTA`（主进程既有全量缓冲保留，供结束事件使用）。

- [ ] **Step 1: 写失败测试（主进程投影）**

把 `chat-event-projection.test.ts` 中「TOOL_RESULT 文本增量不逐帧转发」用例替换为：

```ts
it("TOOL_RESULT 文本增量逐帧投影，END 仍发全量摘要", () => {
  const state = createProjectionState();
  expect(projectRendererEvent({
    type: "TOOL_RESULT_TEXT_DELTA", reply_id: "r1", tool_call_id: "t1", delta: "命令输出第一行\n",
  }, state)).toEqual([{
    type: "CUSTOM:chat_tool_result_delta", name: "chat_tool_result_delta",
    reply_id: "r1", tool_call_id: "t1", delta: "命令输出第一行\n",
  }]);
  expect(projectRendererEvent({
    type: "TOOL_RESULT_TEXT_DELTA", reply_id: "r1", tool_call_id: "t1", delta: "第二行",
  }, state)).toEqual([{
    type: "CUSTOM:chat_tool_result_delta", name: "chat_tool_result_delta",
    reply_id: "r1", tool_call_id: "t1", delta: "第二行",
  }]);
  const projected = projectRendererEvent({
    type: "TOOL_RESULT_END", reply_id: "r1", tool_call_id: "t1", state: "success",
  }, state);
  expect(projected).toHaveLength(1);
  expect(projected[0]).toMatchObject({
    type: "CUSTOM:chat_tool_result_summary", tool_call_id: "t1", state: "success",
    result_text: "命令输出第一行\n第二行",
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd uwork-client/frontend && pnpm test -- chat-event-projection.test.ts`
Expected: FAIL，增量事件当前返回空数组。

- [ ] **Step 3: 实现主进程增量投影**

把 `chat-event-projection.ts` 中合并处理两类增量的分支拆开：

```ts
if (type === "TOOL_RESULT_TEXT_DELTA") {
  const toolCallId = typeof raw.tool_call_id === "string" ? raw.tool_call_id : "";
  const delta = typeof raw.delta === "string" ? raw.delta : "";
  if (toolCallId === "" || delta === "") return [];
  const buffer = state.toolResults.get(toolCallId) ?? { text: "" };
  buffer.text += delta;
  state.toolResults.set(toolCallId, buffer);
  return [customEvent("chat_tool_result_delta", {
    reply_id: raw.reply_id, tool_call_id: toolCallId, delta,
  })];
}
if (type === "TOOL_RESULT_DATA_DELTA") {
  // 二进制 data/url 增量不投影（归一后无文本，不进显示层）
  return [];
}
```

- [ ] **Step 4: 运行主进程测试确认通过**

Run: `cd uwork-client/frontend && pnpm test -- chat-event-projection.test.ts`
Expected: PASS。

- [ ] **Step 5: 写失败测试（渲染层增量拼接）**

在 `provider.test.ts` 的 `describe("UWorkChatProvider")` 内新增：

```ts
it("工具结果增量逐帧拼接，END 全量摘要幂等覆盖", () => {
  let state = applyStreamEnvelope(emptyStreamState(), envelope(1, {
    type: "TOOL_CALL_START", reply_id: "r-1", tool_call_id: "t1", tool_call_name: "Read",
  }));
  state = applyStreamEnvelope(state, envelope(2, {
    type: "CUSTOM:chat_tool_result_delta", reply_id: "r-1", tool_call_id: "t1", delta: "第一行",
  }));
  state = applyStreamEnvelope(state, envelope(3, {
    type: "CUSTOM:chat_tool_result_delta", reply_id: "r-1", tool_call_id: "t1", delta: "第二行",
  }));
  const toolOf = (value: ReturnType<typeof applyStreamEnvelope>) =>
    value.messages[0]?.message.blocks.find((block) => block.type === "tool");
  expect(toolOf(state)).toMatchObject({ result_text: "第一行第二行" });
  state = applyStreamEnvelope(state, envelope(4, {
    type: "CUSTOM:chat_tool_result_summary", reply_id: "r-1", tool_call_id: "t1",
    state: "success", summary: "完成", result_text: "第一行第二行",
  }));
  expect(toolOf(state)).toMatchObject({ state: "success", result_text: "第一行第二行" });
});
```

- [ ] **Step 6: 运行测试确认失败**

Run: `cd uwork-client/frontend && pnpm test -- provider.test.ts`
Expected: FAIL，`result_text` 未拼接。

- [ ] **Step 7: 实现渲染层增量归并**

在 `UWorkChatProvider.ts` 的 `CUSTOM:chat_tool_result_summary` 分支之前增加：

```ts
case "CUSTOM:chat_tool_result_delta": {
  const toolCallId = typeof event.tool_call_id === "string" ? event.tool_call_id : "";
  const index = blockIndexOf(blocks, (b) => b.type === "tool" && b.tool_call_id === toolCallId);
  if (index === -1 || typeof event.delta !== "string") break;
  const block = blocks[index] as ToolBlock;
  patchBlock(index, { result_text: `${block.result_text ?? ""}${event.delta}` });
  break;
}
```

- [ ] **Step 8: 运行测试确认通过**

Run: `cd uwork-client/frontend && pnpm test -- provider.test.ts`
Expected: PASS。

- [ ] **Step 9: 提交**

```bash
git add uwork-client/frontend/src/main/chat-event-projection.ts uwork-client/frontend/src/renderer/src/pages/chat/UWorkChatProvider.ts uwork-client/frontend/src/main/__tests__/chat-event-projection.test.ts uwork-client/frontend/src/renderer/src/pages/chat/__tests__/provider.test.ts
git commit -m "feat(chat): 工具结果正文逐帧投影，执行链流式呈现"
```

---

## 任务 4：流式详情贴底跟随与行头常驻

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/pages/chat/blocks/ProcessBlocks.tsx:268-296`
- Modify: `uwork-client/frontend/src/renderer/src/pages/chat.css:1386-1395`
- Test: `uwork-client/frontend/src/renderer/src/pages/chat/__tests__/streamFollow.test.tsx`（新建）
- Test: `uwork-client/frontend/src/renderer/src/pages/chat/__tests__/ChatView.test.tsx`

**Interfaces:**
- Produces: `useStreamFollow(ref, active, growthKey): void`；`StepDetail({ texts, streaming })` 供步骤行与回执复用。
- Consumes: 任务 2 的统一行渲染。

- [ ] **Step 1: 写失败测试（贴底跟随）**

新建 `streamFollow.test.tsx`：

```tsx
import { fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { describe, expect, it } from "vitest";
import { useStreamFollow } from "../blocks/ProcessBlocks";

function Harness({ text, active }: { text: string; active: boolean }) {
  const ref = useRef<HTMLPreElement | null>(null);
  useStreamFollow(ref, active, text);
  return <pre ref={ref} data-testid="stream">{text}</pre>;
}

describe("useStreamFollow", () => {
  it("流式增长贴底跟随；用户上翻后停止跟随", () => {
    const { rerender } = render(<Harness text="a" active />);
    const node = screen.getByTestId("stream");
    Object.defineProperty(node, "scrollHeight", { configurable: true, get: () => 100 });
    Object.defineProperty(node, "clientHeight", { configurable: true, get: () => 50 });
    rerender(<Harness text="ab" active />);
    expect(node.scrollTop).toBe(100);
    node.scrollTop = 10;
    fireEvent.scroll(node);
    rerender(<Harness text="abc" active />);
    expect(node.scrollTop).toBe(10);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd uwork-client/frontend && pnpm test -- streamFollow.test.tsx`
Expected: FAIL，`useStreamFollow` 未导出。

- [ ] **Step 3: 实现跟随钩子与详情组件**

在 `ProcessBlocks.tsx` 增加（导入 `useEffect` 与 `useLayoutEffect`）：

```tsx
/** 流式详情贴底跟随：内容增长时，用户未上翻（距底不超过 24px）则滚到底。 */
export function useStreamFollow(
  ref: React.RefObject<HTMLElement | null>, active: boolean, growthKey: string,
): void {
  const pinnedRef = useRef(true);
  useEffect(() => {
    const node = ref.current;
    if (node === null) return undefined;
    const onScroll = (): void => {
      pinnedRef.current = node.scrollHeight - node.scrollTop - node.clientHeight <= 24;
    };
    node.addEventListener("scroll", onScroll, { passive: true });
    return () => node.removeEventListener("scroll", onScroll);
  }, [ref]);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!active || node === null || !pinnedRef.current) return;
    node.scrollTop = node.scrollHeight;
  }, [active, growthKey, ref]);
}

function StepDetail({ texts, streaming }: { texts: string[]; streaming: boolean }) {
  const lastRef = useRef<HTMLPreElement | null>(null);
  useStreamFollow(lastRef, streaming, texts[texts.length - 1] ?? "");
  return (
    <div className="uw-step-detail">
      {texts.map((text, index) => (
        <pre key={index} ref={index === texts.length - 1 ? lastRef : undefined}
          className="uw-step-code uw-tool-result-scroll">{text}</pre>
      ))}
    </div>
  );
}
```

`renderRows` 的详情渲染替换为：

```tsx
const streaming = !stepSettled(step) && !settled && !waiting;
// ...
{expanded && detail.detail.length > 0 && (
  <StepDetail texts={detail.detail} streaming={streaming} />
)}
```

- [ ] **Step 4: 调整限高与行头常驻样式**

`chat.css` 的 `.uw-step-rows` 规则之后新增：

```css
/* 单行组不整体限高：详情块自己限高内滚，行头不随内滚消失 */
.uw-step-group.is-single .uw-step-rows {
  max-height: none;
  overflow: visible;
}
/* 多行组行区限高内滚时，展开行头贴顶常驻 */
.uw-step-item[data-expanded] .uw-step-row {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--uw-bg-container);
}
```

`renderRows` 的步骤容器加 `data-expanded={expanded || undefined}`。

- [ ] **Step 5: 运行跟随测试确认通过**

Run: `cd uwork-client/frontend && pnpm test -- streamFollow.test.tsx`
Expected: PASS。

- [ ] **Step 6: 写样式契约测试**

在 `ChatView.test.tsx` 新增：

```ts
describe("执行链样式契约", () => {
  const chatCss = () => readFileSync(`${process.cwd()}/src/renderer/src/pages/chat.css`, "utf8");

  it("单行组不整体限高；展开行头 sticky 常驻", () => {
    const css = chatCss();
    expect(css).toMatch(/\.uw-step-group\.is-single \.uw-step-rows\s*\{[^}]*max-height:\s*none/s);
    expect(css).toMatch(/\.uw-step-item\[data-expanded\] \.uw-step-row\s*\{[^}]*position:\s*sticky/s);
  });
});
```

- [ ] **Step 7: 运行样式契约与回归测试**

Run: `cd uwork-client/frontend && pnpm test -- ChatView.test.tsx processTerminal.test.tsx`
Expected: PASS。

- [ ] **Step 8: 提交**

```bash
git add uwork-client/frontend/src/renderer/src/pages/chat/blocks/ProcessBlocks.tsx uwork-client/frontend/src/renderer/src/pages/chat.css uwork-client/frontend/src/renderer/src/pages/chat/__tests__/streamFollow.test.tsx uwork-client/frontend/src/renderer/src/pages/chat/__tests__/ChatView.test.tsx
git commit -m "fix(chat): 流式详情贴底跟随，展开行头常驻"
```

---

## 任务 5：失败组头错误色

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/pages/chat/blocks/ProcessBlocks.tsx:308-319`
- Modify: `uwork-client/frontend/src/renderer/src/pages/chat.css:1351-1367`
- Test: `uwork-client/frontend/src/renderer/src/pages/chat/__tests__/processTerminal.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/pages/chat/__tests__/ChatView.test.tsx`

**Interfaces:**
- Produces: 组头按钮携带 `data-status={status}`；CSS 对「已失败」状态词使用 `--uw-status-error-text`。

- [ ] **Step 1: 写失败测试**

在 `processTerminal.test.tsx` 新增：

```ts
it("失败组头带 data-status，供错误色样式命中", () => {
  render(<ProcessGroup
    round={roundOf([tool("success"), tool("error", { result_text: "失败输出" })])}
    status="已失败" open onToggle={() => {}} settled failed />);
  expect(screen.getByRole("button", { name: /已失败/ }).getAttribute("data-status")).toBe("已失败");
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd uwork-client/frontend && pnpm test -- processTerminal.test.tsx`
Expected: FAIL，按钮无 `data-status`。

- [ ] **Step 3: 实现状态标记与样式**

`ProcessGroup` 的组头按钮加 `data-status={status}`：

```tsx
<button type="button" className="uw-step-group-head" aria-expanded={open}
  data-status={status} onClick={onToggle}>
```

`chat.css` 在 `.uw-step-group-head:hover` 之后新增：

```css
/* 失败组头状态词用错误色，折叠态也能一眼看到失败 */
.uw-step-group-head[data-status="已失败"] .uw-step-group-title {
  color: var(--uw-status-error-text);
}
```

- [ ] **Step 4: 写样式契约测试**

在 `ChatView.test.tsx` 的「执行链样式契约」内新增：

```ts
it("失败组头状态词使用错误色 token", () => {
  const css = chatCss();
  expect(css).toMatch(/\.uw-step-group-head\[data-status="已失败"\] \.uw-step-group-title\s*\{[^}]*color:\s*var\(--uw-status-error-text\)/s);
});
```

- [ ] **Step 5: 运行测试确认通过**

Run: `cd uwork-client/frontend && pnpm test -- processTerminal.test.tsx ChatView.test.tsx`
Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add uwork-client/frontend/src/renderer/src/pages/chat/blocks/ProcessBlocks.tsx uwork-client/frontend/src/renderer/src/pages/chat.css uwork-client/frontend/src/renderer/src/pages/chat/__tests__/processTerminal.test.tsx uwork-client/frontend/src/renderer/src/pages/chat/__tests__/ChatView.test.tsx
git commit -m "fix(chat): 失败组头状态词使用错误色"
```

---

## 任务 6：已决回执可展开与仅回执消息可达

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/pages/chat/blocks/ProcessBlocks.tsx:164-179`
- Modify: `uwork-client/frontend/src/renderer/src/pages/chat/blocks/Blocks.tsx:297-359`
- Modify: `uwork-client/frontend/src/renderer/src/pages/chat.css:1399-1408`
- Test: `uwork-client/frontend/src/renderer/src/pages/chat/__tests__/ChatView.test.tsx`

**Interfaces:**
- Produces: `HitlReceipt` 变为可点击行（`aria-expanded`），展开后用 `StepDetail` 渲染 `row.detail`；`AssistantMessageView` 的 `hasProcess` 计入 `hitl` 段。
- Consumes: 任务 4 的 `StepDetail`。

- [ ] **Step 1: 写失败测试（回执可展开）**

在 `ChatView.test.tsx` 的执行链 describe 内新增：

```ts
it("已决回执可展开详情；仅含回执的消息终态可展开", () => {
  render(<MemoryRouter><ChatView messages={[{
    id: "a-1", status: "success", message: assistant([
      { type: "ask", id: "k1", tool_call_id: "t1", state: "answered",
        questions: [{ question: "选哪个？", header: "素材来源", context: null, options: [], multi_select: false }] },
      { type: "text", id: "b1", markdown: "已办妥", stream_state: "done" },
    ]),
  }]} /></MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name: /已完成/ }));
  fireEvent.click(screen.getByRole("button", { name: /问答/ }));
  expect(document.querySelector(".uw-step-code")?.textContent).toBe("素材来源");
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd uwork-client/frontend && pnpm test -- ChatView.test.tsx`
Expected: FAIL，回执当前不可点击，且仅回执消息没有展开入口。

- [ ] **Step 3: 实现可展开回执**

`ProcessBlocks.tsx` 的 `HitlReceipt` 改为：

```tsx
/** 已决 HITL 回执（一等行）：链内原位可展开详情，不归组。 */
export function HitlReceipt({ kind, block }: { kind: "ask" | "permission"; block: RowBlock }) {
  const [open, setOpen] = useState(false);
  const row = rowOf({ kind, block }, true);
  return (
    <div className="uw-step-item" data-kind={kind} data-expanded={open || undefined}>
      <button type="button" className="uw-step-row" aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}>
        <span className={`uw-step-icon is-${row.tone}`}>{row.icon}</span>
        <span className="uw-step-label">{row.label}</span>
        {row.summary !== "" && (
          <>
            <span className="uw-step-sep" aria-hidden="true">·</span>
            <span className="uw-step-summary">{row.summary}</span>
          </>
        )}
      </button>
      {open && row.detail.length > 0 && <StepDetail texts={row.detail} streaming={false} />}
    </div>
  );
}
```

- [ ] **Step 4: 仅回执消息可展开**

`Blocks.tsx` 的 `AssistantMessageView` 中：

```ts
const hasProcess = segments.some((segment) => segment.kind === "group" || segment.kind === "hitl");
```

把 `hasProcess={lastGroupIndex >= 0}` 改为 `hasProcess={hasProcess}`；链级分割线条件 `lastGroupIndex >= 0` 改为 `hasProcess`。`lastGroupIndex` 仍用于叙事显隐与末组判定，保留。

- [ ] **Step 5: 删除回执专用样式**

删除 `chat.css` 中 `.uw-step-hitl` 规则（回执行复用 `.uw-step-row`）。

- [ ] **Step 6: 运行测试确认通过**

Run: `cd uwork-client/frontend && pnpm test -- ChatView.test.tsx`
Expected: PASS。

- [ ] **Step 7: 提交**

```bash
git add uwork-client/frontend/src/renderer/src/pages/chat/blocks/ProcessBlocks.tsx uwork-client/frontend/src/renderer/src/pages/chat/blocks/Blocks.tsx uwork-client/frontend/src/renderer/src/pages/chat.css uwork-client/frontend/src/renderer/src/pages/chat/__tests__/ChatView.test.tsx
git commit -m "feat(chat): 已决回执可展开详情，仅回执消息可展开"
```

---

## 任务 7：授权卡去定时

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/pages/chat/PermissionCard.tsx:1-10`、`:17`、`:56`、`:80-84`
- Modify: `uwork-client/frontend/src/renderer/src/pages/chat/Chat.tsx:11`、`:490-526`
- Modify: `uwork-client/frontend/src/renderer/src/pages/chat/useRoundPolling.ts:6`、`:53`
- Modify: `uwork-client/frontend/src/renderer/src/pages/chat/model.ts:83`
- Modify: `uwork-client/frontend/src/renderer/src/pages/chat/UWorkChatProvider.ts:80`
- Modify: `uwork-client/frontend/src/renderer/src/pages/chat/blocks/stepRows.tsx:34`
- Modify: `uwork-client/frontend/src/main/chat-event-projection.ts:372`
- Modify: `uwork-client/frontend/src/main/chat-snapshot.ts:156`
- Modify: `uwork-client/frontend/src/main/chat-monitor-projection.ts:127`
- Modify: `uwork-client/frontend/src/renderer/src/pages/chat.css:484-498`
- Test: `uwork-client/frontend/src/renderer/src/pages/chat/__tests__/permission.test.tsx:99-108`
- Test: `uwork-client/frontend/src/renderer/src/pages/chat/__tests__/useRoundPolling.test.ts:99-110`
- Test: 其余带 `expires_at` 的夹具（rounds、fromHistory、provider、ChatView、askuser、chat-event-projection）

**Interfaces:**
- Removes: 渲染层权限块、轮读摘要与投影白名单中的 `expires_at`；权限卡不再显示到期时间。
- Keeps: 轮询本身（净执行时长、结束时间仍依赖轮读）。

- [ ] **Step 1: 写失败测试（不再显示到期）**

把 `permission.test.tsx` 中「仅权威 expires_at 存在时显示到期」用例替换为：

```ts
it("头部不显示到期时间；打断入口保留", () => {
  const onInterrupt = vi.fn();
  render(<PermissionCard blocks={[block({ expires_at: "2026-11-30T10:00:00Z" })]}
    onSubmit={vi.fn()} onInterrupt={onInterrupt} />);
  expect(screen.queryByText(/到期/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "打断当前轮" }));
  expect(onInterrupt).toHaveBeenCalledTimes(1);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd uwork-client/frontend && pnpm test -- permission.test.tsx`
Expected: FAIL，头部仍渲染「到期」。

- [ ] **Step 3: 删除到期展示与回填**

1. `PermissionCard.tsx`：删除 `parseTimestamp` 导入、`expiresAt` 常量与「到期」`Typography.Text`；头注释改为「面板头部保留「打断」入口」。
2. `chat.css`：删除 `.uw-permission-group-head .uw-permission-expire` 与 `.uw-permission-expire` 两条规则；`.uw-permission-interrupt` 增加 `margin-left: auto;`。
3. `Chat.tsx`：删除 `applyRoundSummary` 中 `summary.expires_at` 回填权限块的整段；第 11 行与轮询注释改为「轮读仅用于净执行时长与结束时间回填」。
4. `useRoundPolling.ts`：删除 `normalizeRoundSummary` 的 `expires_at` 字段与头注释中的到期描述。
5. `model.ts`：删除 `RoundSummary.expires_at`。
6. `chat-monitor-projection.ts`：从白名单数组删除 `"expires_at"`。
7. `UWorkChatProvider.ts` 的 `PermissionBlock`、`stepRows.tsx` 的 `RowBlock`、`chat-event-projection.ts` 的权限请求字面量、`chat-snapshot.ts` 的权限块字面量：删除 `expires_at`。
8. 更新测试夹具：`rounds.test.ts`、`fromHistory.test.ts`、`provider.test.ts`、`ChatView.test.tsx`、`askuser.test.tsx`、`chat-event-projection.test.ts` 中的 `expires_at: null` 一并删除；`useRoundPolling.test.ts` 的 `cloudBody` 去掉 `expires_at`，用例名改为「可见轮轮询并把权威 summary 上抛」，断言去掉 `expires_at`。

- [ ] **Step 4: 运行相关测试确认通过**

Run: `cd uwork-client/frontend && pnpm test -- permission.test.tsx useRoundPolling.test.ts rounds.test.ts fromHistory.test.ts provider.test.ts ChatView.test.tsx askuser.test.tsx chat-event-projection.test.ts`
Expected: PASS。

- [ ] **Step 5: 类型检查**

Run: `make client-check`
Expected: 通过（删除字段后无残留引用）。

- [ ] **Step 6: 提交**

```bash
git add uwork-client/frontend/src/renderer/src/pages/chat/PermissionCard.tsx uwork-client/frontend/src/renderer/src/pages/chat/Chat.tsx uwork-client/frontend/src/renderer/src/pages/chat/useRoundPolling.ts uwork-client/frontend/src/renderer/src/pages/chat/model.ts uwork-client/frontend/src/renderer/src/pages/chat/UWorkChatProvider.ts uwork-client/frontend/src/renderer/src/pages/chat/blocks/stepRows.tsx uwork-client/frontend/src/main/chat-event-projection.ts uwork-client/frontend/src/main/chat-snapshot.ts uwork-client/frontend/src/main/chat-monitor-projection.ts uwork-client/frontend/src/renderer/src/pages/chat.css uwork-client/frontend/src/renderer/src/pages/chat/__tests__ uwork-client/frontend/src/main/__tests__/chat-event-projection.test.ts
git commit -m "refactor(chat): 授权卡移除到期时间与权限到期回填"
```

---

## 任务 8：全量门禁与真机走查

**Files:**
- 无代码改动；过程截图放 `tmp/`。

- [ ] **Step 1: 客户端全量测试**

Run: `cd uwork-client/frontend && pnpm test`
Expected: 全部通过。

- [ ] **Step 2: 类型与护栏**

Run: `make client-check && make guardrails`
Expected: 两项通过。

- [ ] **Step 3: 真机走查（开发态，明暗主题各一遍）**

逐项确认并截图存 `tmp/`：

1. 流式思考：行头转圈，正文在灰块内逐字增长并贴底；流结束后收起，点击行头可回看全文。
2. 流式工具：执行中详情自动展开，输出逐帧增长；结束后收起，点击可回看全文。
3. 被拒工具：组头显示「已失败 · 已执行 N · 失败 M」且状态词为错误色；展开可见被拒行。
4. 中断轮：末组显示「已中断」，不出现「已失败」。
5. 已决回执：问答与权限确认行可点击展开详情；仅含回执的消息在终态可展开。
6. 授权卡：无到期时间；「打断」入口靠右；逐卡提交、拒绝、总是允许不受影响。
7. 回归：用户消息、系统消息、正文复制、结束时间、链级头折叠展开。

- [ ] **Step 4: 清理过程产物**

删除 `tmp/` 下本次走查截图与日志，不入库。

---

## 不改动项

- 消息外活动指示保留（真实事件驱动）；行内转圈与 footer 指示并存是工具行既有口径，思考行统一后不再单独处理。
- 组头箭头位置不变；步骤行（工具与思考）不加入箭头，保持与工具行一致。
- 失败的历史组不自动展开（历史组策略不变），由错误色状态词与「失败 M」计数提示，用户点击查看失败行。
- 链级头终态折叠、忙态链体恒展开、用户显式开合优先等既有状态机不变。
- 内核事件、云端接口与权限判定逻辑不变；仅删除渲染层的到期展示与回填。

## 计划自检

- 规格覆盖：思考同款与流式（任务 2、3、4）、失败/中断口径（任务 1、5）、回执可达（任务 6）、授权卡去定时（任务 7）、文档回写（任务 0）、门禁与走查（任务 8）。
- 类型一致：`StepDetail` 在任务 4 定型为 `{ texts, streaming }`，任务 6 复用同一签名；`stepOfRow` 在任务 2 定义，任务 4 的 `currentKey`/`focusKey` 与渲染共用。
- 无占位：每个代码步骤均给出具体改动与测试命令。
