// 当前任务监控面板定向例（US-CLI-71/60）：能力行无状态标注、无覆盖计数提示、会话整体聚合。
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TaskMonitorPanel, aggregateMonitors } from "../../pages/chat/TaskMonitorPanel";
import type { MonitorRound } from "../../../../shared/chat-capabilities";

const round = (overrides: Partial<MonitorRound["monitor"]> = {}): MonitorRound => ({
  session_id: "s-1", reply_id: "r-1", local_version: 3, run_state: "terminal",
  worked_ms: 0, segment_started_at: null, terminal_at: null, stop_reason: null,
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
  it("能力行只呈现能力本身，不标注装配/调用状态", () => {
    render(<TaskMonitorPanel rounds={[round()]}
      loading={false} error={false} onRetry={() => {}} onOpen={() => {}} />);
    expect(screen.getByText("示例技能")).toBeInTheDocument();
    expect(screen.queryByText(/已选择|已装配|已加载|已调用|未调用|装配失败|连接器降级/)).toBeNull();
  });

  it("工具未提供资料记录时不显示覆盖计数提示", () => {
    render(<TaskMonitorPanel
      rounds={[round({
        coverage: [{ tool_call_id: "c1", name: "Bash", reason: "未提供可核验的资料记录" }],
      })]}
      loading={false} error={false} onRetry={() => {}} onOpen={() => {}} />);
    expect(screen.queryByText(/未提供可核验的资料记录/)).toBeNull();
  });
});

describe("会话整体聚合（§8.16.4）", () => {
  const output = {
    resource_id: "res-out", role: "output" as const, origin: "tool_output" as const,
    entry_kind: "file" as const, title: "报告.docx",
    evidence: [{ reply_id: "r-1", fact: "written", state: "ok" }],
  };

  it("能力引用与产物按稳定 ID 去重聚合", () => {
    const second: MonitorRound = { ...round({ resources: [output] }), reply_id: "r-2" };
    const aggregated = aggregateMonitors([round({ resources: [output] }), second]);
    expect(aggregated.references).toHaveLength(1);
    expect(aggregated.resources).toHaveLength(1);
    expect(aggregated.missingRounds).toBe(0);
    expect(aggregated.hasData).toBe(true);
  });

  it("恒为会话整体（无轮次选择），不展示调用时间线", () => {
    render(<TaskMonitorPanel rounds={[round({ resources: [output] })]}
      loading={false} error={false} onRetry={() => {}} onOpen={() => {}} />);
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByText("全部轮次")).toBeNull();
    expect(screen.getByRole("button", { name: "报告.docx" })).toBeInTheDocument();
    expect(screen.queryByText("调用时间线")).toBeNull();
  });

  it("产物文件用紧凑资源行呈现，点击回传该资源", () => {
    const onOpen = vi.fn();
    const resource = { ...output, attachment_id: "att-out" };
    render(<TaskMonitorPanel rounds={[round({ resources: [resource] })]}
      loading={false} error={false} onRetry={() => {}} onOpen={onOpen} />);
    fireEvent.click(screen.getByRole("button", { name: "报告.docx" }));
    expect(onOpen).toHaveBeenCalledWith(resource);
    expect(document.querySelector(".ant-file-card")).toBeNull();
  });
});