/** 任务监控面板连接器降级告警（2026-12-25 走查）：告警 icon 常驻面板头部，悬停展示连接器与原因。 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { MonitorRound } from "../../../../../shared/chat-capabilities";
import { AttachmentPanelProvider } from "../../../components/attachmentPanelStore";
import { degradedAlertsOf, latestRoundOf, TaskMonitorPanel } from "../TaskMonitorPanel";

const degradedCapability = {
  capability_id: "cccccccccccc", kind: "connector" as const, display_name: "文档库",
  summary: "", icon_key: "", version: "1.0.0", origin: "marketplace", publisher: "",
  selectable: true, components: [], assembly: "degraded" as const,
  error_code: "CONNECTOR_DEGRADED", error_detail: "连接超时", tools: [], calls: [],
};

const roundOf = (overrides: Partial<MonitorRound> = {}): MonitorRound => ({
  session_id: "s-1", reply_id: "r-1", local_version: 2, run_state: "terminal",
  finished_reason: "completed", stop_reason: null, worked_ms: 1200,
  segment_started_at: null, terminal_at: "2026-12-25T08:00:00+00:00",
  monitor: {
    schema_version: 1, capability_references: [], capabilities: [degradedCapability],
    resources: [], coverage: [],
  },
  ...overrides,
});

function renderPanel(rounds: MonitorRound[]) {
  return render(
    <AttachmentPanelProvider>
      <TaskMonitorPanel rounds={rounds} loading={false} error={false} onRetry={vi.fn()} onOpen={vi.fn()} />
    </AttachmentPanelProvider>,
  );
}

describe("任务监控面板：连接器降级告警", () => {
  it("取最新一轮的 degraded 能力；旧轮降级不残留；无 monitor 不推断", () => {
    const degraded = roundOf();
    expect(degradedAlertsOf([degraded])).toEqual([{
      capability_id: "cccccccccccc", name: "文档库", reason: "连接超时",
    }]);
    const healthy = roundOf({
      reply_id: "r-2",
      monitor: { schema_version: 1, capability_references: [], capabilities: [], resources: [], coverage: [] },
    });
    expect(degradedAlertsOf([degraded, healthy])).toEqual([]);
    expect(degradedAlertsOf([degraded, roundOf({ reply_id: "r-2", monitor: null })])).toEqual([]);
    const fallback = roundOf({
      reply_id: "r-3",
      monitor: { ...degraded.monitor!, capabilities: [{ ...degradedCapability, error_detail: "" }] },
    });
    expect(degradedAlertsOf([fallback])[0]?.reason).toBe("连接器本轮不可用");
  });

  it("按 started_at 判最新一轮（数组乱序也取最新）；无时间回落数组末位", () => {
    const olderDegraded = roundOf({ reply_id: "r-old", started_at: "2026-12-25T08:00:00+00:00" });
    const newerHealthy = roundOf({
      reply_id: "r-new", started_at: "2026-12-25T08:05:00+00:00",
      monitor: { schema_version: 1, capability_references: [], capabilities: [], resources: [], coverage: [] },
    });
    expect(latestRoundOf([newerHealthy, olderDegraded])?.reply_id).toBe("r-new");
    expect(degradedAlertsOf([newerHealthy, olderDegraded])).toEqual([]);

    const newerDegraded = roundOf({ reply_id: "r-new", started_at: "2026-12-25T08:05:00+00:00" });
    const olderHealthy = roundOf({
      reply_id: "r-old", started_at: "2026-12-25T08:00:00+00:00",
      monitor: { schema_version: 1, capability_references: [], capabilities: [], resources: [], coverage: [] },
    });
    expect(degradedAlertsOf([newerDegraded, olderHealthy])).toHaveLength(1);
    // 全部缺 started_at（旧数据）：回落数组末位
    expect(latestRoundOf([
      roundOf({ reply_id: "r-a" }), roundOf({ reply_id: "r-b" }),
    ])?.reply_id).toBe("r-b");
  });

  it("面板头部显示告警 icon，悬停展示连接器与原因", async () => {
    renderPanel([roundOf()]);
    const alert = screen.getByRole("img", { name: /连接器降级：文档库，连接超时/ });
    expect(alert).toBeInTheDocument();
    await userEvent.hover(alert);
    await waitFor(() => expect(screen.getByText("文档库：连接超时")).toBeInTheDocument());
  });

  it("无降级时不显示告警 icon", () => {
    renderPanel([roundOf({
      monitor: { schema_version: 1, capability_references: [], capabilities: [], resources: [], coverage: [] },
    })]);
    expect(screen.queryByRole("img", { name: /连接器降级/ })).toBeNull();
  });
});
