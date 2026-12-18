import { describe, expect, it } from "vitest";
import {
  CHECKLIST_TOOL_NAMES,
  checklistSummaryOf,
  isChecklistToolName,
  safeChecklistItems,
} from "../../../../../shared/chat-checklist";

describe("执行清单数据与统计", () => {
  it("统计已完成数与当前项：in_progress 优先于 pending", () => {
    expect(checklistSummaryOf([
      { id: "t1", subject: "整理附件", state: "completed", blocks: [], blocked_by: [] },
      { id: "t2", subject: "生成目录", state: "pending", blocks: [], blocked_by: [] },
      { id: "t3", subject: "核对引用", state: "in_progress", blocks: [], blocked_by: ["t2"] },
    ])).toEqual({ done: 1, total: 3, current: "核对引用" });
  });

  it("无 in_progress 取首个 pending；全完成与空清单无当前项", () => {
    expect(checklistSummaryOf([
      { id: "t1", subject: "整理附件", state: "completed", blocks: [], blocked_by: [] },
      { id: "t2", subject: "生成目录", state: "pending", blocks: [], blocked_by: [] },
    ])).toEqual({ done: 1, total: 2, current: "生成目录" });
    expect(checklistSummaryOf([
      { id: "t1", subject: "整理附件", state: "completed", blocks: [], blocked_by: [] },
    ])).toEqual({ done: 1, total: 1, current: null });
    expect(checklistSummaryOf([])).toEqual({ done: 0, total: 0, current: null });
  });

  it("规划工具名按精确名称归入隐藏集合，不做子串匹配", () => {
    expect([...CHECKLIST_TOOL_NAMES].sort()).toEqual([
      "TaskCreate", "TaskGet", "TaskList", "TaskUpdate",
    ]);
    expect(isChecklistToolName("TaskCreate")).toBe(true);
    expect(isChecklistToolName("TaskUpdate")).toBe(true);
    expect(isChecklistToolName("Read")).toBe(false);
    expect(isChecklistToolName("读取文件 · TaskCreate")).toBe(false);
    expect(isChecklistToolName("taskupdate")).toBe(false);
  });

  it("清单安全投影：非数组 null、合法空数组 []、保真字符串且不做对象强转", () => {
    expect(safeChecklistItems(null)).toBeNull();
    expect(safeChecklistItems({ tasks: [] })).toBeNull();
    expect(safeChecklistItems("none")).toBeNull();
    expect(safeChecklistItems([])).toEqual([]);
    expect(safeChecklistItems([
      {
        id: "t1", subject: "整理", state: "pending",
        blocks: ["t2", 3], blocked_by: ["t0", { x: 1 }], description: "drop",
      },
      { id: "", subject: "非法", state: "pending" },
      { id: { bad: true }, subject: "对象", state: "pending" },
      { id: "t2", subject: 42, state: "pending" },
      { id: "t3", subject: "状态对象", state: { bad: 1 } },
      null,
    ])).toEqual([
      { id: "t1", subject: "整理", state: "pending", blocks: ["t2"], blocked_by: ["t0"] },
    ]);
  });
});
