import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthCallResult } from "../../api";
import { MemoryPage } from "../settings/MemoryPage";

const ok = (body: AuthCallResult["body"]): AuthCallResult => ({ status: 200, body });
const spaces = [
  { id: "sp-default", name: "默认空间 · 1", kind: "default", status: "active", icon: null, color: null, updated_at: "2026-11-24T09:30:00Z" },
  { id: "sp-work", name: "公文整理", kind: "normal", status: "active", icon: "doc", color: "seal", updated_at: "2026-11-24T09:30:00Z" },
];

function setup(listResult: AuthCallResult = ok({ spaces })) {
  const memories = vi.fn().mockResolvedValue(ok({ memories: [
    { id: "m1", kind: "digest", title: "项目口径摘要", content: "政务文档优先", updated_at: "2026-11-23T09:30:00Z" },
    { id: "m2", kind: "daily", title: "日常记忆", content: "偏好简洁文风", updated_at: "2026-11-23T10:30:00Z" },
  ] }));
  const deleteMemory = vi.fn().mockResolvedValue(ok({}));
  const dream = vi.fn().mockResolvedValue(ok({ ran: true }));
  const list = vi.fn().mockResolvedValue(listResult);
  vi.stubGlobal("uwork", {
    workspace: {
      list, memories, deleteMemory, dream,
      create: vi.fn().mockResolvedValue(ok({ id: "sp-new" })),
      pickFolder: vi.fn().mockResolvedValue({ canceled: true, path: null }),
    },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <AntdApp>
        <MemoryRouter><MemoryPage /></MemoryRouter>
      </AntdApp>
    </QueryClientProvider>,
  );
  return { ...view, list, memories, deleteMemory, dream };
}

afterEach(() => vi.unstubAllGlobals());

describe("MemoryPage", () => {
  it("记忆页默认空间使用任务默认空间，不使用最近任务", async () => {
    setup();
    expect(await screen.findByText("任务默认空间")).toBeInTheDocument();
    expect(screen.getByText("工作空间")).toBeInTheDocument();
    expect(screen.queryByText("最近任务")).toBeNull();
    expect(screen.queryByText("按会话")).toBeNull();
    expect(screen.queryByText("自定义空间")).toBeNull();
  });

  it("无空间时整页一个空态并可新建", async () => {
    setup(ok({ spaces: [] }));
    expect(await screen.findByText("还没有工作空间")).toBeInTheDocument();
    expect(screen.queryByText("选择左侧空间，查看记忆")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "新建工作空间" }));
    expect(await screen.findByRole("dialog", { name: "新建工作空间" })).toBeInTheDocument();
  });

  it("选中空间但无记忆时显示该空间空态", async () => {
    const { memories } = setup();
    memories.mockResolvedValue(ok({ memories: [] }));
    await userEvent.click(await screen.findByRole("button", { name: "公文整理" }));
    expect(await screen.findByText("该空间暂无记忆")).toBeInTheDocument();
  });

  it("按空间查看记忆，不暴露物理路径", async () => {
    const { container, memories } = setup();
    await userEvent.click(await screen.findByRole("button", { name: "公文整理" }));
    expect(await screen.findByText("项目口径摘要")).toBeInTheDocument();
    expect(screen.getByText("日常记忆")).toBeInTheDocument();
    expect(memories).toHaveBeenCalledWith("sp-work");
    expect(container.innerHTML).not.toContain(".reme");
    expect(container.innerHTML).not.toMatch(/\/(Users|home|memory)\//);
  });

  it("记忆条目可展开全文、复制并显示更新时间", async () => {
    setup();
    await userEvent.click(await screen.findByRole("button", { name: "公文整理" }));
    expect((await screen.findAllByText(/2026-11-23/)).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: "展开" }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: "复制" }).length).toBeGreaterThan(0);
  });

  it("立即整理调用 spaceId，删除单条需二次确认", async () => {
    const { dream, deleteMemory } = setup();
    await userEvent.click(await screen.findByRole("button", { name: "公文整理" }));
    await userEvent.click(await screen.findByRole("button", { name: /立即整理记忆/ }));
    await waitFor(() => expect(dream).toHaveBeenCalledWith("sp-work"));
    await userEvent.click(screen.getAllByRole("button", { name: "删除" })[0]);
    expect(await screen.findByText("确认删除记忆条目")).toBeInTheDocument();
    expect(deleteMemory).not.toHaveBeenCalled();
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /删\s*除/ }));
    await waitFor(() => expect(deleteMemory).toHaveBeenCalledWith("sp-work", "m1"));
  });

  it("空间查询失败显示错误和重试，不伪装成空态", async () => {
    setup({ status: 503, body: { detail: "空间查询失败" } });
    expect(await screen.findByText("工作空间加载失败")).toBeInTheDocument();
    expect(screen.queryByText("暂无任务默认空间")).toBeNull();
    expect(screen.queryByText("暂无工作空间")).toBeNull();
    expect(screen.queryByText("选择左侧空间，查看记忆")).toBeNull();
    expect(screen.getByRole("button", { name: /重\s*试/ })).toBeInTheDocument();
  });

  it("记忆查询失败显示错误和重试，不伪装成空态", async () => {
    const { memories } = setup();
    memories.mockResolvedValue({ status: 503, body: { detail: "记忆查询失败" } });
    await userEvent.click(await screen.findByRole("button", { name: "公文整理" }));
    expect(await screen.findByText("记忆加载失败")).toBeInTheDocument();
    expect(screen.queryByText("暂无记忆条目；会话回写与整理产物将在此展示。")).toBeNull();
    expect(screen.getByRole("button", { name: /重\s*试/ })).toBeInTheDocument();
  });

  it("记忆页不展示当前生效模型提示区", async () => {
    setup();
    expect(await screen.findByText("任务默认空间")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "当前生效模型" })).toBeNull();
    expect(screen.queryByText("向量模型")).toBeNull();
    expect(screen.queryByText("由平台统一配置，客户端仅只读展示。")).toBeNull();
  });
});
