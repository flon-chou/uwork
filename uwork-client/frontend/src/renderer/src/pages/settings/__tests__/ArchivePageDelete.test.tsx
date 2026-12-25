// Task 18 红测：归档页永久删除入口（计划 §20 Step 4.3；设计 §14.6）。
// 已归档空间/任务增加「永久删除」；普通危险确认不输入名称；组织空间不提供删除；
// 409 阻塞原因（extra.reason）映射为可理解文案。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authStore } from "../../../authStore";
import { ArchivePage } from "../ArchivePage";

function archivedStub(options: { deleteSession?: unknown; deleteSpace?: unknown } = {}) {
  const listArchived = vi.fn().mockResolvedValue({
    status: 200,
    body: { spaces: [
      {
        id: "sp-old", name: "旧空间", kind: "normal", status: "archived", owner_type: "account",
        icon: "doc", color: "seal", updated_at: "2026-11-01T00:00:00Z", session_count: 5,
      },
      {
        id: "sp-org", name: "组织空间", kind: "normal", status: "archived", owner_type: "organization",
        icon: "doc", color: "seal", updated_at: "2026-11-01T00:00:00Z",
      },
      {
        // P2-1 兜底路径：旧内核投影无 session_count 字段
        id: "sp-plain", name: "无计数空间", kind: "normal", status: "archived", owner_type: "account",
        icon: "doc", color: "seal", updated_at: "2026-11-01T00:00:00Z",
      },
    ] },
  });
  const listArchivedSessions = vi.fn().mockResolvedValue({
    status: 200,
    body: { archived: [{
      session_id: "sess-old", space_id: "sp-old",
      archived_at: "2026-11-01T00:00:00Z", name: "旧任务",
    }] },
  });
  const workspace = {
    listArchived,
    listArchivedSessions,
    restore: vi.fn().mockResolvedValue({ status: 200, body: {} }),
    restoreSession: vi.fn().mockResolvedValue({ status: 204, body: {} }),
    deleteSession: (options.deleteSession as ReturnType<typeof vi.fn>)
      ?? vi.fn().mockResolvedValue({ status: 204, body: {} }),
    deleteSpace: (options.deleteSpace as ReturnType<typeof vi.fn>)
      ?? vi.fn().mockResolvedValue({ status: 204, body: {} }),
  };
  vi.stubGlobal("uwork", { workspace });
  return { workspace, listArchived, listArchivedSessions };
}

function renderArchive(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AntdApp>
        <ArchivePage />
      </AntdApp>
    </QueryClientProvider>,
  );
}

function rowOf(title: string): HTMLElement {
  const row = screen.getByText(title).closest<HTMLElement>(".uw-model-row");
  if (row === null) throw new Error(`找不到 ${title} 所在行`);
  return row;
}

beforeEach(() => {
  authStore.set({ accountId: "account-a", email: "a@example.com" });
  vi.stubGlobal("matchMedia", vi.fn().mockImplementation(() => ({
    matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  })));
});

afterEach(() => {
  vi.unstubAllGlobals();
  authStore.set(null);
});

describe("ArchivePage 永久删除（Task 18）", () => {
  it("已归档任务永久删除：普通危险确认不输入名称，确认后调用删除并刷新清单", async () => {
    const stub = archivedStub();
    renderArchive();
    expect(await screen.findByText("旧任务")).toBeInTheDocument();
    await userEvent.click(within(rowOf("旧任务")).getByRole("button", { name: /永\s*久\s*删\s*除/ }));
    const dialog = await screen.findByRole("dialog", { name: "永久删除任务" });
    expect(within(dialog).getByText(/旧任务/)).toBeInTheDocument();
    expect(within(dialog).queryByRole("textbox")).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: /永\s*久\s*删\s*除/ }));
    await waitFor(() => expect(stub.workspace.deleteSession).toHaveBeenCalledWith("sess-old"));
    // 删除成功后归档清单刷新（确认弹窗关闭动画在 jsdom 不收尾，不作断言面）
    await waitFor(() => expect(stub.listArchivedSessions).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("任务已永久删除")).toBeInTheDocument();
  });

  it("已归档空间永久删除含记忆与磁盘文案；组织空间不提供删除入口", async () => {
    const stub = archivedStub();
    renderArchive();
    expect(await screen.findByText("旧空间")).toBeInTheDocument();
    expect(within(rowOf("组织空间")).queryByRole("button", { name: /永\s*久\s*删\s*除/ })).not.toBeInTheDocument();
    await userEvent.click(within(rowOf("旧空间")).getByRole("button", { name: /永\s*久\s*删\s*除/ }));
    const dialog = await screen.findByRole("dialog", { name: "永久删除工作空间" });
    // P2-1：弹窗显示任务数（内核透传 session_count，含已归档会话，§14.6）
    expect(within(dialog).getByText("将永久删除该空间及其中 5 个任务，删除后不可恢复。")).toBeInTheDocument();
    expect(within(dialog).getByText("空间的记忆目录会一并清理；用户磁盘文件不会被删除。")).toBeInTheDocument();
    expect(within(dialog).queryByRole("textbox")).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: /永\s*久\s*删\s*除/ }));
    await waitFor(() => expect(stub.workspace.deleteSpace).toHaveBeenCalledWith("sp-old"));
  });

  it("空间投影缺 session_count 时弹窗兜底原文案（不本地估算）", async () => {
    archivedStub();
    renderArchive();
    expect(await screen.findByText("无计数空间")).toBeInTheDocument();
    await userEvent.click(within(rowOf("无计数空间")).getByRole("button", { name: /永\s*久\s*删\s*除/ }));
    const dialog = await screen.findByRole("dialog", { name: "永久删除工作空间" });
    expect(within(dialog).getByText("将永久删除该空间及其全部任务，删除后不可恢复。")).toBeInTheDocument();
  });

  it("删除被 409 阻塞时按 reason 映射为可理解文案", async () => {
    archivedStub({
      deleteSession: vi.fn().mockResolvedValue({
        status: 409,
        body: { detail: { code: "SPACE_DELETE_BLOCKED", message: "blocked", reason: "settling" } },
      }),
    });
    renderArchive();
    expect(await screen.findByText("旧任务")).toBeInTheDocument();
    await userEvent.click(within(rowOf("旧任务")).getByRole("button", { name: /永\s*久\s*删\s*除/ }));
    const dialog = await screen.findByRole("dialog", { name: "永久删除任务" });
    await userEvent.click(within(dialog).getByRole("button", { name: /永\s*久\s*删\s*除/ }));
    expect(await screen.findByText("正在结算，结算完成后才能删除。")).toBeInTheDocument();
  });
});
