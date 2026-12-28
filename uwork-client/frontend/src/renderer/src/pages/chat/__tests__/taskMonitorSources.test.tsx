/** 任务监控来源区（2026-12-28 走查）：网页来源整行可点击并提示地址，不渲染 Sources 自带折叠箭头。 */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { MonitorResource, MonitorRound } from "../../../../../shared/chat-capabilities";
import { AttachmentPanelProvider } from "../../../components/attachmentPanelStore";
import { TaskMonitorPanel } from "../TaskMonitorPanel";

const website = (overrides: Partial<MonitorResource> = {}): MonitorResource => ({
  resource_id: "source_web", role: "source", origin: "web_fetch", entry_kind: "website",
  title: "wttr.in — Weather Report", url: "https://wttr.in/Guangzhou?lang=zh", evidence: [],
  ...overrides,
});

const file = (overrides: Partial<MonitorResource> = {}): MonitorResource => ({
  resource_id: "source_file", role: "source", origin: "knowledge_base", entry_kind: "file",
  title: "通知.md", kb_id: "kb-1", document_id: "doc-1", evidence: [],
  ...overrides,
});

const roundOf = (resources: MonitorResource[]): MonitorRound => ({
  session_id: "s-1", reply_id: "r-1", local_version: 2, started_at: "2026-12-28T01:00:00+00:00",
  run_state: "terminal", finished_reason: "completed", stop_reason: null, worked_ms: 100,
  segment_started_at: null, terminal_at: "2026-12-28T01:00:01+00:00",
  monitor: { schema_version: 1, capability_references: [], capabilities: [], resources, coverage: [] },
});

function renderPanel(resources: MonitorResource[], onOpen = vi.fn()) {
  const utils = render(
    <AttachmentPanelProvider>
      <TaskMonitorPanel rounds={[roundOf(resources)]} loading={false} error={false} onRetry={vi.fn()} onOpen={onOpen} />
    </AttachmentPanelProvider>,
  );
  return { ...utils, onOpen };
}

describe("任务监控面板：来源区", () => {
  it("不渲染 Sources 自带折叠箭头；网页来源可点击并提示抓取地址", async () => {
    const { container, onOpen } = renderPanel([website()]);
    expect(container.querySelector(".ant-sources")).toBeNull();
    const zone = screen.getByRole("region", { name: "来源" });
    const row = within(zone).getByRole("button", { name: "打开网页 wttr.in — Weather Report" });
    expect(row).toBeEnabled();
    await userEvent.hover(row);
    await waitFor(() => {
      expect(screen.getByText("https://wttr.in/Guangzhou?lang=zh")).toBeInTheDocument();
    });
    await userEvent.click(row);
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({
      resource_id: "source_web",
      url: "https://wttr.in/Guangzhou?lang=zh",
    }));
  });

  it("无可安全打开地址的网页来源禁用并标明不可打开", () => {
    renderPanel([website({ url: undefined })]);
    const zone = screen.getByRole("region", { name: "来源" });
    expect(within(zone).getByRole("button", { name: "wttr.in — Weather Report，不可打开" })).toBeDisabled();
    expect(within(zone).getByText("不可打开")).toBeInTheDocument();
  });

  it("文件来源保持整行可点击打开", async () => {
    const { onOpen } = renderPanel([file()]);
    const zone = screen.getByRole("region", { name: "来源" });
    await userEvent.click(within(zone).getByRole("button", { name: "通知.md" }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ resource_id: "source_file" }));
  });
});
