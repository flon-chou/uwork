/** 任务监控面板连接器降级告警（2026-12-25 走查）：仅本轮引入且降级的能力在能力区对应项之后告警，悬停展示原因。 */
import { readFileSync } from "node:fs";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type {
  AssembledCapability, CapabilityReference, MonitorRound, TaskMonitor,
} from "../../../../../shared/chat-capabilities";
import { AttachmentPanelProvider } from "../../../components/attachmentPanelStore";
import { degradedReasonsOf, latestRoundOf, TaskMonitorPanel } from "../TaskMonitorPanel";

const CONNECTOR = "cccccccccccc";

const fetchRef: CapabilityReference = {
  capability_id: CONNECTOR, kind: "connector", display_name: "文档库",
  summary: "", icon_key: "", version: "1.0.0", origin: "marketplace", selectable: true,
};

const degradedCapability: AssembledCapability = {
  ...fetchRef, publisher: "", components: [], assembly: "degraded",
  error_code: "CONNECTOR_DEGRADED", error_detail: "连接超时", tools: [], calls: [],
};

const monitorOf = (overrides: Partial<TaskMonitor> = {}): TaskMonitor => ({
  schema_version: 1, capability_references: [fetchRef], capabilities: [degradedCapability],
  resources: [], coverage: [], ...overrides,
});

const roundOf = (overrides: Partial<MonitorRound> = {}): MonitorRound => ({
  session_id: "s-1", reply_id: "r-1", local_version: 2, started_at: "2026-12-25T08:00:00+00:00",
  run_state: "terminal", finished_reason: "completed", stop_reason: null, worked_ms: 1200,
  segment_started_at: null, terminal_at: "2026-12-25T08:00:01+00:00",
  monitor: monitorOf(), ...overrides,
});

function renderPanel(rounds: MonitorRound[]) {
  return render(
    <AttachmentPanelProvider>
      <TaskMonitorPanel rounds={rounds} loading={false} error={false} onRetry={vi.fn()} onOpen={vi.fn()} />
    </AttachmentPanelProvider>,
  );
}

describe("任务监控面板：连接器降级告警", () => {
  it("只取最新一轮中本轮引入且降级的连接器；未引用不告警；无 monitor 不推断", () => {
    const degraded = roundOf();
    expect([...degradedReasonsOf([degraded])]).toEqual([[CONNECTOR, "连接超时"]]);
    // 新任务未引入连接器：降级条目不得显示
    const unreferenced = roundOf({
      monitor: monitorOf({ capability_references: [], capabilities: [degradedCapability] }),
    });
    expect(degradedReasonsOf([unreferenced]).size).toBe(0);
    const healthy = roundOf({
      reply_id: "r-2", started_at: "2026-12-25T08:05:00+00:00",
      monitor: monitorOf({ capabilities: [] }),
    });
    expect(degradedReasonsOf([degraded, healthy]).size).toBe(0);
    expect(degradedReasonsOf([
      degraded, roundOf({ reply_id: "r-2", started_at: "2026-12-25T08:05:00+00:00", monitor: null }),
    ]).size).toBe(0);
    const fallback = roundOf({
      reply_id: "r-3",
      monitor: monitorOf({ capabilities: [{ ...degradedCapability, error_detail: "" }] }),
    });
    expect(degradedReasonsOf([fallback]).get(CONNECTOR)).toBe("连接器本轮不可用");
  });

  it("按 started_at 判最新一轮（数组乱序也取最新）；无时间回落数组末位", () => {
    const olderDegraded = roundOf({
      reply_id: "r-old", started_at: "2026-12-25T08:00:00+00:00",
    });
    const newerHealthy = roundOf({
      reply_id: "r-new", started_at: "2026-12-25T08:05:00+00:00",
      monitor: monitorOf({ capabilities: [] }),
    });
    expect(latestRoundOf([newerHealthy, olderDegraded])?.reply_id).toBe("r-new");
    expect(degradedReasonsOf([newerHealthy, olderDegraded]).size).toBe(0);

    const newerDegraded = roundOf({
      reply_id: "r-new", started_at: "2026-12-25T08:05:00+00:00",
    });
    const olderHealthy = roundOf({
      reply_id: "r-old", started_at: "2026-12-25T08:00:00+00:00",
      monitor: monitorOf({ capabilities: [] }),
    });
    expect(degradedReasonsOf([newerDegraded, olderHealthy]).size).toBe(1);
    // 全部缺 started_at（旧数据）：回落数组末位
    expect(latestRoundOf([
      roundOf({ started_at: null, reply_id: "r-a" }),
      roundOf({ started_at: null, reply_id: "r-b" }),
    ])?.reply_id).toBe("r-b");
  });

  it("告警 icon 位于能力区对应能力之后，悬停展示名称与原因", async () => {
    renderPanel([roundOf()]);
    const zone = screen.getByRole("region", { name: "能力" });
    const chip = within(zone).getByText("文档库").closest(".uw-cap-chip");
    const alert = within(zone).getByRole("img", { name: "连接器降级：文档库，连接超时" });
    expect(chip?.nextElementSibling).toBe(alert);
    expect(alert.closest("li")).toBe(chip?.closest("li"));
    // 头部不再挂告警 icon
    expect(document.querySelector(".uw-monitor-head")?.querySelector('[role="img"]')).toBeNull();
    await userEvent.hover(alert);
    await waitFor(() => expect(screen.getByText("文档库：连接超时")).toBeInTheDocument());
  });

  it("未引用能力的降级不显示告警（新任务无误报）", () => {
    renderPanel([roundOf({
      monitor: monitorOf({ capability_references: [], capabilities: [degradedCapability] }),
    })]);
    expect(screen.getByText("未引用能力")).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: /连接器降级/ })).toBeNull();
  });

  it("无降级时不显示告警 icon", () => {
    renderPanel([roundOf({ monitor: monitorOf({ capabilities: [] }) })]);
    expect(screen.queryByRole("img", { name: /连接器降级/ })).toBeNull();
  });

  it("能力行使用面板全宽：面板内 chip 不套 12em 截断，长名换行完整展示", () => {
    const css = readFileSync(`${process.cwd()}/src/renderer/src/pages/chat.css`, "utf8");
    expect(css).toMatch(/\.uw-monitor-list \.uw-cap-chip-name\s*\{[^}]*max-width:\s*none/s);
    expect(css).toMatch(/\.uw-monitor-list \.uw-cap-chip-name\s*\{[^}]*white-space:\s*normal/s);
    expect(css).toMatch(/\.uw-monitor-list \.uw-cap-chip-name\s*\{[^}]*overflow-wrap:\s*anywhere/s);
  });
});
