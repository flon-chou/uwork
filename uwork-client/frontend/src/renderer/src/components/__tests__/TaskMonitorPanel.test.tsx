// 当前任务监控面板定向例（US-CLI-71/60）：终态未调用派生、覆盖不足提示。
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TaskMonitorPanel, aggregateMonitors } from "../../pages/chat/TaskMonitorPanel";
import type { CapabilityCall, MonitorRound } from "../../../../shared/chat-capabilities";

const round = (overrides: Partial<MonitorRound["monitor"]> = {}): MonitorRound => ({
  session_id: "s-1", reply_id: "r-1", local_version: 3, run_state: "terminal",
  monitor: {
    schema_version: 1,
    capability_references: [{
      capability_id: "aaaaaaaaaaaa", kind: "skill", display_name: "示例技能",
      summary: "", icon_key: "", version: "1.0.0", origin: "marketplace", selectable: true,
    }],
    capabilities: [{
      capability_id: "aaaaaaaaaaaa", kind: "skill", display_name: "示例技能",
      summary: "", icon_key: "", version: "1.0.0", origin: "marketplace", selectable: true,
      assembly: "loaded", tools: ["Skill:cap_aaaaaaaaaaaa"], calls: [],
    }],
    resources: [], coverage: [],
    ...overrides,
  },
});

describe("TaskMonitorPanel", () => {
  it("终态已装配未调用：派生「未调用」，不冒充已使用", () => {
    render(<TaskMonitorPanel rounds={[round()]} selectedReplyId="r-1" onSelect={() => {}}
      loading={false} error={false} onRetry={() => {}} onOpen={() => {}} />);
    expect(screen.getByText(/未调用/)).toBeInTheDocument();
    expect(screen.queryByText("·已调用")).toBeNull();
  });

  it("覆盖不足显式提示", () => {
    render(<TaskMonitorPanel
      rounds={[round({
        coverage: [{ tool_call_id: "c1", name: "Bash", reason: "未提供可核验的资料记录" }],
      })]}
      selectedReplyId="r-1" onSelect={() => {}}
      loading={false} error={false} onRetry={() => {}} onOpen={vi.fn()} />);
    expect(screen.getByText(/未提供可核验的资料记录/)).toBeInTheDocument();
  });
});

describe("会话整体聚合（§8.16.4）", () => {
  const call = (toolCallId: string, state: CapabilityCall["state"]): CapabilityCall => ({
    tool_call_id: toolCallId, name: "Skill:cap_aaaaaaaaaaaa", state, executed: true,
  });
  const first = round({
    capabilities: [{
      ...round().monitor!.capabilities[0], calls: [call("c1", "succeeded")],
    }],
    resources: [{
      resource_id: "res-out", role: "output", origin: "tool_output", entry_kind: "file",
      title: "报告.docx", evidence: [{ reply_id: "r-1", fact: "written", state: "ok" }],
    }],
  });
  const second: MonitorRound = {
    ...round({
      capabilities: [{
        ...round().monitor!.capabilities[0], calls: [call("c2", "failed")],
      }],
    }),
    reply_id: "r-2",
  };

  it("能力/产物按稳定 ID 去重聚合，调用时间线合并全部轮", () => {
    const aggregated = aggregateMonitors([first, second]);
    expect(aggregated.monitor?.capability_references).toHaveLength(1);
    expect(aggregated.monitor?.capabilities[0].calls).toHaveLength(2);
    expect(aggregated.monitor?.resources).toHaveLength(1);
    expect(aggregated.calls.map((item) => item.round)).toEqual([1, 2]);
    expect(aggregated.missingRounds).toBe(0);
  });

  it("默认显示会话整体（全部轮次），产物并集可见", () => {
    render(<TaskMonitorPanel rounds={[first, second]} selectedReplyId={null}
      onSelect={() => {}} loading={false} error={false} onRetry={() => {}} onOpen={() => {}} />);
    expect(screen.getByText("全部轮次")).toBeInTheDocument();
    expect(screen.getByText("报告")).toBeInTheDocument();  // FileCard 名称按扩展名拆分渲染
    expect(screen.getByText("调用时间线")).toBeInTheDocument();
  });
});
