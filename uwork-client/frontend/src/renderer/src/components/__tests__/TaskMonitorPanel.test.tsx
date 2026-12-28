// 当前任务监控面板定向例（US-CLI-71/60）：能力行无状态标注、无覆盖计数提示、会话整体聚合。
import { readFileSync } from "node:fs";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TaskMonitorPanel, aggregateMonitors } from "../../pages/chat/TaskMonitorPanel";
import type { MonitorRound } from "../../../../shared/chat-capabilities";
import type { ChecklistItem } from "../../../../shared/chat-checklist";
import { beginSubAgentSession, resetSubAgents, setSubAgentTeam } from "../../pages/chat/subAgentStore";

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

describe("任务监控新增执行清单与子 Agent 两区（D3）", () => {
  afterEach(() => { resetSubAgents(); });

  const checklist: ChecklistItem[] = [
    { id: "c1", subject: "检索会议纪要", state: "completed", blocks: ["c2"], blocked_by: [] },
    { id: "c2", subject: "很长的任务标题".repeat(12), state: "in_progress", blocks: [], blocked_by: ["c1"] },
    { id: "c3", subject: "汇总报告", state: "pending", blocks: [], blocked_by: ["c2"] },
  ];

  it("执行清单区列全部任务：同源图标映射、状态：标题可访问名、title 全文、无多余状态文案", () => {
    render(<TaskMonitorPanel rounds={[]} checklist={checklist}
      loading={false} error={false} onRetry={() => {}} onOpen={() => {}} />);
    expect(screen.queryByText("暂无当前任务记录")).toBeNull();
    const zone = screen.getByRole("region", { name: "执行清单" });
    const rows = within(zone).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveAttribute("aria-label", "已完成：检索会议纪要");
    expect(rows[1]).toHaveAttribute("aria-label", `进行中：${checklist[1]!.subject}`);
    expect(rows[2]).toHaveAttribute("aria-label", "待开始：汇总报告");
    expect(rows[0]?.querySelector('[aria-label="check-circle"]')).not.toBeNull();
    expect(rows[1]?.querySelector('[aria-label="loading"]')).not.toBeNull();
    expect(rows[2]?.querySelector('[aria-label="clock-circle"]')).not.toBeNull();
    expect(rows[0]?.querySelector(".uw-monitor-checklist-icon")).toHaveAttribute("aria-hidden", "true");
    const subject = within(zone).getByText(checklist[1]!.subject);
    expect(subject).toHaveAttribute("title", checklist[1]!.subject);
    // 不重复打印状态文案/徽标（仅 title/aria-label 可访问）
    expect(within(zone).queryByText("已完成")).toBeNull();
    expect(within(zone).queryByText("进行中")).toBeNull();
    expect(within(zone).queryByText("待开始")).toBeNull();
    // 产物/能力/来源三区无监控数据时不出区
    expect(screen.queryByRole("region", { name: "产物" })).toBeNull();
    // 两行省略 CSS 契约 + 语义色同源
    const css = readFileSync(`${process.cwd()}/src/renderer/src/pages/chat.css`, "utf8");
    expect(css).toMatch(/\.uw-monitor-checklist-subject\s*\{[^}]*-webkit-line-clamp:\s*2/s);
    expect(css).toMatch(/\.uw-monitor-checklist-item\[data-state="completed"\]\s+\.uw-monitor-checklist-icon\s*\{[^}]*var\(--uw-status-success-icon\)/s);
    expect(css).toMatch(/\.uw-monitor-checklist-item\[data-state="in_progress"\]\s+\.uw-monitor-checklist-icon\s*\{[^}]*var\(--uw-status-info-icon\)/s);
  });

  it("子 Agent 区列团队全部成员；同名成员按 session_id 各成一行；无数据不出区", () => {
    beginSubAgentSession("s-leader");
    setSubAgentTeam({
      id: "team-1",
      leader: { agent_id: "a-leader", session_id: "s-leader", name: "工作台" },
      members: [
        { agent_id: "a-1", session_id: "s-created", name: "检索员", status: "running", role: "created" },
        { agent_id: "a-2", session_id: "s-invited", name: "检索员", status: "idle", role: "invited" },
      ],
    });
    render(<TaskMonitorPanel rounds={[]} checklist={[]}
      loading={false} error={false} onRetry={() => {}} onOpen={() => {}} />);
    expect(screen.queryByText("暂无当前任务记录")).toBeNull();
    const zone = screen.getByRole("region", { name: "子 Agent" });
    const rows = within(zone).getAllByRole("button");
    expect(rows).toHaveLength(2); // 同名两个成员各有独立行（session_id 去重，不合并）
    expect(rows.every((row) => row.textContent?.includes("检索员"))).toBe(true);
    expect(rows.some((row) => row.textContent?.includes("运行中"))).toBe(true);
    expect(rows.some((row) => row.textContent?.includes("空闲"))).toBe(true);
    expect(rows[0]?.querySelector(".uw-subagent-status-dot")).not.toBeNull();
  });

  it("成员官方终态为失败时子 Agent 区显示已失败而非空闲", () => {
    beginSubAgentSession("s-leader");
    setSubAgentTeam({
      id: "team-1",
      leader: { agent_id: "a-leader", session_id: "s-leader", name: "工作台" },
      members: [{
        agent_id: "a-1", session_id: "s-created", name: "检索员", status: "idle",
        last_reply_finished_reason: "error", role: "created",
      }],
    });
    render(<TaskMonitorPanel rounds={[]} checklist={[]}
      loading={false} error={false} onRetry={() => {}} onOpen={() => {}} />);
    const zone = screen.getByRole("region", { name: "子 Agent" });
    expect(within(zone).getByRole("button")).toHaveTextContent("已失败");
    expect(within(zone).queryByText("空闲")).toBeNull();
  });

  it("无清单且无团队时保留空态；有清单或团队时不显示空态", () => {
    const { rerender } = render(<TaskMonitorPanel rounds={[]} loading={false} error={false}
      onRetry={() => {}} onOpen={() => {}} />);
    expect(screen.getByText("暂无当前任务记录")).toBeInTheDocument();
    rerender(<TaskMonitorPanel rounds={[]} checklist={checklist.slice(0, 1)} loading={false} error={false}
      onRetry={() => {}} onOpen={() => {}} />);
    expect(screen.queryByText("暂无当前任务记录")).toBeNull();
    expect(screen.getByRole("region", { name: "执行清单" })).toBeInTheDocument();
  });
});

