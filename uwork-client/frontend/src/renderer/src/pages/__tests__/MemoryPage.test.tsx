import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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

const modelDefaults = (overrides: Record<string, unknown> = {}) => ({
  version: 2,
  memory_model: {
    model_id: "qwen3.8-flash",
    label: "Qwen3.8-Flash",
    source: "platform",
    available: true,
    reason: null,
  },
  embedding_model: {
    model_id: "openai/text-embedding-3-small",
    label: "Openai/text-Embedding-3-Small",
    source: "platform",
    available: true,
    reason: null,
    dimensions: 1536,
  },
  updated_at: "2026-12-23T00:00:00Z",
  ...overrides,
});

function setup(
  listResult: AuthCallResult = ok({ spaces }),
  defaultsResult: Record<string, unknown> | { status: number; body: Record<string, unknown> } = modelDefaults(),
) {
  const memories = vi.fn().mockResolvedValue(ok({ memories: [
    { id: "m1", kind: "digest", title: "项目口径摘要", content: "政务文档优先", updated_at: "2026-11-23T09:30:00Z" },
    { id: "m2", kind: "daily", title: "日常记忆", content: "偏好简洁文风", updated_at: "2026-11-23T10:30:00Z" },
  ] }));
  const deleteMemory = vi.fn().mockResolvedValue(ok({}));
  const dream = vi.fn().mockResolvedValue(ok({ ran: true }));
  const list = vi.fn().mockResolvedValue(listResult);
  const defaults = vi.fn().mockResolvedValue(
    "status" in defaultsResult && typeof defaultsResult.status === "number"
      ? defaultsResult
      : { status: 200, body: defaultsResult },
  );
  vi.stubGlobal("uwork", {
    workspace: {
      list, memories, deleteMemory, dream,
      create: vi.fn().mockResolvedValue(ok({ id: "sp-new" })),
      pickFolder: vi.fn().mockResolvedValue({ canceled: true, path: null }),
    },
    modelDefaults: { get: defaults },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter><MemoryPage /></MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, list, memories, deleteMemory, dream, defaults };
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

  it("只读展示当前生效的记忆模型与向量模型、来源与配置版本，无选择控件", async () => {
    setup();
    const section = await screen.findByRole("region", { name: "当前生效模型" });
    expect(await within(section).findByText("Qwen3.8-Flash")).toBeInTheDocument();
    expect(await within(section).findByText("Openai/text-Embedding-3-Small")).toBeInTheDocument();
    expect(within(section).getByText("记忆模型")).toBeInTheDocument();
    expect(within(section).getByText("向量模型")).toBeInTheDocument();
    expect(within(section).getAllByText("平台模型").length).toBe(2);
    expect(within(section).getByText("1536 维")).toBeInTheDocument();
    expect(within(section).getByText(/配置版本 v2/)).toBeInTheDocument();
    // 只读：无任何选择、切换或保存控件
    expect(section.querySelector("button, .ant-select, .ant-switch, select")).toBeNull();
  });

  it("模型未配置时显式展示缺失原因与影响，不显示假模型名", async () => {
    setup(ok({ spaces: [] }), modelDefaults({
      embedding_model: {
        model_id: null,
        label: null,
        source: null,
        available: false,
        reason: "账号级向量模型未配置",
        dimensions: null,
      },
    }));
    const section = await screen.findByRole("region", { name: "当前生效模型" });
    expect(await within(section).findByText(/账号级向量模型未配置/)).toBeInTheDocument();
    expect(within(section).getByText(/记忆索引、知识库建库与检索不可用/)).toBeInTheDocument();
    expect(within(section).getByText("未配置")).toBeInTheDocument();
    expect(within(section).queryByText(/text-embedding-3-small/)).toBeNull();
  });

  it("模型配置读取失败显示失败与重试，不伪装成空态", async () => {
    setup(ok({ spaces }), { status: 503, body: { detail: "内核不可达" } });
    const section = await screen.findByRole("region", { name: "当前生效模型" });
    expect(await within(section).findByText("读取失败，请稍后重试。")).toBeInTheDocument();
    expect(within(section).getByRole("button", { name: /重\s*试/ })).toBeInTheDocument();
  });
});
