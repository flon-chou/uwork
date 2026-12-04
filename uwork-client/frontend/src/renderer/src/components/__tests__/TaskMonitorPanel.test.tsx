// 当前任务监控面板定向例（US-CLI-71/60）：终态未调用派生、无最终正文空态、覆盖不足提示。
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TaskMonitorPanel } from "../../pages/chat/TaskMonitorPanel";
import type { MonitorRound } from "../../../../shared/chat-capabilities";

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
    tasks: [], calls: [], resources: [], summary: null, coverage: [],
    ...overrides,
  },
});

describe("TaskMonitorPanel", () => {
  it("终态已装配未调用：派生「本轮未调用」，不冒充已使用", () => {
    render(<TaskMonitorPanel rounds={[round()]} selectedReplyId="r-1" onSelect={() => {}}
      summaryText={null} loading={false} error={false} onRetry={() => {}} onOpen={() => {}} />);
    expect(screen.getByText(/本轮未调用/)).toBeInTheDocument();
    expect(screen.queryByText("·已调用")).toBeNull();
  });

  it("summary=null：暂无总结，不展示模型总结标签", () => {
    render(<TaskMonitorPanel rounds={[round()]} selectedReplyId="r-1" onSelect={() => {}}
      summaryText={null} loading={false} error={false} onRetry={() => {}} onOpen={() => {}} />);
    expect(screen.getByText("暂无总结")).toBeInTheDocument();
    expect(screen.queryByText("模型总结")).toBeNull();
  });

  it("有最终正文：标模型总结；覆盖不足显式提示", () => {
    render(<TaskMonitorPanel
      rounds={[round({
        summary: { message_id: "a-1", block_ids: ["b-1"], kind: "model_final" },
        coverage: [{ tool_call_id: "c1", name: "Bash", reason: "未提供可核验的资料记录" }],
      })]}
      selectedReplyId="r-1" onSelect={() => {}} summaryText="最终结论"
      loading={false} error={false} onRetry={() => {}} onOpen={vi.fn()} />);
    expect(screen.getByText("模型总结")).toBeInTheDocument();
    expect(screen.getByText("最终结论")).toBeInTheDocument();
    expect(screen.getByText(/未提供可核验的资料记录/)).toBeInTheDocument();
  });
});