describe("任务监控产物卡 · 工作空间草稿导入入口", () => {
  const draftDir = {
    resource_id: "output_draft",
    role: "output" as const,
    origin: "tool_output" as const,
    entry_kind: "directory" as const,
    title: "legal-assistant",
    attachment_id: "att-draft",
    evidence: [{ reply_id: "r-1", fact: "write", state: "ok" }],
  };

  it("输出目录产物卡显示「导入此草稿」并回传该资源", () => {
    const onImportDraft = vi.fn();
    render(<TaskMonitorPanel rounds={[round({ resources: [draftDir] })]}
      loading={false} error={false} onRetry={() => {}} onOpen={() => {}}
      onImportDraft={onImportDraft} />);
    const button = screen.getByRole("button", { name: "导入此草稿" });
    fireEvent.click(button);
    expect(onImportDraft).toHaveBeenCalledWith(draftDir);
  });

  it("输出文件产物卡与未提供导入回调时不显示该按钮", () => {
    const output = {
      resource_id: "res-out", role: "output" as const, origin: "tool_output" as const,
      entry_kind: "file" as const, title: "报告.docx", attachment_id: "att-file",
      evidence: [{ reply_id: "r-1", fact: "written", state: "ok" }],
    };
    const onImportDraft = vi.fn();
    render(<TaskMonitorPanel rounds={[round({ resources: [output] })]}
      loading={false} error={false} onRetry={() => {}} onOpen={() => {}}
      onImportDraft={onImportDraft} />);
    expect(screen.queryByRole("button", { name: "导入此草稿" })).toBeNull();

    render(<TaskMonitorPanel rounds={[round({ resources: [draftDir] })]}
      loading={false} error={false} onRetry={() => {}} onOpen={() => {}} />);
    expect(screen.queryByRole("button", { name: "导入此草稿" })).toBeNull();
  });
});
